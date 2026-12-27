import assert from "node:assert/strict";
import { test } from "node:test";
import { meshMessages } from "../packages/channel-web/public/panels.js";

const receipt = { requestId: "visit", traceId: "trace", nodeId: "desk", name: "Desk", receivedAt: 1, capability: "consult" };
const input = { kind: "mesh", text: "/job original request", traceId: "trace", mesh: { requestId: "visit", type: "consult" } };
const phases = ["assess", "request", "release"].map(phase => ({
  ...input, mesh: { ...input.mesh, phase, ...(phase === "request" && { reply: "Translation" }) },
}));

test("Mesh renders one external visit for multiple PA turns and only shows the released reply", () => {
  for (const stage of ["pending", "rejected", "failed", "succeeded"]) {
    const data = { meshInbox: [{ ...receipt, status: stage, ...(stage === "succeeded" && { releaseDecision: "pa" }) }], paInputs: phases };
    const rows = meshMessages(data);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].role, "mesh");
    assert.equal(rows[0].text, input.text);
    assert.equal(rows[0].answer, stage === "succeeded" ? "Translation" : undefined);
    assert.deepEqual(rows[0].jobIds, []);
    assert.equal(meshMessages({paInputs: phases}).length, 0);
    assert.equal(meshMessages({...data, paInputs: []})[0].text, "");
  }
});

test("only the local Worker belonging to this external request is linked after restart", () => {
  const meshInbox = [{...receipt, capability: "worker", jobId: "j1", status: "succeeded", releaseDecision: "owner"}];
  const job = { id: "j1", traceId: "trace", goal: "Review", report: {text: "Released result"} };
  const source = { requestId: "visit", nodeId: "desk" };
  const make = externalSource => meshMessages({ meshInbox, jobs: [{ ...job, externalSource }] })[0];
  assert.deepEqual(make(source).jobIds, ["j1"]);
  assert.equal(make(source).answer, job.report.text);
  for (const invalid of [undefined, { ...source, requestId: "other" }, { ...source, nodeId: "peer" }]) {
    const row = make(invalid);
    assert.deepEqual(row.jobIds, []);
    assert.equal(row.text, "");
    assert.equal(row.answer, undefined);
  }
});
