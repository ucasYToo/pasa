import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { createServiceKey, defineEvent, definePlugin } from "@pasa/types";
import { research, snapshot, sourcePath } from "./research.js";

export interface Goal {
  readonly id: string;
  readonly file: string;
  readonly keyword: string;
  readonly enabled: boolean;
  readonly createdAt: number;
  readonly problem: string | null;
  readonly remainingToday: number;
  readonly deferredUntil: number | null;
}

export interface Finding {
  readonly traceId: string;
  readonly id: string;
  readonly goalId: string;
  readonly file: string;
  readonly keyword: string;
  readonly at: number;
  readonly important: boolean;
  readonly reason: string;
  readonly summary: string;
  readonly evidence: string;
  readonly delivery: "silent" | "pending" | "sent" | "cancelled";
}

type Notify = (finding: Finding) => void | Promise<void>;

export interface Goals {
  watch(file: string, keyword: string): Goal;
  list(): readonly Goal[];
  pause(id: string): Goal;
  resume(id: string): Goal;
  revoke(id: string): void;
  history(goalId?: string): readonly Finding[];
  start(notify: Notify, owner?: string): void;
  check(): Promise<readonly Finding[]>;
}

export const findingEvent = defineEvent<Pick<Finding, "id" | "traceId" | "important">>("pasa.shadow.finding", 1);
export const notificationEvent = defineEvent<{
  traceId: string; phase: "completed" | "failed"; durationMs: number;
}>("pasa.shadow.notification", 1);
export const goalsKey = createServiceKey<Goals>("pasa.shadow.goals");

function parse(input: unknown = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("无效的关注配置");
  const defaults = {
    workspace: process.cwd(), path: ".pasa/goals.sqlite",
    intervalMs: 5_000, cooldownMs: 60_000, dailyBudget: 20,
  };
  if (Object.keys(input).some((k) => !Object.hasOwn(defaults, k))) throw new Error("未知的关注配置项");
  const config = { ...defaults, ...input };
  for (const path of [config.path, config.workspace]) {
    if (typeof path !== "string" || !path.trim()) throw new TypeError("请指定工作区和数据库路径");
  }
  for (const n of [config.intervalMs, config.cooldownMs, config.dailyBudget]) {
    if (!Number.isSafeInteger(n) || n < 0 || n > 2_147_483_647) throw new TypeError("无效的时间或预算");
  }
  return config;
}

const schema = `
  PRAGMA locking_mode = EXCLUSIVE;
  PRAGMA foreign_keys = ON;
  BEGIN EXCLUSIVE;
  CREATE TABLE IF NOT EXISTS audience (id INTEGER PRIMARY KEY, owner TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS scope (id INTEGER PRIMARY KEY, workspace TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS goals (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT GENERATED ALWAYS AS ('g' || seq) UNIQUE,
    file TEXT NOT NULL, keyword TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
    createdAt INTEGER NOT NULL, problem TEXT, baseline TEXT NOT NULL,
    UNIQUE(file, keyword)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS findings (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT GENERATED ALWAYS AS ('f' || seq) UNIQUE,
    traceId TEXT NOT NULL, goalId TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    at INTEGER NOT NULL, important INTEGER NOT NULL, reason TEXT NOT NULL,
    summary TEXT NOT NULL, evidence TEXT NOT NULL, delivery TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS byGoal ON findings(goalId, at);
  CREATE TRIGGER IF NOT EXISTS cancelPending AFTER UPDATE OF enabled ON goals
  WHEN NEW.enabled = 0 BEGIN
    UPDATE findings SET delivery = 'cancelled' WHERE goalId = NEW.id AND delivery = 'pending';
  END;
  COMMIT;
`;
const day = 86_400_000;

function asFinding(row: Record<string, SQLOutputValue>): Finding {
  return { ...row, important: !!row.important } as Finding;
}

