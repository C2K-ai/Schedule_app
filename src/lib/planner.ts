"use client";

import type { PlannerStore } from "./store";
import { addDays, atTime, dayKey, DAY, MIN, nowIso, parseDayKey, startOfDay, uuid } from "./time";
import { dayNoteId } from "./ids";
import type {
  Activity,
  CareerEntry,
  Category,
  ColorKey,
  DayNote,
  DB,
  FocusMode,
  FocusSession,
  Habit,
  LogKind,
  ScheduleKind,
  Settings,
  StudySession,
  Subject,
  Task,
  TaskLog,
} from "./types";

// ───────────────────────── 선택자 ─────────────────────────

export function liveTasks(db: DB): Task[] {
  return Object.values(db.tasks)
    .filter((t) => !t.deleted_at)
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
}

/** 시간표 수업인가 — 시간표에만 보이고 일정(회차)·알림·습관 목록엔 안 들어간다(사용자: "시간표는 시간표") */
export const isClass = (h: Pick<Habit, "in_timetable">) => Boolean(h.in_timetable);

/** 습관 목록·습관 패널·AI 지우기 목록에 쓰는 반복 — 시간표 수업은 뺀다 */
export const routineHabits = (list: Habit[]) => list.filter((h) => !isClass(h));

export function liveHabits(db: DB): Habit[] {
  return Object.values(db.habits)
    .filter((h) => !h.deleted_at)
    .sort((a, b) => a.start_time.localeCompare(b.start_time));
}

/** 시각이 정해진 일정 — 알림·강제·타임라인 대상 (예전 데이터는 schedule 이 없으면 timed) */
export const isTimed = (t: Task) => (t.schedule ?? "timed") === "timed";
export const isSomeday = (t: Task) => t.schedule === "someday";

/** 그날의 일정(시각 지정 + 날짜만). 날짜 없는 할 일은 빠진다. */
export function tasksOnDay(tasks: Task[], day: Date): Task[] {
  const key = dayKey(day);
  return tasks.filter((t) => !isSomeday(t) && dayKey(new Date(t.starts_at)) === key);
}

/** 그날 완료한 것(완료 시각 기준 — 날짜 없는 할 일 포함) */
export function completedOn(tasks: Task[], day: Date): Task[] {
  const key = dayKey(day);
  return tasks.filter((t) => t.status === "done" && t.completed_at && dayKey(new Date(t.completed_at)) === key);
}

export function liveCategories(db: DB): Category[] {
  return Object.values(db.categories)
    .filter((c) => !c.deleted_at)
    .sort((a, b) => a.sort - b.sort || a.created_at.localeCompare(b.created_at));
}

export function dayNoteFor(db: DB, day: string): DayNote | null {
  const n = Object.values(db.day_notes).find((x) => x.day === day && !x.deleted_at);
  return n ?? null;
}

export interface TaskGroups {
  /** 지난 날짜인데 아직 안 끝낸 것(습관 회차 제외) */
  overdue: Task[];
  today: Task[];
  tomorrow: Task[];
  /** 모레 이후 */
  later: Task[];
  someday: Task[];
  /** 오늘 완료한 것(완료 시각 기준) */
  doneToday: Task[];
  /** 오늘 못 한 것(놓침·건너뜀) — 그날 하루만 남겨 두고, 누르면 다시 잡는다 */
  missedToday: Task[];
}

const isOpen = (t: Task) => t.status === "planned" || t.status === "in_progress";
/** 못 한 일정(놓침·건너뜀) — 누르면 편집 대신 '다시 잡기' 창이 뜬다 */
export const isMissed = (t: Task) => t.status === "missed" || t.status === "skipped";

// ───────────────────────── 같은 날 순서(끌어서 바꾸기) ─────────────────────────
//  position = 그날(YYYYMMDD)×ORDER_STEP + 순번(1, 2, 3…), 날짜 없음은 순번만.
//  날짜를 같이 넣어 두면 일정이 다른 날로 옮겨졌을 때(미루기·다시 잡기·다른 기기·옛 버전 앱 어디서든)
//  번호가 저절로 무효가 된다 — 옮겨 간 날에선 '새로 넣은 것'처럼 맨 뒤에 기본 순서로.

export const ORDER_STEP = 10_000;

/** 순서 번호의 날짜 부분 — 날짜 없음은 0 */
export const orderDay = (t: Task) => (isSomeday(t) ? 0 : Number(dayKey(new Date(t.starts_at)).replaceAll("-", "")));

/** 사용자가 정한 순번(그날 것일 때만). 안 정했거나 다른 날 번호면 null */
export function manualRank(t: Task): number | null {
  const p = t.position;
  if (p == null || !Number.isFinite(p)) return null;
  return Math.floor(p / ORDER_STEP) === orderDay(t) ? p % ORDER_STEP : null;
}

type Cmp = (a: Task, b: Task) => number;

/** 정한 순서가 있는 것 먼저(번호 순), 안 정한 것(새로 넣은 것·다른 날에서 온 것)은 그 뒤에 기본 순서로 */
export const withManualOrder =
  (def: Cmp): Cmp =>
  (a, b) => {
    const ra = manualRank(a);
    const rb = manualRank(b);
    if (ra != null && rb != null) return ra - rb || def(a, b);
    if (ra != null) return -1;
    if (rb != null) return 1;
    return def(a, b);
  };

/** 같은 날 기본 순서 — 시각 일정 먼저(시각 순), 날짜만은 그 뒤(만든 순). 날짜만은 그날 0시라 시각만으로는 앞에 와 버린다 */
const dayDefault: Cmp = (a, b) =>
  Number(!isTimed(a)) - Number(!isTimed(b)) ||
  a.starts_at.localeCompare(b.starts_at) ||
  a.created_at.localeCompare(b.created_at) ||
  a.id.localeCompare(b.id);

/** 같은 날 목록 순서(작업 탭 오늘·내일, 캘린더 그날, 미니 창) */
export const dayOrder = withManualOrder(dayDefault);

/** 날짜 없음 목록 순서 — 기본은 별표 먼저, 최근에 만든 것 먼저 */
export const somedayOrder = withManualOrder(
  (a, b) => Number(b.starred) - Number(a.starred) || b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id),
);

