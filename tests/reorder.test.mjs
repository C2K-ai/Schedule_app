// 같은 날 일정 순서 끌어서 바꾸기 — 순서 규칙(planner.ts dayOrder·reorderTasks)과 한 번에 저장(store.patchMany). npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";

const mem = new Map();
globalThis.localStorage ??= { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k), key: () => null, length: 0 };

const { PlannerStore } = await import("../src/lib/store.ts");
const { createTask, completeTask, groupTasks, dayOrder, manualRank, orderDay, postponeToDay, reorderTasks, ORDER_STEP } = await import("../src/lib/planner.ts");
const { DEFAULT_SETTINGS } = await import("../src/lib/settings.ts");
const { addDays, dayKey } = await import("../src/lib/time.ts");

const base = new Date();
base.setHours(7, 0, 0, 0);
const at = (days, h, m = 0) => {
  const d = addDays(base, days);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};
const day = (days) => dayKey(addDays(base, days));
const fresh = () => new PlannerStore(`r${Math.random()}`, null, null);
const timed = (store, title, days, h) => createTask(store, { title, schedule: "timed", starts_at: at(days, h), ends_at: at(days, h, 30) }, DEFAULT_SETTINGS);
const dated = (store, title, days) => createTask(store, { title, schedule: "day", day: day(days) }, DEFAULT_SETTINGS);
const titles = (list) => list.map((t) => t.title);
const live = (store) => Object.values(store.db.tasks).filter((t) => !t.deleted_at);

test("기본 순서: 시각 일정 먼저(시각 순), 날짜만은 뒤(만든 순)", () => {
  const s = fresh();
  dated(s, "장보기", 0);
  timed(s, "3시 상담", 0, 15);
  timed(s, "9시 운동", 0, 9);
  dated(s, "빨래", 0);
  const g = groupTasks(live(s), new Date(base));
  assert.deepEqual(titles(g.today), ["9시 운동", "3시 상담", "장보기", "빨래"]);
});

test("끌어서 바꾼 순서가 오늘 목록에 그대로 — 바뀐 줄만 저장, 새로 넣은 건 맨 뒤", () => {
  const s = fresh();
  const a = timed(s, "9시 운동", 0, 9);
  const b = timed(s, "3시 상담", 0, 15);
  const c = dated(s, "장보기", 0);
  reorderTasks(s, [c.id, a.id, b.id]);
  let g = groupTasks(live(s), new Date(base));
  assert.deepEqual(titles(g.today), ["장보기", "9시 운동", "3시 상담"]);
  const n = Number(day(0).replaceAll("-", ""));
  assert.equal(s.db.tasks[c.id].position, n * ORDER_STEP + 1);
  assert.equal(manualRank(s.db.tasks[b.id]), 3);
  // 한 번 더(맨 아래 → 가운데): 바뀐 두 줄만 고친다
  const before = { ...s.db.tasks };
  reorderTasks(s, [c.id, b.id, a.id]);
  const changed = Object.keys(s.db.tasks).filter((id) => s.db.tasks[id] !== before[id]);
  assert.deepEqual(changed.sort(), [a.id, b.id].sort());
  // 새로 넣은 일정은 정한 순서 뒤에(시각이 더 일러도)
  timed(s, "7시 산책", 0, 7);
  g = groupTasks(live(s), new Date(base));
  assert.deepEqual(titles(g.today), ["장보기", "3시 상담", "9시 운동", "7시 산책"]);
});

test("화면에 안 보이던 같은 날 일정(완료한 것)은 제자리를 지킨다", () => {
  const s = fresh();
  const a = timed(s, "A", 1, 9);
  const b = timed(s, "B", 1, 10);
  const c = timed(s, "C", 1, 11);
  const d = timed(s, "D", 1, 12);
  completeTask(s, b.id); // 작업 탭 '내일'에는 안 보인다(캘린더 그날 칸엔 보임)
  // 작업 탭에서 보이던 A, C, D 중 D 를 맨 위로
  reorderTasks(s, [d.id, a.id, c.id]);
  const all = live(s).filter((t) => dayKey(new Date(t.starts_at)) === day(1)).sort(dayOrder);
  assert.deepEqual(titles(all), ["D", "B", "A", "C"]); // B 는 둘째 자리 그대로
  const g = groupTasks(live(s), new Date(base));
  assert.deepEqual(titles(g.tomorrow), ["D", "A", "C"]);
});

test("다른 날로 옮기면 그 순서는 저절로 무효 — 옮겨 간 날에선 새로 넣은 것처럼 맨 뒤", () => {
  const s = fresh();
  const a = dated(s, "A", 0);
  const b = dated(s, "B", 0);
  reorderTasks(s, [b.id, a.id]);
  const x = timed(s, "X", 1, 9);
  const y = timed(s, "Y", 1, 10);
  reorderTasks(s, [y.id, x.id]);
  postponeToDay(s, b.id, day(1), "내일 할게요");
  assert.equal(manualRank(s.db.tasks[b.id]), null);
  assert.equal(orderDay(s.db.tasks[b.id]), Number(day(1).replaceAll("-", "")));
  const g = groupTasks(live(s), new Date(base));
  assert.deepEqual(titles(g.tomorrow), ["Y", "X", "B"]);
  assert.deepEqual(titles(g.today), ["A"]);
});

test("날짜 없음도 끌어서 순서 — 지난·다가오는 일정(여러 날 섞인 목록)은 시각 순 그대로", () => {
  const s = fresh();
  const p = createTask(s, { title: "책 읽기", schedule: "someday" }, DEFAULT_SETTINGS);
  const q = createTask(s, { title: "방 정리", schedule: "someday" }, DEFAULT_SETTINGS);
  const r = createTask(s, { title: "운동화 사기", schedule: "someday", starred: true }, DEFAULT_SETTINGS);
  reorderTasks(s, [p.id, q.id, r.id]);
  let g = groupTasks(live(s), new Date(base));
  assert.deepEqual(titles(g.someday), ["책 읽기", "방 정리", "운동화 사기"]);
  assert.equal(s.db.tasks[p.id].position, 1); // 날짜 없음은 순번만
  // 모레 이후 두 일정에 번호가 있어도 '다가오는 일정'은 날짜·시각 순
  const late1 = timed(s, "5일 뒤", 5, 9);
  const late2 = timed(s, "3일 뒤", 3, 9);
  reorderTasks(s, [late1.id]);
  reorderTasks(s, [late2.id]);
  g = groupTasks(live(s), new Date(base));
  assert.deepEqual(titles(g.later), ["3일 뒤", "5일 뒤"]);
});

test("여러 줄을 한 번에 저장 — 화면 갱신 한 번, updated_at 도 같이 올라감(다른 기기로 동기화)", () => {
  const s = fresh();
  const ids = ["가", "나", "다", "라"].map((t, i) => timed(s, t, 0, 9 + i).id);
  let calls = 0;
  s.subscribe(() => calls++);
  const stamp = s.db.tasks[ids[0]].updated_at;
  reorderTasks(s, [...ids].reverse());
  assert.equal(calls, 1);
  for (const id of ids) assert.ok(s.db.tasks[id].updated_at >= stamp);
  assert.deepEqual(titles(groupTasks(live(s), new Date(base)).today), ["라", "다", "나", "가"]);
});
