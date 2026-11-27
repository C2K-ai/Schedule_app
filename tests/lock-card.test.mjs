// 잠금화면 카드 — 카드 제목의 일정 id 를 같이 실어, 그 일정 알림이 떠 있으면 카드가 비킬 수 있게(sw.js drawLock). npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";

const mem = new Map();
globalThis.localStorage ??= { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k), key: () => null, length: 0 };

const { PlannerStore } = await import("../src/lib/store.ts");
const { createTask } = await import("../src/lib/planner.ts");
const { DEFAULT_SETTINGS } = await import("../src/lib/settings.ts");
const { lockFace } = await import("../src/lib/lockCard.ts");

test("카드 제목이 일정이면 그 일정 id 를 싣고, '오늘 할 일'만 있으면 싣지 않는다", () => {
  const store = new PlannerStore(`l${Math.random()}`, null, null);
  const now = new Date();
  now.setHours(14, 0, 0, 0);
  const at = (h, m = 0) => {
    const d = new Date(now);
    d.setHours(h, m, 0, 0);
    return d.toISOString();
  };
  const t = createTask(store, { title: "3시 상담", schedule: "timed", starts_at: at(15), ends_at: at(15, 30) }, DEFAULT_SETTINGS);
  const tasks = Object.values(store.db.tasks);
  const face = lockFace(tasks, now.getTime());
  assert.equal(face.title, "다음 15:00 3시 상담");
  assert.equal(face.taskId, t.id);

  const store2 = new PlannerStore(`l${Math.random()}`, null, null);
  createTask(store2, { title: "장보기", schedule: "day", day: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}` }, DEFAULT_SETTINGS);
  const face2 = lockFace(Object.values(store2.db.tasks), now.getTime());
  assert.equal(face2.title, "오늘 할 일 1개");
  assert.equal(face2.taskId, undefined);
});