/**
 * 같은 날(또는 날짜 없음) 목록을 끌어서 순서를 바꿨을 때. ids = 화면에 보이던 줄들의 새 순서.
 * 화면에 안 보이던 같은 날 일정(완료·필터로 숨은 것·내일 습관 회차)은 제자리를 지키고, 보이던 것들만 그 자리들 안에서 바뀐다.
 * 그날 전체에 번호를 다시 매겨 바뀐 줄만 한 번에 저장한다. 날짜 없음은 아직 할 것(예정·진행 중)만 센다(끝낸 게 쌓여도 가볍게).
 */
export function reorderTasks(store: PlannerStore, ids: string[]) {
  const all = store.db.tasks;
  const first = ids.map((id) => all[id]).find((t) => t && !t.deleted_at);
  if (!first) return;
  const day = orderDay(first);
  const someday = day === 0;
  const peers = Object.values(all)
    .filter((t) => !t.deleted_at && orderDay(t) === day && (!someday || isOpen(t)))
    .sort(someday ? somedayOrder : dayOrder);
  const inPeers = new Set(peers.map((t) => t.id));
  const moving = ids.filter((id, i) => inPeers.has(id) && ids.indexOf(id) === i);
  const set = new Set(moving);
  let k = 0;
  const full = peers.map((t) => (set.has(t.id) ? moving[k++] : t.id));
  const patches = full.flatMap((id, n) => {
    const position = day * ORDER_STEP + n + 1;
    return all[id].position === position ? [] : [{ id, patch: { position } }];
  });
  if (patches.length) store.patchMany("tasks", patches);
}

/** 작업 탭 목록 — 습관 회차는 오늘 것만 보여 준다(앞으로 7일치가 미리 만들어져 있어 목록이 넘친다) */
export function groupTasks(tasks: Task[], now: Date): TaskGroups {
  const today = dayKey(now);
  const tomorrow = dayKey(addDays(startOfDay(now), 1));
  const g: TaskGroups = { overdue: [], today: [], tomorrow: [], later: [], someday: [], doneToday: [], missedToday: [] };
  for (const t of tasks) {
    if (t.status === "done") {
      if (t.completed_at && dayKey(new Date(t.completed_at)) === today) g.doneToday.push(t);
      continue;
    }
    if (!isOpen(t)) {
      if (isMissed(t) && !isSomeday(t) && dayKey(new Date(t.starts_at)) === today) g.missedToday.push(t);
      continue;
    }
    if (isSomeday(t)) {
      g.someday.push(t);
      continue;
    }
    const k = dayKey(new Date(t.starts_at));
    if (k === today) g.today.push(t);
    else if (t.habit_id) continue;
    else if (k < today) g.overdue.push(t);
    else if (k === tomorrow) g.tomorrow.push(t);
    else g.later.push(t);
  }
  // 날짜만 일정은 그날 0시라 시각 일정보다 앞에 온다 — 같은 날 안에선 시각 일정 먼저
  const dk = (t: Task) => dayKey(new Date(t.starts_at));
  const byTime = (a: Task, b: Task) =>
    dk(a) === dk(b)
      ? Number(!isTimed(a)) - Number(!isTimed(b)) || a.starts_at.localeCompare(b.starts_at)
      : a.starts_at.localeCompare(b.starts_at);
  g.overdue.sort(byTime);
  // 오늘·내일·날짜 없음은 끌어서 정한 순서가 먼저(여러 날이 섞인 지난·다가오는 일정은 시각 순 그대로)
  g.today.sort(dayOrder);
  g.tomorrow.sort(dayOrder);
  g.later.sort(byTime);
  g.someday.sort(somedayOrder);
  g.doneToday.sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? ""));
  g.missedToday.sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  return g;
}

/** 화면 표시용 파생 상태 */
export type TaskState =
  | "done"
  | "skipped"
  | "missed"
  | "in_progress"
  | "unchecked" // 끝 시각이 지났는데 체크를 안 함 → 실패로 치지 않고 '했나요?' 물어본다
  | "overdue" // 유예 시간도 지났는데 시작 안 함 → 빨간 경고
  | "late" // 시작 시각은 지났지만 유예 시간 안
  | "soon" // 10분 안에 시작
  | "upcoming";

export function taskState(t: Task, now: number, graceMin: number): TaskState {
  if (t.status === "done") return "done";
  if (t.status === "skipped") return "skipped";
  if (t.status === "missed") return "missed";
  if (t.status === "in_progress") return "in_progress";
  // 날짜만·날짜 없음은 시각 경고 대상이 아니다. 날짜만은 그날이 지나면 '했나요?'(checkinQueue 와 같게)
  if (!isTimed(t)) return !isSomeday(t) && now >= Date.parse(t.ends_at) ? "unchecked" : "upcoming";
  if (now >= Date.parse(t.ends_at)) return "unchecked";
  const start = Date.parse(t.starts_at);
  if (now >= start + graceMin * MIN) return "overdue";
  if (now >= start) return "late";
  if (start - now <= 10 * MIN) return "soon";
  return "upcoming";
}

export interface DayStats {
  total: number;
  done: number;
  skipped: number;
  missed: number;
  inProgress: number;
  remaining: number;
  overdue: number;
  /** 끝났는데 아직 했는지 답하지 않은 일정 */
  unchecked: number;
  rate: number;
  focusMin: number;
}

export function dayStats(tasks: Task[], now: number, graceMin: number, focus: FocusSession[] = []): DayStats {
  let done = 0,
    skipped = 0,
    missed = 0,
    inProgress = 0,
    overdue = 0,
    unchecked = 0;
  for (const t of tasks) {
    const s = taskState(t, now, graceMin);
    if (s === "done") done++;
    else if (s === "skipped") skipped++;
    else if (s === "missed") missed++;
    else if (s === "in_progress") inProgress++;
    else if (s === "overdue") overdue++;
    else if (s === "unchecked") unchecked++;
  }
  const total = tasks.length;
  const focusMin = focus
    .filter((f) => f.mode === "focus" && f.completed)
    .reduce((n, f) => n + (Date.parse(f.planned_end) - Date.parse(f.started_at)) / MIN, 0);
  return {
    total,
    done,
    skipped,
    missed,
    inProgress,
    overdue,
    unchecked,
    remaining: total - done - skipped - missed,
    // 건너뛴 것도 '안 한 것' — 분모에서 빼주지 않는다
    rate: total ? Math.round((done / total) * 100) : 0,
    focusMin: Math.round(focusMin),
  };
}

