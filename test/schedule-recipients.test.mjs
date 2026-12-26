import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { defaultIm } from "@pasa/channels-im";
import { assistantKey, sessionServiceKey } from "@pasa/core";
import { conversationStoreKey, traceStoreKey } from "@pasa/types";
import { channelDestinations } from "../packages/channel-web/public/channels.js";
import { scheduleGroups } from "../packages/channel-web/public/schedules.js";
import { startClock } from "../packages/cli/dist/clock.js";
import { intervene, management } from "../packages/cli/dist/management.js";
import { parseSchedules } from "../packages/cli/dist/schedules.js";
import { Preferences } from "../packages/cli/dist/settings.js";
import { profile } from "./fixtures.mjs";

const brief = { id: "brief", time: "09:00", days: [1], prompt: "今日读书会安排", enabled: true, notification: "always" };
const wechat = name => ({ ...defaultIm, channel: "wechat", accountId: name + "@im.bot", ownerId: name + "@im.wechat" });
const lily = { id: "lily", im: wechat("lily"), label: "小梨", isolated: false };
const privateLink = { id: "note", im: wechat("note"), label: "独立会话", isolated: true };

test("only PA schedules accept a non-empty list of unique connection IDs", () => {
  const recipients = ["primary", "lily", "web"];
  const [rule] = parseSchedules([{ ...brief, recipients }]);
  assert.deepEqual(rule.recipients, recipients);
  assert.notEqual(rule.recipients, recipients);
  for (const recipients of [null, "web", [], ["web", "web"], ["a b"], [1], [""], ["a".repeat(81)]]) {
    assert.throws(() => parseSchedules([{ ...brief, recipients }]), /接收人/);
  }
  const { notification, ...heartbeat } = brief;
  assert.throws(() => parseSchedules([{ ...heartbeat, recipients }]), /只有 PA/);
  assert.equal(scheduleGroups([brief], [rule]).pa[0].state, "待生效");
});

test("schedule choices exclude private conversations and show the effective default destination", () => {
  const local = { im: defaultIm, connections: [privateLink], notifyId: "auto" };
  assert.equal(channelDestinations(local).defaultLabel, "本机 Web");
  const single = { ...local, connections: [lily, privateLink] };
  assert.equal(channelDestinations(single).defaultLabel, "微信 · 小梨");
  assert.equal(channelDestinations({ ...single, notifyId: "web" }).defaultLabel, "本机 Web");
  const shared = { ...single, im: wechat("rose"), notifyId: "primary" };
  const { defaultLabel, labels } = channelDestinations(shared);
  assert.deepEqual([...labels.keys()], ["web", "primary", "lily"]);
  assert.equal(defaultLabel, "微信 · rose@im.wechat");
  assert.equal(channelDestinations({ ...shared, notifyId: "auto" }).defaultLabel, "本机 Web");
  assert.equal(channelDestinations({ ...shared, notifyId: "lily" }).defaultLabel, "微信 · 小梨");
  const namesakes = channelDestinations({ ...single, connections: [lily, { ...lily, id: "rose", im: shared.im }] });
  assert.notEqual(namesakes.labels.get("rose"), namesakes.labels.get("lily"));
});

test("Web and PA share routing settings, preserve them on partial edits and can restore defaults", () => {
  const prefs = new Preferences(profile({ id: "store-sqlite", config: { path: ":memory:" } }), true);
  prefs.save({ ...prefs.active, connections: [lily, privateLink] });
  prefs.activate();
  const kernel = new Map([
    [sessionServiceKey, { runtimeId: "test" }], [traceStoreKey, { list: () => [] }], [conversationStoreKey, new Map()],
  ]);
  const manage = management(kernel, prefs, []);
  assert.match(manage.instructions(), /recipients/);
  const recipients = ["web", "lily"];
  intervene(prefs, { save: { ...brief, recipients } });
  const patch = values => manage.execute({ op: "schedule", id: brief.id, ...values });
  assert.match(patch({ time: "10:00" }), /本机 Web、微信 · 小梨/);
  for (const id of ["unknown", privateLink.id, "auto", "primary"]) {
    assert.throws(() => patch({ recipients: [id] }), TypeError);
    assert.throws(() => intervene(prefs, { save: { ...brief, recipients: ["web", id] } }), TypeError);
  }
  assert.deepEqual(prefs.active.schedules, [{ ...brief, time: "10:00", recipients }]);
  assert.match(patch({ recipients: null }), /默认接收人 微信 · 小梨/);
  assert.equal("recipients" in prefs.active.schedules[0], false);
  patch({ recipients: ["lily"] });
  assert.deepEqual(prefs.active.schedules[0].recipients, ["lily"]);
  assert.deepEqual(intervene(prefs, { save: brief }).active.schedules, [brief]);
});

test("explicit targets survive restart and renaming but do not follow a reassigned connection", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pasa-targets-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const open = () => new Preferences(profile({ id: "store-sqlite", config: { path: join(dir, "test.sqlite") } }), true);
  const prefs = open();
  prefs.save({ ...prefs.active, connections: [lily] });
  prefs.activate();
  const saved = { ...brief, recipients: ["web", "lily"] };
  intervene(prefs, { save: saved });
  const next = open();
  assert.deepEqual(next.active.schedules, [saved]);
  next.save({ ...next.active, connections: [{ ...lily, label: "小梨的工作号" }] });
  assert.deepEqual(open().active.schedules, [saved]);
  next.save({ ...next.active, connections: [{ ...lily, im: wechat("rose") }] });
  assert.deepEqual(open().active.schedules, [{ ...brief, enabled: false }]);
});

test("scheduled turns carry the rule's destinations and respect a PA override for the current reply", async t => {
  const recipients = ["web", "lily"];
  const schedules = [brief, { ...brief, id: "both", recipients }, { ...brief, id: "override", recipients }];
  const input = [], output = [];
  const assistant = {
    shadowStatus: () => ({}),
    async receive(source, text, id) {
      input.push({ source, text, id });
      return { text: source.name, jobs: [], ...(source.name === "override" && { recipients: ["lily"] }) };
    },
  };
  const kernel = new Map([[assistantKey, assistant], [conversationStoreKey, new Map()], [sessionServiceKey, {}]]);
  const stop = startClock(kernel, { active: { schedules } }, { receive() {} },
    async (id, reply, kind) => output.push({ id, reply, kind }),
    new AbortController().signal, () => new Date(2026, 0, 5, 9, 0));
  t.after(stop);
  await setImmediate();
  assert.deepEqual(input.map(row => row.source.recipients), [undefined, recipients, recipients]);
  assert.deepEqual(output.map(row => row.reply.recipients), [undefined, recipients, ["lily"]]);
  assert.deepEqual(output.map(row => row.id), input.map(row => row.id));
  assert.ok(output.every(row => row.kind === "schedule"));
});
