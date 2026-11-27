"use client";

import { Bookmark, Check, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { activitiesOnDay, activityMinutes, dayNoteFor, isSomeday, liveCategories, saveDayNote } from "@/lib/planner";
import { addDays, dayKey, fmtDate, fmtSpan, MIN, sameDay, startOfDay, WEEKDAYS } from "@/lib/time";
import { marksOnDay } from "@/lib/marks";
import { OPEN_TIMETABLE, pendingTimetable } from "@/lib/pending";
import { COLOR_HEX } from "@/lib/types";
import { useMedia } from "@/lib/useMedia";
import { ActivityRow, DidButton } from "./ActivityEditor";
import { Board, type View } from "./Board";
import { MarkChip } from "./MarkEditor";
import { usePlanner } from "./PlannerProvider";
import { TaskRow } from "./TasksTab";
import { TimetableView } from "./TimetableView";
import { Button, Card, cx, IconButton, Segmented } from "./ui";

export const MOODS = [
  { v: 1, e: "😞", label: "별로" },
  { v: 2, e: "😕", label: "그저 그래" },
  { v: 3, e: "😐", label: "보통" },
  { v: 4, e: "🙂", label: "좋아" },
  { v: 5, e: "😄", label: "최고" },
];

/** 일요일 시작 6주 칸(일 → 토, 사용자 요청 2026-11-27) */
function monthCells(month: Date): Date[] {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = addDays(first, -first.getDay());
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

const ORDER = [0, 1, 2, 3, 4, 5, 6];

/** 하루 노트 — 그날 할 것·생각·느낌. 칸을 벗어나거나 잠깐 멈추면 자동 저장 */
function DayNote({ day }: { day: Date }) {
  const { store, snap } = usePlanner();
  const key = dayKey(day);
  const note = dayNoteFor(snap.db, key);
  // 고치는 중일 때만 내 글(draft)을 보여 주고, 아니면 늘 저장된 글을 보여 준다 —
  // 다른 기기에서 고친 노트가 실시간으로 들어오면 그대로 보이고, 손대지 않은 노트를 덮어쓰지 않는다
  const [draft, setDraft] = useState<string | null>(null);
  const draftRef = useRef<string | null>(null);
  const [saved, setSaved] = useState<"idle" | "typing" | "saved">("idle");
  const timer = useRef<number | null>(null);

  const flush = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    const d = draftRef.current;
    if (d === null) return;
    draftRef.current = null;
    const cur = dayNoteFor(store.db, key);
    if ((cur?.body ?? "") !== d) {
      saveDayNote(store, key, { body: d });
      setSaved("saved");
    }
    setDraft(null);
  };
  // 다른 날짜로 넘어가거나 화면을 닫을 때 쓰던 내용 저장
  useEffect(() => () => flush(), []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1">
        {MOODS.map((m) => (
          <button
            key={m.v}
            title={m.label}
            aria-label={`기분: ${m.label}`}
            aria-pressed={note?.mood === m.v}
            onClick={() => saveDayNote(store, key, { mood: note?.mood === m.v ? null : m.v })}
            className={cx(
              "grid size-11 place-items-center rounded-xl text-2xl transition",
              note?.mood === m.v ? "scale-110 bg-accent/20" : "opacity-55 grayscale-[40%] hover:opacity-100",
            )}
          >
            {m.e}
          </button>
        ))}
        <span className="ml-auto text-xs text-faint">{saved === "typing" ? "입력 중…" : saved === "saved" ? "저장됨" : ""}</span>
      </div>
      <textarea
        value={draft ?? note?.body ?? ""}
        onChange={(e) => {
          draftRef.current = e.target.value;
          setDraft(e.target.value);
          setSaved("typing");
          if (timer.current) window.clearTimeout(timer.current);
          timer.current = window.setTimeout(flush, 700);
        }}
        onBlur={flush}
        rows={6}
        placeholder="오늘 할 것, 떠오른 생각, 느낌… 자유롭게"
        className="w-full resize-y rounded-2xl border border-line bg-surface-2/60 px-4 py-3 text-[15px] leading-relaxed outline-none placeholder:text-faint focus:border-accent"
      />
    </div>
  );
}

function DayPanel({ day }: { day: Date }) {
  const { tasks, activities, marks, snap, openEditor, openActivity, openMark } = usePlanner();
  const categories = useMemo(() => liveCategories(snap.db), [snap.db]);
  const key = dayKey(day);
  const list = tasks
    .filter((t) => !isSomeday(t) && dayKey(new Date(t.starts_at)) === key && t.status !== "skipped")
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const did = activitiesOnDay(activities, key);
  const didMin = did.reduce((n, a) => n + activityMinutes(a), 0);
  const dayMarks = marksOnDay(marks, key);
  return (
    <Card className="p-4 md:p-5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-lg font-bold">{fmtDate(day)}</h3>
        <div className="flex gap-1.5">
          <Button size="sm" variant="soft" onClick={() => openEditor({ schedule: "day", day: key, start: new Date(startOfDay(day).getTime() + 9 * 3600_000) })}>
            <Plus size={14} /> 할 일
          </Button>
          <DidButton onClick={() => openActivity({ day: key })} />
        </div>
      </div>
      {/* 표시(생일·기념일·여행) — 할 일·한 일과 따로, 체크 없이 */}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {dayMarks.map((m) => (
          <MarkChip key={m.id} m={m} onClick={() => openMark({ markId: m.id })} />
        ))}
        <button
          type="button"
          onClick={() => openMark({ day: key })}
          className="inline-flex items-center gap-1 rounded-xl border border-dashed border-[#f472b6]/60 px-2.5 py-1.5 text-[13px] font-semibold text-[#f472b6] hover:bg-[#f472b6]/10"
        >
          <Bookmark size={13} /> 표시{dayMarks.length === 0 && <span className="font-normal text-muted"> · 생일·기념일</span>}
        </button>
      </div>
      {list.length === 0 ? (
        <p className="py-4 text-sm text-muted">이날 일정이 없어요.</p>
      ) : (
        <ul className="-mx-2 mt-2">
          {list.map((t) => (
            <TaskRow key={t.id} t={t} categories={categories} />
          ))}
        </ul>
      )}
      <div className="mt-4 border-t border-line pt-4">
        <p className="mb-2 flex items-center gap-1.5 text-[13px] font-bold text-did">
          <Check size={14} strokeWidth={3} /> 한 일
          {did.length > 0 && (
            <span className="font-normal text-muted">
              {did.length}개{didMin > 0 && ` · ${fmtSpan(didMin * MIN)}`}
            </span>
          )}
        </p>
        {did.length === 0 ? (
          <button
            onClick={() => openActivity({ day: key })}
            className="w-full rounded-2xl border border-dashed border-line-strong px-4 py-3 text-left text-sm text-muted transition hover:border-did hover:text-fg"
          >
            이날 한 일을 남겨 보세요 — 계획 없이 한 것도 괜찮아요.
          </button>
        ) : (
          <ul className="space-y-1.5">
            {did.map((a) => (
              <ActivityRow key={a.id} a={a} categories={categories} />
            ))}
          </ul>
        )}
      </div>
      <div className="mt-4 border-t border-line pt-4">
        <p className="mb-2 text-[13px] font-bold text-muted">하루 노트</p>
        <DayNote key={key} day={day} />
      </div>
    </Card>
  );
}

/** 캘린더 탭에서 지금 고른 날 — 화면 아래 + 버튼이 이날로 새 일정을 연다(캘린더 탭이 아니면 null) */
export const calendarPick: { day: Date | null } = { day: null };

function MonthGrid({ month, selected, onSelect }: { month: Date; selected: Date; onSelect: (d: Date) => void }) {
  const { tasks, activities, marks: markList, snap } = usePlanner();
  const cells = useMemo(() => monthCells(month), [month]);
  const flags = useMemo(() => new Map(cells.map((d) => [dayKey(d), marksOnDay(markList, dayKey(d))])), [cells, markList]);
  const marks = useMemo(() => {
    const m = new Map<string, { open: number; done: number }>();
    for (const t of tasks) {
      if (isSomeday(t) || t.status === "skipped") continue;
      const k = dayKey(new Date(t.starts_at));
      const cur = m.get(k) ?? { open: 0, done: 0 };
      if (t.status === "done") cur.done++;
      else cur.open++;
      m.set(k, cur);
    }
    return m;
  }, [tasks]);
  const did = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of activities) m.set(a.day, (m.get(a.day) ?? 0) + 1);
    return m;
  }, [activities]);
  const notes = useMemo(() => {
    const m = new Map<string, { mood: number | null; hasBody: boolean }>();
    for (const n of Object.values(snap.db.day_notes)) {
      if (n.deleted_at) continue;
      if (n.body.trim() || n.mood) m.set(n.day, { mood: n.mood, hasBody: Boolean(n.body.trim()) });
    }
    return m;
  }, [snap.db.day_notes]);
  const today = new Date();
  return (
    <div>
      <div className="grid grid-cols-7 pb-1 text-center text-xs font-semibold text-muted">
        {ORDER.map((d) => (
          <span key={d} className={cx(d === 0 && "text-danger", d === 6 && "text-[#7dd3fc]")}>
            {WEEKDAYS[d]}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {cells.map((d) => {
          const k = dayKey(d);
          const inMonth = d.getMonth() === month.getMonth();
          const sel = sameDay(d, selected);
          const isToday = sameDay(d, today);
          const mk = marks.get(k);
          const nt = notes.get(k);
          const dn = did.get(k) ?? 0;
          return (
            <button
              key={k}
              onClick={() => onSelect(d)}
              className={cx(
                "relative flex aspect-[4/5] flex-col items-center justify-start rounded-xl pt-1 transition md:aspect-[1.15] md:pt-1.5",
                sel ? "bg-accent text-accent-fg" : "hover:bg-surface-2",
                !inMonth && !sel && "opacity-35",
              )}
            >
              <span
                className={cx(
                  "grid size-7 place-items-center rounded-full font-mono text-sm font-bold tabular-nums",
                  isToday && !sel && "ring-2 ring-accent",
                  !sel && d.getDay() === 0 && "text-danger",
                )}
              >
                {d.getDate()}
              </span>
              {nt?.mood && <span className="text-[12px] leading-none md:text-base">{MOODS[nt.mood - 1].e}</span>}
              {(flags.get(k)?.length ?? 0) > 0 && (
                <span className="mt-0.5 flex max-w-full items-center gap-0.5 px-0.5 text-[10px] leading-tight font-semibold md:text-[11px]">
                  {flags.get(k)![0].emoji ? (
                    <span>{flags.get(k)![0].emoji}</span>
                  ) : (
                    <span className="size-1.5 shrink-0 rounded-full" style={{ background: COLOR_HEX[flags.get(k)![0].color] }} />
                  )}
                  <span className="truncate max-md:hidden">{flags.get(k)![0].title}</span>
                  {flags.get(k)!.length > 1 && <span className="opacity-70">+{flags.get(k)!.length - 1}</span>}
                </span>
              )}

              <span className="absolute bottom-1 flex items-center gap-1 md:bottom-1.5">
                {mk && mk.open > 0 && <span className={cx("size-1.5 rounded-full", sel ? "bg-accent-fg" : "bg-accent")} />}
                {mk && mk.open === 0 && mk.done > 0 && <span className={cx("size-1.5 rounded-full", sel ? "bg-accent-fg/70" : "bg-ok")} />}
                {nt?.hasBody && <span className={cx("size-1.5 rounded-full", sel ? "bg-accent-fg/60" : "bg-[#a78bfa]")} />}
                {dn > 0 && (
                  <span
                    className={cx("inline-flex items-center font-mono text-[10px] leading-none font-bold tabular-nums", sel ? "text-accent-fg" : "text-did")}
                    aria-label={`한 일 ${dn}개`}
                  >
                    <Check size={9} strokeWidth={4} />
                    {dn}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
      <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        <span className="inline-flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-accent" /> 남은 일정</span>
        <span className="inline-flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-ok" /> 다 끝낸 날</span>
        <span className="inline-flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-[#a78bfa]" /> 노트</span>
        <span className="inline-flex items-center gap-1 text-did"><Check size={11} strokeWidth={3.5} /> 한 일</span>
      </p>
    </div>
  );
}

export function CalendarTab() {
  // 메뉴 '시간표'·Write 의 '시간표에 넣기'로 오면 바로 시간표 보기
  const [mode, setMode] = useState<"month" | View | "timetable">(() => (pendingTimetable.peek() ? "timetable" : "month"));
  useEffect(() => {
    const go = () => setMode("timetable");
    window.addEventListener(OPEN_TIMETABLE, go);
    return () => window.removeEventListener(OPEN_TIMETABLE, go);
  }, []);
  const [selected, setSelected] = useState(() => startOfDay(new Date()));
  // 아래 + 버튼(Shell)이 고른 날에 일정을 만들게 — 캘린더 탭을 떠나면 비운다
  useEffect(() => {
    calendarPick.day = selected;
    return () => {
      calendarPick.day = null;
    };
  }, [selected]);
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const wide = useMedia("(min-width: 1024px)");
  const pick = (d: Date) => {
    setSelected(startOfDay(d));
    if (d.getMonth() !== month.getMonth() || d.getFullYear() !== month.getFullYear()) setMonth(new Date(d.getFullYear(), d.getMonth(), 1));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          value={mode}
          onChange={setMode}
          options={[
            { value: "month", label: "월" },
            { value: "week", label: "주" },
            { value: "day", label: "일" },
            { value: "timetable", label: "시간표" },
          ]}
        />
        {mode === "month" && (
          <div className="ml-auto flex items-center">
            <IconButton label="이전 달" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>
              <ChevronLeft size={20} />
            </IconButton>
            <p className="min-w-[96px] text-center font-bold">
              {month.getFullYear()}년 {month.getMonth() + 1}월
            </p>
            <IconButton label="다음 달" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>
              <ChevronRight size={20} />
            </IconButton>
            <Button size="sm" variant="outline" onClick={() => pick(new Date())}>
              오늘
            </Button>
          </div>
        )}
      </div>

      {mode === "timetable" ? (
        <TimetableView />
      ) : mode === "month" ? (
        <div className={cx("grid items-start gap-4", wide && "grid-cols-[minmax(0,1fr)_400px]")}>
          <Card className="p-3 md:p-4">
            <MonthGrid month={month} selected={selected} onSelect={pick} />
          </Card>
          <DayPanel day={selected} />
        </div>
      ) : (
        <Board selected={selected} setSelected={pick} view={mode} setView={setMode} />
      )}
    </div>
  );
}