export function currentTask(tasks: Task[], now: number): Task | null {
  tasks = tasks.filter(isTimed);
  const running = tasks
    .filter((t) => t.status === "in_progress")
    .sort((a, b) => (b.started_at ?? "").localeCompare(a.started_at ?? ""));
  if (running[0]) return running[0];
  return (
    tasks.find(
      (t) => t.status === "planned" && Date.parse(t.starts_at) <= now && now < Date.parse(t.ends_at),
    ) ?? null
  );
}

export function nextTask(tasks: Task[], now: number): Task | null {
  return tasks.find((t) => isTimed(t) && t.status === "planned" && Date.parse(t.starts_at) > now) ?? null;
}

/** 강제 대상: 강제 모드 + 아직 planned + 유예 시간 초과 (최근 7일) */
/** 강제 모드 미시작 경고 — 일정 시간 안(유예 뒤 ~ 끝 전)에만. 끝난 뒤엔 실패로 치지 않고 checkinQueue 가 '했나요?' 묻는다 */
export function enforcementQueue(tasks: Task[], now: number, graceMin: number): Task[] {
  return tasks.filter(
    (t) =>
      isTimed(t) &&
      t.strict &&
      t.status === "planned" &&
      now >= Date.parse(t.starts_at) + graceMin * MIN &&
      now < Date.parse(t.ends_at),
  );
}

/**
 * 끝났는데 체크를 안 한 일정(최근 7일) — 앱을 열면 '했나요?' 하나씩 묻는다. 오래된 것부터.
 * 날짜만 일정은 그날이 지나면(다음 날 0시부터) 묻는다. 날짜 없음은 정한 날이 없어 묻지 않는다.
 */
export function checkinQueue(tasks: Task[], now: number): Task[] {
  return tasks
    .filter(
      (t) =>
        !isSomeday(t) &&
        t.status === "planned" &&
        now >= Date.parse(t.ends_at) &&
        now - Date.parse(t.ends_at) < 7 * DAY,
    )
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
}

export function isExpired(t: Task, now: number) {
  return now >= Date.parse(t.ends_at);
}

export function activeFocus(db: DB): FocusSession | null {
  return (
    Object.values(db.focus_sessions)
      .filter((f) => !f.deleted_at && !f.ended_at)
      .sort((a, b) => b.started_at.localeCompare(a.started_at))[0] ?? null
  );
}

export function focusRemaining(f: FocusSession, now: number): number {
  const ref = f.paused_at ? Date.parse(f.paused_at) : now;
  return Math.max(0, Date.parse(f.planned_end) - ref);
}

