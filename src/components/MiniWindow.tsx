"use client";

// 미니 창 — PC(크롬·엣지)에서 '항상 위에 떠 있는 작은 DREAM 창'(Document Picture-in-Picture, 2026-12 사용자 요청).
//   위: 작은 월 달력(일요일 시작, 일정 있는 날 점) / 아래: 고른 날(기본 오늘) 일정 + 지금·다음 일정까지 남은 시간.
//   앱과 같은 React 트리(createPortal)라 일정을 고치면 미니 창도 바로 바뀌고, 동그라미로 완료도 된다.
//   앱(창)이 켜져 있어야 떠 있다(최소화는 괜찮음). 여는 데 클릭 한 번이 필요하다(브라우저 규칙). 폰은 지원 안 함.
import { Check, ChevronLeft, ChevronRight, PictureInPicture2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { marksOnDay } from "@/lib/marks";
import { completeTask, confirmDone, currentTask, isSomeday, isTimed, nextTask, reopenTask, taskState, tasksOnDay } from "@/lib/planner";
import { addDays, dayKey, fmtSpan, fmtTime, parseDayKey, WEEKDAYS } from "@/lib/time";
import { COLOR_HEX, type Task } from "@/lib/types";
import { useNow } from "@/lib/useNow";
import { usePlanner } from "./PlannerProvider";
import { cx, IconButton } from "./ui";

interface PipApi {
  requestWindow: (o: { width: number; height: number }) => Promise<Window>;
  window: Window | null;
}
const pipApi = (): PipApi | null =>
  typeof window !== "undefined" && "documentPictureInPicture" in window
    ? (window as unknown as { documentPictureInPicture: PipApi }).documentPictureInPicture
    : null;

/** CSS 안의 상대 주소(글꼴 등)를 그 CSS 파일 기준 절대 주소로 */
export function absolutizeCss(css: string, sheetHref: string): string {
  return css.replace(/url\((['"]?)([^'")]+)\1\)/g, (m, _q: string, u: string) =>
    /^(data:|blob:|https?:|\/\/|#)/.test(u) ? m : `url("${new URL(u, sheetHref).href}")`,
  );
}

/**
 * 앱의 글꼴·색·배치(CSS)와 테마 표시를 미니 창에 옮기고, 테마가 바뀌면 따라간다.
 * 미니 창 문서는 about:blank 라 CSS 파일을 다시 받지 않고 내용을 그대로 넣는다(같은 출처라 읽을 수 있음).
 */
function copyLook(w: Window) {
  const head = w.document.head;
  // 인라인 CSS 의 상대 주소(/_next/…)도 앱 주소 기준으로 풀리게
  const base = w.document.createElement("base");
  base.href = document.baseURI;
  head.appendChild(base);
  for (const sheet of [...document.styleSheets]) {
    let css: string;
    try {
      css = [...sheet.cssRules].map((r) => r.cssText).join("\n");
    } catch {
      // 다른 출처 CSS(읽기 막힘) — 파일 주소로 걸어 둔다
      if (sheet.href) {
        const l = w.document.createElement("link");
        l.rel = "stylesheet";
        l.href = sheet.href;
        head.appendChild(l);
      }
      continue;
    }
    const st = w.document.createElement("style");
    st.textContent = sheet.href ? absolutizeCss(css, sheet.href) : css;
    head.appendChild(st);
  }
  const sync = () => {
    for (const a of [...document.documentElement.attributes]) w.document.documentElement.setAttribute(a.name, a.value);
  };
  sync();
  const mo = new MutationObserver(sync);
  mo.observe(document.documentElement, { attributes: true });
  w.addEventListener("pagehide", () => mo.disconnect());
}

/** 위쪽 막대의 '미니 창' 버튼 — 미니 창을 지원하는 PC 브라우저에서만 보인다 */
export function MiniWindowButton() {
  const [supported] = useState(() => Boolean(pipApi()));
  const [win, setWin] = useState<Window | null>(null);
  if (!supported) return null;
  const open = async () => {
    const api = pipApi();
    if (!api) return;
    if (api.window) return api.window.focus();
    try {
      const w = await api.requestWindow({ width: 340, height: 600 });
      w.document.title = "DREAM 미니";
      copyLook(w);
      w.addEventListener("pagehide", () => setWin(null));
      setWin(w);
    } catch {
      /* 다른 미니 창이 떠 있거나 브라우저가 막음 — 조용히 */
    }
  };
  return (
    <>
      <IconButton label="미니 창 — 항상 위에 떠 있는 작은 달력" onClick={() => void open()} className="max-md:hidden">
        <PictureInPicture2 size={19} />
      </IconButton>
      {win && createPortal(<MiniCalendar onClose={() => win.close()} />, win.document.body)}
    </>
  );
}

/** 아직 할 일정(예정·진행 중) */
const isOpen = (t: Task) => t.status === "planned" || t.status === "in_progress";

function MiniCalendar({ onClose }: { onClose: () => void }) {
  const { tasks, marks, store, settings } = usePlanner();
  const now = useNow(30_000);
  const today = dayKey(new Date(now));
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [sel, setSel] = useState<string | null>(null);
  const day = sel ?? today;

  // 일요일 시작 6주(캘린더 탭과 같게)
  const cells = useMemo(() => {
    const start = addDays(month, -month.getDay());
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
  }, [month]);
  // 남은 일정이 있는 날에 점
  const busy = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of tasks) {
      if (isSomeday(t) || !isOpen(t)) continue;
      const k = dayKey(new Date(t.starts_at));
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  }, [tasks]);
  const list = useMemo(
    () =>
      tasksOnDay(tasks, parseDayKey(day)).sort((a, b) =>
        isTimed(a) !== isTimed(b) ? (isTimed(a) ? -1 : 1) : isTimed(a) ? a.starts_at.localeCompare(b.starts_at) : a.title.localeCompare(b.title),
      ),
    [tasks, day],
  );
  const dayMarks = marksOnDay(marks, day);
  const cur = day === today ? currentTask(tasks, now) : null;
  const next = day === today ? nextTask(tasks, now) : null;
  const left = list.filter(isOpen).length;
  const d = parseDayKey(day);

  const toggle = (t: Task) => {
    if (t.status === "done") return reopenTask(store, t.id);
    if (!isOpen(t)) return;
    if (taskState(t, now, settings.graceMin) === "unchecked") return confirmDone(store, t.id);
    completeTask(store, t.id);
  };

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-bg text-fg select-none">
      <div className="flex items-center gap-1 px-3 pt-2.5 pb-1">
        <p className="min-w-0 flex-1 truncate text-sm font-bold">
          {month.getFullYear()}년 {month.getMonth() + 1}월
        </p>
        <IconButton label="이전 달" className="size-7" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>
          <ChevronLeft size={16} />
        </IconButton>
        <button
          onClick={() => {
            setMonth(new Date(new Date(now).getFullYear(), new Date(now).getMonth(), 1));
            setSel(null);
          }}
          className="h-7 rounded-lg px-2 text-xs font-semibold text-muted hover:bg-surface-2 hover:text-fg"
        >
          오늘
        </button>
        <IconButton label="다음 달" className="size-7" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>
          <ChevronRight size={16} />
        </IconButton>
        <IconButton label="미니 창 닫기" className="size-7" onClick={onClose}>
          <X size={15} />
        </IconButton>
      </div>

      <div className="grid grid-cols-7 px-2 text-center text-[11px] font-semibold text-muted">
        {[0, 1, 2, 3, 4, 5, 6].map((w) => (
          <span key={w} className={cx(w === 0 && "text-danger", w === 6 && "text-[#7dd3fc]")}>
            {WEEKDAYS[w]}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-0.5 px-2 pb-2">
        {cells.map((c) => {
          const k = dayKey(c);
          const inMonth = c.getMonth() === month.getMonth();
          const n = busy.get(k) ?? 0;
          return (
            <button
              key={k}
              onClick={() => setSel(k === today ? null : k)}
              className={cx(
                "flex h-9 flex-col items-center justify-center rounded-lg font-mono text-[13px] tabular-nums transition",
                k === day ? "bg-accent font-bold text-accent-fg" : "hover:bg-surface-2",
                k === today && k !== day && "font-bold text-accent-text ring-1 ring-accent/70",
                !inMonth && k !== day && "opacity-35",
                c.getDay() === 0 && k !== day && inMonth && "text-danger",
              )}
            >
              {c.getDate()}
              <span className={cx("mt-0.5 size-1 rounded-full", n ? (k === day ? "bg-accent-fg" : "bg-accent") : "bg-transparent")} />
            </button>
          );
        })}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto border-t border-line px-3 py-2.5">
        <p className="mb-1.5 text-xs font-semibold text-muted">
          {d.getMonth() + 1}월 {d.getDate()}일 ({WEEKDAYS[d.getDay()]}){day === today ? " · 오늘" : ""}
          {left ? ` · 남은 일정 ${left}개` : ""}
        </p>
        {(cur || next) && (
          <p className="mb-2 rounded-xl bg-[color-mix(in_oklab,var(--accent)_14%,transparent)] px-3 py-2 text-[13px] font-semibold">
            {cur
              ? `▶ 지금 ${cur.title} (~${fmtTime(cur.ends_at)})`
              : next && `다음 ${fmtTime(next.starts_at)} ${next.title} · ${fmtSpan(Date.parse(next.starts_at) - now)} 남음`}
          </p>
        )}
        {dayMarks.map((m) => (
          <p key={m.id} className="mb-1 truncate text-xs font-semibold text-[#f9a8d4]">
            🔖 {m.title}
          </p>
        ))}
        {list.length === 0 && <p className="py-3 text-center text-sm text-muted">이날 일정이 없어요</p>}
        <ul className="space-y-0.5">
          {list.map((t) => {
            const done = t.status === "done";
            const closed = !isOpen(t) && !done;
            return (
              <li key={t.id} className="flex items-center gap-2 rounded-lg px-1 py-1.5">
                <button
                  aria-label={done ? "완료 취소" : "완료"}
                  onClick={() => toggle(t)}
                  disabled={closed}
                  className={cx(
                    "grid size-5 shrink-0 place-items-center rounded-full border-2 transition",
                    done ? "border-ok bg-ok text-white" : closed ? "border-muted opacity-50" : "border-line-strong hover:border-accent",
                  )}
                >
                  {done && <Check size={12} strokeWidth={3} />}
                </button>
                <span className="size-1.5 shrink-0 rounded-full" style={{ background: COLOR_HEX[t.color] }} />
                <span className={cx("min-w-0 flex-1 truncate text-[13px]", (done || closed) && "text-muted line-through")}>
                  <span className="mr-1.5 font-mono text-xs text-muted tabular-nums">{isTimed(t) ? fmtTime(t.starts_at) : "시간 미정"}</span>
                  {t.title}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