export const goalsPlugin = definePlugin({
  manifest: {
    id: "shadow-goals", version: "0.1.0", apiVersion: "^1.0.0",
    provides: { [goalsKey]: "1.0.0" },
  },
  schema: { parse },
  setup(ctx, { workspace, path, intervalMs, cooldownMs, dailyBudget }) {
    workspace = realpathSync(workspace);
    if (!statSync(workspace).isDirectory()) throw new Error("工作区必须是目录");
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    ctx.onDispose(() => db.close());
    db.exec(schema);
    // A reused profile must never silently authorize the same filename in another workspace.
    db.prepare("INSERT OR IGNORE INTO scope VALUES (1, ?)").run(workspace);
    if (db.prepare("SELECT workspace FROM scope WHERE id = 1").get()?.workspace !== workspace) {
      throw new Error("关注数据库属于另一个工作区，请更换 path");
    }
    let notify: Notify | undefined;
    let timer: NodeJS.Timeout | undefined;
    let active: Promise<readonly Finding[]> | undefined;

    function list(): Goal[] {
      const now = Date.now();
      const today = Math.floor(now / day) * day;
      const rows = db.prepare(`
        SELECT g.id, file, keyword, enabled, createdAt, problem,
          COUNT(CASE WHEN at >= ? THEN 1 END) AS used,
          MAX(CASE WHEN important THEN at END) AS lastAlert
        FROM goals g LEFT JOIN findings f ON g.id = f.goalId
        GROUP BY g.seq ORDER BY g.seq
      `).all(today);
      return rows.map(({ used, lastAlert, enabled, ...row }) => {
        const remainingToday = Math.max(0, dailyBudget - Number(used));
        const until = Math.max(remainingToday ? 0 : today + day, lastAlert === null ? 0 : Number(lastAlert) + cooldownMs);
        return { ...row, enabled: !!enabled, remainingToday, deferredUntil: until > now ? until : null } as Goal;
      });
    }

    function get(id: string) {
      const goal = list().find((item) => item.id === id);
      if (!goal) throw new Error(`找不到关注目标 ${id}`);
      return goal;
    }

    const selectFindings = `
      SELECT f.id, traceId, goalId, file, keyword, at, important, reason, summary, evidence, delivery
      FROM findings f JOIN goals g ON f.goalId = g.id
    `;

    function inspect(goal: Goal): string | undefined {
      if (!goal.enabled || goal.deferredUntil) return;
      const { file, keyword, id } = goal;
      let after;
      try {
        after = snapshot(workspace, file, keyword);
      } catch {
        if (!goal.problem) db.prepare("UPDATE goals SET problem = ? WHERE id = ?").run("来源暂不可读，请检查路径、类型和大小", id);
        return;
      }
      if (goal.problem) db.prepare("UPDATE goals SET problem = NULL WHERE id = ?").run(id);
      const row = db.prepare("SELECT baseline FROM goals WHERE id = ?").get(id)!;
      const before = JSON.parse(String(row.baseline));
      if (before.digest === after.digest) return;
      const { important, reason, summary, evidence } = research(before, after, keyword);
      // A crash cannot advance the baseline without preserving the accompanying finding.
      db.exec("BEGIN");
      try {
        db.prepare("UPDATE goals SET baseline = ? WHERE id = ?").run(JSON.stringify(after), id);
        const saved = db.prepare(`
          INSERT INTO findings (traceId, goalId, at, important, reason, summary, evidence, delivery)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
        `).get(randomUUID(), id, Date.now(), Number(important), reason, summary, evidence, important ? "pending" : "silent");
        db.exec("COMMIT");
        return String(saved!.id);
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }

    const finding = db.prepare(selectFindings + " WHERE f.id = ?");
    async function scan() {
      const created = list().map(inspect).filter((id) => id !== undefined);
      for (const id of created) {
        const saved = finding.get(id);
        if (saved) await ctx.emit(findingEvent, { id, traceId: String(saved.traceId), important: !!saved.important })
          .catch(() => console.warn("关注记录观察器异常"));
      }
      if (notify) {
        const pending = db.prepare("SELECT id FROM findings WHERE delivery = 'pending' ORDER BY seq").all();
        for (const { id } of pending) {
          if (!notify) break;
          // The user can pause or revoke another goal while a delivery is in flight.
          const current = finding.get(id!);
          if (current?.delivery !== "pending") continue;
          const start = Date.now();
          const record = (phase: "completed" | "failed") => ctx.emit(notificationEvent, {
            phase, traceId: String(current.traceId), durationMs: Math.max(0, Date.now() - start),
          }).catch(() => console.warn("通知观察器异常"));
          try {
            await notify(asFinding(current));
          } catch {
            await record("failed");
            continue; // Leave pending for a later check, including after restart.
          }
          db.prepare("UPDATE findings SET delivery = 'sent' WHERE id = ? AND delivery = 'pending'").run(id!);
          await record("completed");
        }
      }
      return created.map((id) => finding.get(id)).filter((row) => row !== undefined).map(asFinding);
    }

    function check() {
      return active ??= Promise.resolve().then(scan).finally(() => { active = undefined; });
    }

    ctx.onDispose(async () => {
      clearInterval(timer);
      notify = undefined;
      await active;
    });
    ctx.provide(goalsKey, {
      watch(name, value) {
        const file = sourcePath(workspace, name);
        const keyword = value.trim();
        if (!keyword || /[\r\n\0]/.test(keyword)) throw new Error("请输入单行关键词");
        const existing = list().find((g) => g.file === file && g.keyword.toLowerCase() === keyword.toLowerCase());
        if (existing) return existing;
        const baseline = snapshot(workspace, file, keyword);
        const row = db.prepare(`
          INSERT INTO goals (file, keyword, createdAt, baseline) VALUES (?, ?, ?, ?) RETURNING id
        `).get(file, keyword, Date.now(), JSON.stringify(baseline));
        return get(String(row!.id));
      },
      list,
      pause(id) {
        db.prepare("UPDATE goals SET enabled = 0 WHERE id = ?").run(id);
        return get(id);
      },
      resume(id) {
        const goal = get(id);
        if (goal.enabled) return goal;
        const baseline = snapshot(workspace, goal.file, goal.keyword);
        db.prepare("UPDATE goals SET enabled = 1, baseline = ?, problem = NULL WHERE id = ?").run(JSON.stringify(baseline), id);
        return get(id);
      },
      revoke(id) {
        if (!db.prepare("DELETE FROM goals WHERE id = ?").run(id).changes) throw new Error(`找不到关注目标 ${id}`);
      },
      history(id) {
        return db.prepare(selectFindings + " WHERE (? IS NULL OR goalId = ?) ORDER BY f.seq DESC")
          .all(id ?? null, id ?? null).map(asFinding);
      },
      start(handler, owner = "local") {
        db.prepare("INSERT OR IGNORE INTO audience VALUES (1, ?)").run(owner);
        if (db.prepare("SELECT owner FROM audience WHERE id = 1").get()?.owner !== owner) {
          throw new Error("该关注数据库已绑定其他会话，请更换 path");
        }
        if (notify) throw new Error("关注服务已启动");
        notify = handler;
        if (intervalMs === 0) return;
        const tick = () => { void check().catch(() => console.warn("检查关注目标失败")); };
        timer = setInterval(tick, intervalMs);
        timer.unref();
        tick();
      },
      check,
    });
  },
});