export function recentLogs(db: DB, sinceMs: number): TaskLog[] {
  return Object.values(db.task_logs)
    .filter((l) => !l.deleted_at && Date.parse(l.created_at) >= sinceMs)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** 연속 달성 일수 — 오늘은 아직 안 했어도 끊지 않는다 */
export function habitStreak(h: Habit, tasks: Task[], today: Date): number {
  const byDay = new Map<string, Task>();
  for (const t of tasks) if (t.habit_id === h.id && t.occurrence_date) byDay.set(t.occurrence_date, t);
  let streak = 0;
  const created = startOfDay(new Date(h.created_at));
  for (let i = 0; i < 400; i++) {
    const d = addDays(startOfDay(today), -i);
    if (d < created) break;
    if (!h.days.includes(d.getDay())) continue;
    const t = byDay.get(dayKey(d));
    if (t?.status === "done") streak++;
    else if (i === 0) continue;
    else break;
  }
  return streak;
}

// ───────────────────────── 동작 ─────────────────────────

function log(
  store: PlannerStore,
  kind: LogKind,
  task: Task | null,
  extra: Partial<TaskLog> = {},
) {
  const now = nowIso();
  const row: TaskLog = {
    id: uuid(),
    task_id: task?.id ?? null,
    kind,
    reason: null,
    from_starts_at: null,
    to_starts_at: null,
    title: task?.title ?? null,
    created_at: now,
    updated_at: now,
    deleted_at: null,
    ...extra,
  };
  store.put("task_logs", row);
}

export interface TaskInput {
  title: string;
  notes?: string | null;
  color?: ColorKey;
  /** 기본 timed. day 면 day(YYYY-MM-DD)만, someday 면 날짜 없이 */
  schedule?: ScheduleKind;
  starts_at?: string;
  ends_at?: string;
  day?: string;
  category_id?: string | null;
  starred?: boolean;
  reminder_offsets?: number[];
  sound_id?: string | null;
  strict?: boolean;
  /** 붙인 사진(드라이브 파일 id) */
  photo_id?: string | null;
}

/** 일정 종류에 맞는 시작·끝 — 날짜만은 그날 0시~다음날 0시, 날짜 없음은 만든 시각(정렬용) */
export function scheduleWindow(kind: ScheduleKind, opts: { day?: string; starts_at?: string; ends_at?: string }) {
  if (kind === "day") {
    const d = parseDayKey(opts.day ?? dayKey(new Date()));
    return { starts_at: d.toISOString(), ends_at: addDays(d, 1).toISOString() };
  }
  if (kind === "someday") {
    const now = new Date();
    return { starts_at: now.toISOString(), ends_at: new Date(now.getTime() + MIN).toISOString() };
  }
  return { starts_at: opts.starts_at!, ends_at: opts.ends_at! };
}

export function createTask(store: PlannerStore, input: TaskInput, settings: Settings): Task {
  const now = nowIso();
  const kind = input.schedule ?? "timed";
  const timed = kind === "timed";
  const win = scheduleWindow(kind, input);
  const t: Task = {
    id: uuid(),
    habit_id: null,
    occurrence_date: null,
    title: input.title.trim(),
    notes: input.notes ?? null,
    color: input.color ?? "lime",
    starts_at: win.starts_at,
    ends_at: win.ends_at,
    status: "planned",
    started_at: null,
    completed_at: null,
    // 알림·강제는 시각이 정해진 일정에만
    reminder_offsets: timed ? (input.reminder_offsets ?? settings.defaultOffsets) : [],
    sound_id: input.sound_id ?? null,
    strict: timed ? (input.strict ?? true) : false,
    postpone_count: 0,
    created_at: now,
    updated_at: now,
    deleted_at: null,
    schedule: kind,
    category_id: input.category_id ?? null,
    starred: input.starred ?? false,
    // 사진이 있을 때만 칸을 보낸다(사진 없는 일정은 예전과 똑같은 줄)
    ...(input.photo_id ? { photo_id: input.photo_id } : {}),
  };
  store.put("tasks", t);
  return t;
}

/**
 * 인박스(날짜 없음·날짜만)의 할 일을 시간표의 한 시각에 놓는다(PC 끌어 놓기) — 시각 일정이 되고 알림도 기본값으로.
 * 이미 지난 시각이면 강제 모드는 끈다(놓자마자 '미시작' 경고가 뜨지 않게).
 */
export function placeTask(store: PlannerStore, id: string, start: Date, settings: Settings, minutes = 60) {
  const t = store.db.tasks[id];
  if (!t || t.deleted_at) return;
  const end = new Date(start.getTime() + minutes * MIN);
  store.patch("tasks", id, {
    schedule: "timed",
    starts_at: start.toISOString(),
    ends_at: end.toISOString(),
    reminder_offsets: t.reminder_offsets.length ? t.reminder_offsets : settings.defaultOffsets,
    strict: end.getTime() > Date.now(),
  });
}

/** 인박스 — 아직 시각을 안 정한 할 일(날짜 없음 + 오늘 이후 날짜만). 날짜 있는 것 먼저, 그다음 날짜 없음(만든 순) */
export function inboxTasks(tasks: Task[], now = Date.now()): Task[] {
  const today = dayKey(new Date(now));
  return tasks
    .filter(
      (t) =>
        !t.deleted_at &&
        (t.status === "planned" || t.status === "in_progress") &&
        (t.schedule === "someday" || (t.schedule === "day" && dayKey(new Date(t.starts_at)) >= today)),
    )
    .sort((a, b) =>
      a.schedule !== b.schedule ? (a.schedule === "day" ? -1 : 1) : a.schedule === "day" ? a.starts_at.localeCompare(b.starts_at) : a.created_at.localeCompare(b.created_at),
    );
}

export function toggleStar(store: PlannerStore, id: string) {
  const t = store.db.tasks[id];
  if (t) store.patch("tasks", id, { starred: !t.starred });
}

// ───────────────────────── 카테고리 ─────────────────────────

export function createCategory(store: PlannerStore, name: string, color: ColorKey): Category {
  const now = nowIso();
  const sort = Math.max(0, ...Object.values(store.db.categories).map((c) => c.sort)) + 1;
  const c: Category = { id: uuid(), name: name.trim(), color, sort, created_at: now, updated_at: now, deleted_at: null };
  store.put("categories", c);
  return c;
}

export function updateCategory(store: PlannerStore, id: string, patch: Partial<Pick<Category, "name" | "color" | "sort">>) {
  store.patch("categories", id, patch);
}

/** 지워도 그 카테고리의 할 일은 남는다(카테고리 없음으로) */
export function deleteCategory(store: PlannerStore, id: string) {
  store.patch("categories", id, { deleted_at: nowIso() });
  for (const t of Object.values(store.db.tasks)) {
    if (t.category_id === id && !t.deleted_at) store.patch("tasks", t.id, { category_id: null });
  }
}

// ───────────────────────── 하루 노트 ─────────────────────────

export function saveDayNote(store: PlannerStore, day: string, patch: { body?: string; mood?: number | null }) {
  const id = dayNoteId(store.userId, day);
  const cur = store.db.day_notes[id];
  const now = nowIso();
  const next: DayNote = {
    id,
    day,
    body: patch.body ?? cur?.body ?? "",
    mood: patch.mood !== undefined ? patch.mood : (cur?.mood ?? null),
    created_at: cur?.created_at ?? now,
    updated_at: now,
    deleted_at: null,
  };
  store.put("day_notes", next);
  return next;
}

export function updateTask(store: PlannerStore, id: string, patch: Partial<Task>) {
  return store.patch("tasks", id, patch);
}

export function startTask(store: PlannerStore, id: string) {
  const t = store.db.tasks[id];
  if (!t || t.status === "in_progress") return;
  const next = store.patch("tasks", id, {
    status: "in_progress",
    started_at: nowIso(),
    completed_at: null,
  });
  log(store, "started", next);
}

export function completeTask(store: PlannerStore, id: string) {
  const t = store.db.tasks[id];
  if (!t || t.status === "done") return;
  const next = store.patch("tasks", id, {
    status: "done",
    started_at: t.started_at ?? nowIso(),
    completed_at: nowIso(),
  });
  log(store, "completed", next);
}

/** '했나요?'에 '했어요' — 체크를 잊은 것뿐이니 그 일정 시간에 한 것으로 기록한다(완료 시각 = 끝 시각) */
export function confirmDone(store: PlannerStore, id: string) {
  const t = store.db.tasks[id];
  if (!t || t.status === "done") return;
  // 날짜만 일정의 끝은 다음 날 0시 — 그날 안(23:59)에 한 걸로 둔다
  const end = Math.min(Date.parse(t.ends_at) - (isTimed(t) ? 0 : MIN), Date.now());
  const next = store.patch("tasks", id, {
    status: "done",
    started_at: t.started_at ?? t.starts_at,
    completed_at: new Date(Number.isFinite(end) ? end : Date.now()).toISOString(),
  });
  log(store, "completed", next, { reason: "나중에 확인: 했어요" });
}

export function reopenTask(store: PlannerStore, id: string) {
  const t = store.db.tasks[id];
  if (!t) return;
  const next = store.patch("tasks", id, {
    status: t.started_at && t.status === "done" ? "in_progress" : "planned",
    completed_at: null,
  });
  log(store, "reopened", next);
}

export function postponeTask(store: PlannerStore, id: string, newStart: Date, reason: string) {
  const t = store.db.tasks[id];
  if (!t) return;
  const dur = Date.parse(t.ends_at) - Date.parse(t.starts_at);
  const next = store.patch("tasks", id, {
    starts_at: newStart.toISOString(),
    ends_at: new Date(newStart.getTime() + dur).toISOString(),
    status: "planned",
    started_at: null,
    postpone_count: t.postpone_count + 1,
  });
  log(store, "postponed", next, {
    reason,
    from_starts_at: t.starts_at,
    to_starts_at: newStart.toISOString(),
  });
}

/** 날짜만 일정을 다른 날로 미룬다(시각 없이 그날 하루) — '했나요?'에서 못 했을 때 */
export function postponeToDay(store: PlannerStore, id: string, day: string, reason: string) {
  const t = store.db.tasks[id];
  if (!t) return;
  const win = scheduleWindow("day", { day });
  const next = store.patch("tasks", id, {
    ...win,
    status: "planned",
    started_at: null,
    postpone_count: t.postpone_count + 1,
  });
  log(store, "postponed", next, { reason, from_starts_at: t.starts_at, to_starts_at: win.starts_at });
}

export function skipTask(store: PlannerStore, id: string, reason: string) {
  const next = store.patch("tasks", id, { status: "skipped" });
  log(store, "skipped", next, { reason });
}

export function markMissed(store: PlannerStore, id: string, reason: string) {
  const next = store.patch("tasks", id, { status: "missed" });
  log(store, "missed", next, { reason });
}

/**
 * 못 한 일정을 새 시각으로 다시 잡는다 — 길이는 그대로, 상태는 다시 '예정'.
 * 놓침·건너뜀 사유는 이미 기록에 남아 있으니 다시 묻지 않는다.
 */
export function rescheduleTask(store: PlannerStore, id: string, newStart: Date) {
  const t = store.db.tasks[id];
  if (!t) return;
  const dur = isTimed(t) ? Date.parse(t.ends_at) - Date.parse(t.starts_at) : 30 * MIN;
  const next = store.patch("tasks", id, {
    schedule: "timed",
    starts_at: newStart.toISOString(),
    ends_at: new Date(newStart.getTime() + dur).toISOString(),
    status: "planned",
    started_at: null,
    completed_at: null,
  });
  log(store, "reopened", next, { from_starts_at: t.starts_at, to_starts_at: newStart.toISOString() });
}

export function deleteTask(store: PlannerStore, id: string) {
  store.patch("tasks", id, { deleted_at: nowIso() });
}

export function restoreTask(store: PlannerStore, id: string) {
  store.patch("tasks", id, { deleted_at: null });
}

/**
 * 끌어서 옮기기. 이미 시작 시각이 지난 미시작 일정을 뒤로 미는 건 '미루기'이므로
 * 사유 없이 처리하지 않고 false 를 돌려준다(화면이 사유 입력을 띄운다).
 */
export function moveTask(store: PlannerStore, id: string, start: Date, end: Date): boolean {
  const t = store.db.tasks[id];
  if (!t) return true;
  const startedAlready = Date.parse(t.starts_at) <= Date.now();
  if (t.status === "planned" && t.strict && startedAlready && start.getTime() > Date.parse(t.starts_at)) {
    return false;
  }
  store.patch("tasks", id, { starts_at: start.toISOString(), ends_at: end.toISOString() });
  return true;
}

// ───────────────────────── 습관 ─────────────────────────

/** 습관 + 날짜 → 결정적 UUID. 서버 materialize_habits() 와 같은 규칙이라 두 쪽이 만들어도 한 행이 된다. */
export function habitInstanceId(habitId: string, day: string): string {
  const hex = habitId.replace(/-/g, "").slice(0, 24) + day.replace(/-/g, "");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export interface HabitInput {
  title: string;
  color: ColorKey;
  days: number[];
  start_time: string;
  duration_min: number;
  reminder_offsets: number[];
  sound_id: string | null;
  strict: boolean;
  /** 기간이 있는 반복 — 시작·끝 날짜(YYYY-MM-DD). 없으면 계속 */
  start_day?: string | null;
  end_day?: string | null;
  /** 시간표에 보이기·강의실 */
  in_timetable?: boolean;
  place?: string | null;
}

/** 습관 회차를 미리 만드는 날 수 — 기간 없는 반복은 7일, 끝나는 날이 있으면 그날까지(최대 62일) */
export const HABIT_AHEAD = 7;
export const HABIT_MAX_AHEAD = 62;

/** 이 날(YYYY-MM-DD)이 습관 기간 안인가 */
export const inHabitRange = (h: Pick<Habit, "start_day" | "end_day">, key: string) =>
  (!h.start_day || key >= h.start_day) && (!h.end_day || key <= h.end_day);

/** 오늘부터 며칠치 회차를 만들지 — 기간 있는 반복이 있으면 그 끝나는 날까지 */
export function habitHorizon(habits: Habit[], today: Date): number {
  let n = HABIT_AHEAD;
  for (const h of habits) {
    if (!h.active || h.deleted_at || !h.end_day || isClass(h)) continue;
    const days = Math.round((parseDayKey(h.end_day).getTime() - startOfDay(today).getTime()) / DAY) + 1;
    n = Math.max(n, Math.min(HABIT_MAX_AHEAD, days));
  }
  return n;
}

export function createHabit(store: PlannerStore, input: HabitInput): Habit {
  const now = nowIso();
  const h: Habit = {
    id: uuid(),
    // 새 행은 시간표 칸을 늘 채운다 — 옛 행과 한 번에 올라갈 때 빈 칸이 기본값으로 덮이지 않게
    in_timetable: false,
    place: null,
    ...input,
    title: input.title.trim(),
    active: true,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  store.put("habits", h);
  materializeHabits(store, [startOfDay(new Date())]);
  return h;
}

/** 이 날(YYYY-MM-DD)에 이 습관 회차가 있어야 하나 — 켜져 있고, 그 요일이고, 기간 안 */
const habitOn = (h: Habit, key: string) =>
  !isClass(h) && h.active && !h.deleted_at && h.days.includes(parseDayKey(key).getDay()) && inHabitRange(h, key);

/**
 * 습관을 고치면 오늘 이후 아직 시작 안 한 회차도 같이 고친다.
 *  · 새 규칙(요일·기간·멈춤)에서 빠지는 날 → 회차를 지운다.
 *  · 예전 규칙에선 빠져서 지워졌던 날이 새 규칙에 다시 들어오면 → 되살린다(기간을 줄였다 되돌리기, 멈췄다 다시 시작).
 *    예전 규칙 안에서 사용자가 지운 회차(휴강 등)는 그대로 둔다.
 *  · 시각·길이는 바뀌었을 때만, 사용자가 옮기거나 미룬 회차는 빼고 고친다(학기 기간·강의실만 바꿨는데 보강 시각이 돌아가지 않게).
 */
export function updateHabit(store: PlannerStore, id: string, patch: Partial<Habit>) {
  const old = store.db.habits[id];
  const h = store.patch("habits", id, patch);
  if (!h || !old) return;
  const today = dayKey(new Date());
  const now = Date.now();
  const retime = old.start_time !== h.start_time || old.duration_min !== h.duration_min;
  const restyle =
    old.title !== h.title ||
    old.color !== h.color ||
    old.sound_id !== h.sound_id ||
    old.strict !== h.strict ||
    old.reminder_offsets.join() !== h.reminder_offsets.join();
  const style = {
    title: h.title,
    color: h.color,
    reminder_offsets: h.reminder_offsets,
    sound_id: h.sound_id,
    strict: h.strict,
  };
  const slot = (hb: Habit, key: string) => {
    const s = atTime(parseDayKey(key), hb.start_time);
    return { starts_at: s.toISOString(), ends_at: new Date(s.getTime() + hb.duration_min * MIN).toISOString() };
  };
  for (const t of Object.values(store.db.tasks)) {
    if (t.habit_id !== id || t.status !== "planned" || !t.occurrence_date) continue;
    const key = t.occurrence_date;
    if (key < today) continue;
    if (t.deleted_at) {
      if (!habitOn(old, key) && habitOn(h, key)) {
        const at = slot(h, key);
        if (Date.parse(at.starts_at) >= now) store.patch("tasks", t.id, { deleted_at: null, ...style, ...at });
      }
      continue;
    }
    if (!habitOn(h, key)) {
      store.patch("tasks", t.id, { deleted_at: nowIso() });
      continue;
    }
    if (Date.parse(t.starts_at) < now) continue;
    // 서버가 만든 회차는 시각 글자 꼴(+00:00)이 달라서 숫자로 비교한다
    const was = slot(old, key);
    const moved = t.postpone_count > 0 || Date.parse(t.starts_at) !== Date.parse(was.starts_at) || Date.parse(t.ends_at) !== Date.parse(was.ends_at);
    const at = retime && !moved ? slot(h, key) : null;
    if (at && Date.parse(at.starts_at) < now) continue;
    if (!restyle && !at) continue;
    store.patch("tasks", t.id, { ...(restyle ? style : {}), ...(at ?? {}) });
  }
  materializeHabits(store, [startOfDay(new Date())]);
}

/**
 * 시간표 수업으로 만들어졌던 회차를 지운다(지운 표시만 — 되돌릴 수 있게). 예전엔 수업도 일정으로 들어가서
 * 주·일 보기·알림·'했나요?'가 수업으로 가득 찼다. 이제 수업은 시간표에만 보인다.
 */
export function dropClassOccurrences(store: PlannerStore) {
  const classes = new Set(Object.values(store.db.habits).filter(isClass).map((h) => h.id));
  if (!classes.size) return;
  for (const t of Object.values(store.db.tasks)) {
    if (t.habit_id && classes.has(t.habit_id) && !t.deleted_at) store.patch("tasks", t.id, { deleted_at: nowIso() });
  }
}

export function deleteHabit(store: PlannerStore, id: string) {
  updateHabit(store, id, { deleted_at: nowIso(), active: false });
}

/** 보이는 날짜(오늘 이후)에 습관 회차를 만든다. 지난 날짜는 소급하지 않는다. */
export function materializeHabits(store: PlannerStore, days: Date[]) {
  const today = startOfDay(new Date());
  dropClassOccurrences(store);
  const habits = Object.values(store.db.habits).filter((h) => h.active && !h.deleted_at && !isClass(h));
  if (!habits.length) return;
  const openUntil = addDays(today, HABIT_AHEAD - 1);
  for (const day of days) {
    if (day < today) continue;
    const key = dayKey(day);
    for (const h of habits) {
      if (!h.days.includes(day.getDay())) continue;
      if (!inHabitRange(h, key)) continue;
      // 기간 없는 반복은 7일치까지만 미리(끝나는 날이 있는 반복만 그날까지)
      if (!h.end_day && day > openUntil) continue;
      if (startOfDay(new Date(h.created_at)) > day) continue;
      const id = habitInstanceId(h.id, key);
      if (store.db.tasks[id]) continue;
      const start = atTime(day, h.start_time);
      // 만들기 전에 이미 지난 회차(오후에 '매일 아침 7시'를 넣은 날의 7시)는 만들지 않는다 — 바로 '했나요?'가 뜨지 않게
      if (start.getTime() < Date.parse(h.created_at)) continue;
      const created = nowIso();
      const t: Task = {
        id,
        habit_id: h.id,
        occurrence_date: key,
        title: h.title,
        notes: null,
        color: h.color,
        starts_at: start.toISOString(),
        ends_at: new Date(start.getTime() + h.duration_min * MIN).toISOString(),
        status: "planned",
        started_at: null,
        completed_at: null,
        reminder_offsets: h.reminder_offsets,
        sound_id: h.sound_id,
        strict: h.strict,
        postpone_count: 0,
        created_at: created,
        // 자동 생성 회차는 '아주 오래된' 시각 — 다른 기기에서 실제로 고친 내용이 항상 이긴다
        updated_at: new Date(0).toISOString(),
        deleted_at: null,
        schedule: "timed",
        category_id: null,
        starred: false,
      };
      store.put("tasks", t, { mode: "insertIgnore", keepUpdatedAt: true });
    }
  }
}

// ───────────────────────── 집중(뽀모도로) ─────────────────────────

export function startFocus(
  store: PlannerStore,
  settings: Settings,
  opts: { taskId?: string | null; mode?: FocusMode; cycle?: number; minutes?: number } = {},
): FocusSession {
  const cur = activeFocus(store.db);
  if (cur) store.patch("focus_sessions", cur.id, { ended_at: nowIso(), completed: false });
  const mode = opts.mode ?? "focus";
  const cycle = opts.cycle ?? 1;
  const minutes =
    opts.minutes ??
    (mode === "focus"
      ? settings.focusMin
      : cycle % settings.cyclesPerLong === 0
        ? settings.longBreakMin
        : settings.breakMin);
  const now = new Date();
  const f: FocusSession = {
    id: uuid(),
    task_id: opts.taskId ?? null,
    mode,
    started_at: now.toISOString(),
    planned_end: new Date(now.getTime() + minutes * MIN).toISOString(),
    paused_at: null,
    ended_at: null,
    completed: false,
    abandon_reason: null,
    cycle,
    updated_at: now.toISOString(),
    deleted_at: null,
  };
  store.put("focus_sessions", f);
  if (opts.taskId && mode === "focus") startTask(store, opts.taskId);
  return f;
}

export function pauseFocus(store: PlannerStore, id: string) {
  store.patch("focus_sessions", id, { paused_at: nowIso() });
}

export function resumeFocus(store: PlannerStore, id: string) {
  const f = store.db.focus_sessions[id];
  if (!f?.paused_at) return;
  const pausedFor = Date.now() - Date.parse(f.paused_at);
  store.patch("focus_sessions", id, {
    paused_at: null,
    planned_end: new Date(Date.parse(f.planned_end) + pausedFor).toISOString(),
  });
}

export function finishFocus(store: PlannerStore, id: string) {
  const f = store.db.focus_sessions[id];
  if (!f || f.ended_at) return null;
  const next = store.patch("focus_sessions", id, { ended_at: nowIso(), completed: true, paused_at: null });
  if (f.mode === "focus") {
    const task = f.task_id ? store.db.tasks[f.task_id] : null;
    log(store, "focus_done", task ?? null, { title: task?.title ?? "집중 세션" });
  }
  return next;
}

export function abandonFocus(store: PlannerStore, id: string, reason: string) {
  const f = store.db.focus_sessions[id];
  if (!f) return;
  store.patch("focus_sessions", id, { ended_at: nowIso(), completed: false, abandon_reason: reason });
  if (f.mode === "focus") {
    const task = f.task_id ? store.db.tasks[f.task_id] : null;
    log(store, "focus_abandoned", task ?? null, { reason, title: task?.title ?? "집중 세션" });
  }
}

// ───────────────────────── 공부 타이머(열품타 방식) ─────────────────────────

export function liveSubjects(db: DB): Subject[] {
  return Object.values(db.subjects)
    .filter((x) => !x.deleted_at)
    .sort((a, b) => a.sort - b.sort || a.created_at.localeCompare(b.created_at));
}

export function liveStudy(db: DB): StudySession[] {
  return Object.values(db.study_sessions).filter((x) => !x.deleted_at);
}

/** 지금 재고 있는 구간(가장 최근 것) */
export function activeStudy(db: DB): StudySession | null {
  return (
    liveStudy(db)
      .filter((x) => !x.ended_at)
      .sort((a, b) => b.started_at.localeCompare(a.started_at))[0] ?? null
  );
}

/** 공부 하루의 경계 — dayStartHour(기본 6시)부터 다음날 같은 시각까지. 새벽 공부는 전날로 친다. */
export function studyDayStart(at: Date, dayStartHour: number): Date {
  const d = new Date(at.getFullYear(), at.getMonth(), at.getDate(), dayStartHour);
  return at < d ? addDays(d, -1) : d;
}

/** 구간들 중 [from, to) 에 걸친 부분의 초 — 재는 중인 구간은 now 까지 */
export function studySeconds(sessions: StudySession[], from: number, to: number, now: number): number {
  let ms = 0;
  for (const x of sessions) {
    const s = Math.max(Date.parse(x.started_at), from);
    const e = Math.min(x.ended_at ? Date.parse(x.ended_at) : now, to);
    if (e > s) ms += e - s;
  }
  return Math.floor(ms / 1000);
}

/** 과목별 초 (과목 없음 = "") */
export function studyBySubject(sessions: StudySession[], from: number, to: number, now: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const x of sessions) {
    const sec = studySeconds([x], from, to, now);
    if (sec > 0) out.set(x.subject_id ?? "", (out.get(x.subject_id ?? "") ?? 0) + sec);
  }
  return out;
}

/**
 * 10분 플래너 — 하루를 10분 칸으로 나눠 칸마다 가장 오래 공부한 과목을 칠한다(열품타 타임테이블).
 * 돌려주는 배열 길이 = 144, 값 = 과목 id("" = 과목 없음) 또는 null(공부 안 함)
 */
export function tenMinuteGrid(sessions: StudySession[], dayStart: Date, now: number): (string | null)[] {
  const base = dayStart.getTime();
  const cell = 10 * MIN;
  const best: { id: string | null; ms: number }[] = Array.from({ length: 144 }, () => ({ id: null, ms: 0 }));
  const acc = Array.from({ length: 144 }, () => new Map<string, number>());
  for (const x of sessions) {
    const s = Math.max(Date.parse(x.started_at), base);
    const e = Math.min(x.ended_at ? Date.parse(x.ended_at) : now, base + DAY);
    for (let t = s; t < e; ) {
      const i = Math.floor((t - base) / cell);
      const cellEnd = base + (i + 1) * cell;
      const part = Math.min(e, cellEnd) - t;
      const key = x.subject_id ?? "";
      const m = acc[i];
      m.set(key, (m.get(key) ?? 0) + part);
      if (m.get(key)! > best[i].ms) best[i] = { id: key, ms: m.get(key)! };
      t = cellEnd;
    }
  }
  // 1분도 안 되는 칸은 비워 둔다
  return best.map((b) => (b.ms >= MIN ? b.id : null));
}

const MINE_KEY = "must:study-mine";

/** 이 기기에서 시작한 구간 id — '자리 비우면 멈춤'은 이 기기 것만 멈춘다(다른 기기에서 재는 공부를 끊지 않게) */
export function studyStartedHere(id: string): boolean {
  try {
    return (JSON.parse(localStorage.getItem(MINE_KEY) ?? "[]") as string[]).includes(id);
  } catch {
    return false;
  }
}

function rememberMine(id: string) {
  try {
    const list = JSON.parse(localStorage.getItem(MINE_KEY) ?? "[]") as string[];
    localStorage.setItem(MINE_KEY, JSON.stringify([...list.filter((x) => x !== id), id].slice(-20)));
  } catch {
    /* 기록 못 하면 자동 멈춤만 안 된다 */
  }
}

/**
 * 열려 있는 구간을 전부 닫는다 — 두 기기에서 따로 시작한 구간이 동시에 '재는 중'으로 남아 시간이 두 번 쌓이지 않게.
 * 기기 시계가 조금 달라도 끝이 시작보다 앞서지 않게 맞춘다(서버 CHECK 에 걸려 동기화가 통째로 막히지 않게).
 */
function closeOpenStudy(store: PlannerStore, at: Date) {
  for (const x of liveStudy(store.db)) {
    if (x.ended_at) continue;
    const end = Math.max(at.getTime(), Date.parse(x.started_at));
    store.patch("study_sessions", x.id, { ended_at: new Date(end).toISOString() });
  }
}

export function startStudy(store: PlannerStore, subjectId: string | null, taskId: string | null = null): StudySession {
  const now = new Date();
  closeOpenStudy(store, now);
  const iso = now.toISOString();
  const x: StudySession = {
    id: uuid(),
    subject_id: subjectId,
    task_id: taskId,
    started_at: iso,
    ended_at: null,
    created_at: iso,
    updated_at: iso,
    deleted_at: null,
  };
  store.put("study_sessions", x);
  rememberMine(x.id);
  return x;
}

/**
 * 지금 재는 구간을 멈춘다(열린 구간 전부). at 을 주면 그 시각에 그 구간 하나만 멈춘 것으로 — 자리 비움 자동 정지용
 */
export function stopStudy(store: PlannerStore, at?: Date) {
  const cur = activeStudy(store.db);
  if (!cur) return null;
  if (!at) {
    closeOpenStudy(store, new Date());
  } else {
    const end = Math.max(at.getTime(), Date.parse(cur.started_at));
    store.patch("study_sessions", cur.id, { ended_at: new Date(end).toISOString() });
  }
  return store.db.study_sessions[cur.id] ?? null;
}

export function deleteStudySession(store: PlannerStore, id: string) {
  store.patch("study_sessions", id, { deleted_at: nowIso() });
}

export function createSubject(store: PlannerStore, name: string, color: ColorKey): Subject {
  const now = nowIso();
  const sort = Math.max(0, ...Object.values(store.db.subjects).map((x) => x.sort)) + 1;
  const x: Subject = { id: uuid(), name: name.trim(), color, sort, created_at: now, updated_at: now, deleted_at: null };
  store.put("subjects", x);
  return x;
}

export function updateSubject(store: PlannerStore, id: string, patch: Partial<Pick<Subject, "name" | "color" | "sort">>) {
  store.patch("subjects", id, patch);
}

/** 과목을 지워도 공부 기록(시간)은 남는다 */
export function deleteSubject(store: PlannerStore, id: string) {
  const cur = activeStudy(store.db);
  if (cur?.subject_id === id) stopStudy(store);
  store.patch("subjects", id, { deleted_at: nowIso() });
}

// ───────────────────────── 커리어 기록 ─────────────────────────

export function liveCareer(db: DB): CareerEntry[] {
  return Object.values(db.career_entries)
    .filter((x) => !x.deleted_at)
    .sort((a, b) => b.start_day.localeCompare(a.start_day) || b.created_at.localeCompare(a.created_at));
}

export function saveCareer(store: PlannerStore, entry: Omit<CareerEntry, "created_at" | "updated_at" | "deleted_at"> & { created_at?: string }) {
  const now = nowIso();
  const cur = store.db.career_entries[entry.id];
  const row: CareerEntry = { ...entry, created_at: cur?.created_at ?? entry.created_at ?? now, updated_at: now, deleted_at: null };
  store.put("career_entries", row);
  return row;
}

export function deleteCareer(store: PlannerStore, id: string) {
  store.patch("career_entries", id, { deleted_at: nowIso() });
}

export interface CareerItem {
  id: string;
  day: string;
  title: string;
  notes: string | null;
  /** 시각이 있으면 시작 시각(ISO) */
  at: string | null;
  activity: boolean;
}

/** 기간 안에 끝낸 일정·한 일·하루 노트 — AI 가 커리어 문장을 다듬을 재료 */
export function careerMaterial(db: DB, startDay: string, endDay: string) {
  const inRange = (k: string) => k >= startDay && k <= endDay;
  const done: CareerItem[] = Object.values(db.tasks)
    .filter((t) => !t.deleted_at && t.status === "done" && t.completed_at && inRange(dayKey(new Date(t.completed_at))))
    .map((t) => ({
      id: t.id,
      day: dayKey(new Date(t.completed_at!)),
      title: t.title,
      notes: t.notes,
      at: (t.schedule ?? "timed") === "timed" ? t.starts_at : null,
      activity: false,
    }));
  const did: CareerItem[] = liveActivities(db)
    .filter((a) => inRange(a.day))
    .map((a) => ({ id: a.id, day: a.day, title: a.title, notes: a.notes, at: a.starts_at, activity: true }));
  const items = [...done, ...did].sort((a, b) => a.day.localeCompare(b.day) || (a.at ?? "").localeCompare(b.at ?? ""));
  const notes = Object.values(db.day_notes)
    .filter((n) => !n.deleted_at && n.body.trim() && inRange(n.day))
    .sort((a, b) => a.day.localeCompare(b.day));
  return { items, notes };
}

// ───────────────────────── 한 일 기록 ─────────────────────────

export function liveActivities(db: DB): Activity[] {
  return Object.values(db.activities ?? {}).filter((a) => !a.deleted_at);
}

/** 그날 한 일 — 시각 있는 것은 시각 순, 시각 없는 것은 넣은 순으로 뒤에 */
export function activitiesOnDay(list: Activity[], day: string): Activity[] {
  return list
    .filter((a) => a.day === day)
    .sort((a, b) => {
      if (a.starts_at && b.starts_at) return a.starts_at.localeCompare(b.starts_at);
      if (a.starts_at) return -1;
      if (b.starts_at) return 1;
      return a.created_at.localeCompare(b.created_at);
    });
}

/** 한 일의 길이(분). 시각이 없으면 0 */
export const activityMinutes = (a: Activity) =>
  a.starts_at && a.ends_at ? Math.round((Date.parse(a.ends_at) - Date.parse(a.starts_at)) / MIN) : 0;

export function saveActivity(store: PlannerStore, input: Omit<Activity, "created_at" | "updated_at" | "deleted_at" | "id"> & { id?: string }) {
  const id = input.id ?? uuid();
  const cur = store.db.activities[id];
  // 사진 칸을 안 넘긴 저장(다른 곳에서 고칠 때)이면 붙어 있던 사진을 그대로 둔다
  const keepPhoto = input.photo_id === undefined && cur?.photo_id ? { photo_id: cur.photo_id } : {};
  const row: Activity = { ...input, ...keepPhoto, id, created_at: cur?.created_at ?? nowIso(), updated_at: nowIso(), deleted_at: null };
  store.put("activities", row);
  return row;
}

export function deleteActivity(store: PlannerStore, id: string) {
  store.patch("activities", id, { deleted_at: nowIso() });
}

/** 그 날이 든 주의 7일 — 일요일 시작(캘린더 주 보기·변명 노트 주 보기, 달력과 같게) */
export function weekDays(anchor: Date): Date[] {
  const s = startOfDay(anchor);
  const sunday = addDays(s, -s.getDay());
  return Array.from({ length: 7 }, (_, i) => addDays(sunday, i));
}
