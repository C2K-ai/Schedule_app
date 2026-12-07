"use client";

// 미니 창 — PC 에서 DREAM 옆에 띄워 두는 작은 달력 창(2026-12 사용자 요청).
//   위: 작은 월 달력(일요일 시작, 일정 있는 날 점) / 아래: 고른 날(기본 오늘) 일정 + 지금·다음 일정까지 남은 시간.
//   아래 목록은 접을 수 있다(접으면 창도 달력만큼 줄고, 펴면 원래 높이로).
//   · 따로 도는 작은 창(window.open → 앱 주소?mini=1)이라 DREAM 창을 꺼도 그대로 떠 있다. 이 기기 저장소를 같이 써서
//     한쪽에서 고치면 다른 쪽도 바로 바뀐다(store 의 storage 이벤트) + 로그인했으면 서버 실시간 동기화도.
//   · 📌 항상 위(크롬·엣지): Document Picture-in-Picture 로 다른 창 위에 띄운다. 그 창은 미니 창이 연 것이라
//     미니 창(보통 창)은 작게 줄어 뒤에 남는다 — 닫으면 같이 닫힌다(브라우저 규칙). 켤 때마다 클릭 한 번 필요(브라우저 규칙).
//   · 알림·알람·잠금화면 카드는 본 앱(Shell)만 돌린다 — 미니 창에선 안 돈다(알림이 두 번 가지 않게). 일기도 안 연다.
import { Check, ChevronDown, ChevronLeft, ChevronRight, PictureInPicture2, Pin, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { marksOnDay } from "@/lib/marks";
import { completeTask, confirmDone, currentTask, dayOrder, isSomeday, isTimed, nextTask, reopenTask, taskState, tasksOnDay } from "@/lib/planner";
import { cloudEnabled } from "@/lib/supabase";
import { addDays, dayKey, fmtSpan, fmtTime, parseDayKey, WEEKDAYS } from "@/lib/time";
import { COLOR_HEX, type Task } from "@/lib/types";
import { useNow } from "@/lib/useNow";
import { usePlanner } from "./PlannerProvider";
import { cx, IconButton } from "./ui";

/** 미니 창 주소 표시(?mini=1) — App 이 보고 미니 화면만 그린다 */
export const MINI_PARAM = "mini";
export const isMiniWindow = () => typeof window !== "undefined" && new URLSearchParams(window.location.search).has(MINI_PARAM);

const MINI_NAME = "dream-mini";
const MINI_TITLE = "DREAM 미니";
/** 본 앱 ↔ 미니 창 '떠 있어?' 묻기 */
const CHAN = "must:mini";
/** 미니 창 크기·자리(다음에 같은 자리에) */
const GEOM_KEY = "must:mini-geom";
/** 아래 목록 펼침(1)·접음(0) */
const LIST_KEY = "must:mini-list";
/** 목록을 접기 전 창 높이(펼 때 되돌림) */
const TALL_KEY = "must:mini-tall";

const load = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const save = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* 저장 못 하면 이번만 */
  }
};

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
 * 앱의 글꼴·색·배치(CSS)와 테마 표시를 항상 위 창에 옮기고, 테마가 바뀌면 따라간다.
 * 그 창 문서는 about:blank 라 CSS 파일을 다시 받지 않고 내용을 그대로 넣는다(같은 출처라 읽을 수 있음).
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

// ───────── 본 앱 쪽: 위쪽 막대 '미니 창' 버튼 ─────────

/** 이 본 앱 창이 연 미니 창 — 다시 누르면 새로 안 열고 앞으로 */
let opened: Window | null = null;

/** 다른 DREAM 창이 연 미니 창이 떠 있는지(이름으로는 연 창이 다르면 못 찾는다) */
function miniAlive(): Promise<boolean> {
  if (typeof BroadcastChannel === "undefined") return Promise.resolve(false);
  const bc = new BroadcastChannel(CHAN);
  let t = 0;
  return new Promise<boolean>((resolve) => {
    const done = (v: boolean) => {
      window.clearTimeout(t);
      bc.close();
      resolve(v);
    };
    t = window.setTimeout(() => done(false), 200);
    bc.onmessage = (e) => {
      if (e.data === "pong") done(true);
    };
    bc.postMessage("ping");
  });
}

/** 지난번 크기·자리로 미니 창을 연다(처음엔 340×600) */
function openMini(): Window | null {
  let g: { w: number; h: number; x?: number; y?: number } = { w: 340, h: 600 };
  try {
    const s = JSON.parse(load(GEOM_KEY) ?? "null");
    if (s && s.w >= 220 && s.h >= 160) g = s;
  } catch {
    /* 처음 */
  }
  const pos = Number.isFinite(g.x) && Number.isFinite(g.y) ? `,left=${Math.round(g.x!)},top=${Math.round(g.y!)}` : "";
  return window.open(`${location.pathname}?${MINI_PARAM}=1`, MINI_NAME, `popup,width=${Math.round(g.w)},height=${Math.round(g.h)}${pos}`);
}

export function MiniWindowButton() {
  const { toast } = usePlanner();
  const open = async () => {
    if (opened && !opened.closed) return opened.focus();
    if (await miniAlive()) {
      toast({ text: "미니 창이 이미 떠 있어요 — 안 보이면 작업 표시줄의 'DREAM 미니'를 눌러 주세요." });
      return;
    }
    opened = openMini();
    if (!opened) toast({ text: "팝업이 막혀서 미니 창을 못 열었어요 — 주소창 오른쪽의 팝업 차단 표시에서 '허용'을 눌러 주세요.", tone: "danger", ttl: 9000 });
  };
  return (
    <IconButton label="미니 창 — 작은 달력 창(DREAM 을 꺼도 떠 있어요)" onClick={() => void open()} className="max-md:hidden">
      <PictureInPicture2 size={19} />
    </IconButton>
  );
}

// ───────── 미니 창 쪽(?mini=1) ─────────

/** 미니 창 화면 — 보통 창에 달력을 그리고, 📌 을 누르면 항상 위 창으로 옮긴다 */
export function MiniApp() {
  const { session } = usePlanner();
  const [canPin] = useState(() => Boolean(pipApi()));
  const [pip, setPip] = useState<Window | null>(null);
  const pinned = useRef(false);
  const before = useRef<{ w: number; h: number } | null>(null);

  // 창 제목(작업 표시줄 이름) — Next 가 앱 제목(DREAM)으로 되돌려 놓아도 다시 '미니'로
  useEffect(() => {
    const fix = () => {
      if (document.title !== MINI_TITLE) document.title = MINI_TITLE;
    };
    fix();
    const mo = new MutationObserver(fix);
    mo.observe(document.head, { subtree: true, childList: true, characterData: true });
    return () => mo.disconnect();
  }, []);

  // 본 앱이 '미니 창 떠 있어?' 물으면 대답하고 앞으로 나온다
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const bc = new BroadcastChannel(CHAN);
    bc.onmessage = (e) => {
      if (e.data !== "ping") return;
      bc.postMessage("pong");
      window.focus();
    };
    return () => bc.close();
  }, []);

  // 창 크기·자리 기억 — 항상 위일 땐 이 창을 작게 줄여 두니 그 크기는 안 남긴다
  useEffect(() => {
    let t = 0;
    const remember = () => {
      if (pinned.current) return;
      save(GEOM_KEY, JSON.stringify({ w: window.innerWidth, h: window.innerHeight, x: window.screenX, y: window.screenY }));
    };
    const onResize = () => {
      window.clearTimeout(t);
      t = window.setTimeout(remember, 400);
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("pagehide", remember);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pagehide", remember);
    };
  }, []);

  const pin = async () => {
    const api = pipApi();
    if (!api || pinned.current) return;
    let w: Window;
    try {
      w = await api.requestWindow({ width: window.innerWidth, height: window.innerHeight });
    } catch {
      return; // 브라우저가 막음 — 보통 창 그대로
    }
    w.document.title = MINI_TITLE;
    copyLook(w);
    pinned.current = true;
    before.current = { w: window.outerWidth, h: window.outerHeight };
    w.addEventListener("pagehide", () => {
      pinned.current = false;
      setPip(null);
      const b = before.current;
      if (b)
        try {
          window.resizeTo(b.w, b.h);
        } catch {
          /* 못 늘리면 그대로 */
        }
    });
    setPip(w);
    // 이 창은 안내만 남기고 작게 — 뒤에 두거나 최소화하면 된다
    try {
      window.resizeTo(window.outerWidth, window.outerHeight - window.innerHeight + 170);
    } catch {
      /* 못 줄이면 그대로 */
    }
  };

  if (session.ready && cloudEnabled && !session.userId)
    return <p className="grid h-dvh place-items-center bg-bg p-6 text-center text-sm text-muted">DREAM 앱에서 로그인하면 여기에 일정이 보여요.</p>;
  return (
    <>
      {pip ? (
        <PinnedStub onUnpin={() => pip.close()} />
      ) : (
        <MiniCalendar canPin={canPin} onPin={() => void pin()} onClose={() => window.close()} />
      )}
      {pip &&
        createPortal(
          <MiniCalendar
            pinned
            onPin={() => pip.close()}
            onClose={() => {
              pip.close();
              window.close();
            }}
          />,
          pip.document.body,
        )}
    </>
  );
}

/** 항상 위로 옮긴 동안 원래 미니 창에 남는 안내 */
function PinnedStub({ onUnpin }: { onUnpin: () => void }) {
  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-1.5 bg-bg px-4 text-center text-fg select-none">
      <p className="text-sm font-bold">📌 항상 위에 띄워 놨어요</p>
      <p className="text-xs leading-relaxed text-muted">이 창은 닫지 말고 뒤에 두세요(최소화 OK) — 닫으면 위에 뜬 창도 같이 닫혀요.</p>
      <button onClick={onUnpin} className="mt-1 h-8 rounded-lg bg-surface-2 px-3 text-xs font-semibold text-muted hover:text-fg">
        보통 창으로 되돌리기
      </button>
    </div>
  );
}

/** 아직 할 일정(예정·진행 중) */
const isOpen = (t: Task) => t.status === "planned" || t.status === "in_progress";

function MiniCalendar({ pinned = false, canPin = false, onPin, onClose }: { pinned?: boolean; canPin?: boolean; onPin: () => void; onClose: () => void }) {
  const { tasks, marks, store, settings } = usePlanner();
  const now = useNow(30_000);
  const today = dayKey(new Date(now));
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [sel, setSel] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(() => load(LIST_KEY) !== "0");
  const rootRef = useRef<HTMLDivElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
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
  // 앱의 같은 날 목록과 같은 순서(끌어서 정한 순서 → 없으면 시각 순, 시간 미정은 뒤)
  const list = useMemo(() => tasksOnDay(tasks, parseDayKey(day)).sort(dayOrder), [tasks, day]);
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

  /**
   * 아래 목록 접기·펴기 — 접으면 달력만 남기고 창을 달력 높이로 줄이고(사용자가 보내 준 모양 그대로), 펴면 접기 전 높이로.
   * 접는 건 날짜 줄(▾), 펴는 건 달력에서 날짜 누르기. 보통 창·항상 위 창 둘 다.
   */
  const setOpen = (nextOpen: boolean) => {
    if (nextOpen === listOpen) return;
    const w = rootRef.current?.ownerDocument.defaultView;
    if (w && !nextOpen) save(TALL_KEY, String(w.innerHeight));
    flushSync(() => setListOpen(nextOpen));
    save(LIST_KEY, nextOpen ? "1" : "0");
    // 접기 → 아래 효과가 창을 달력 높이로 맞춘다 / 펴기 → 접기 전 높이로
    const tall = Number(load(TALL_KEY)) || 600;
    if (!nextOpen || !w || tall <= w.innerHeight) return;
    try {
      w.resizeBy(0, tall - w.innerHeight);
    } catch {
      /* 창 크기를 못 바꾸는 곳 — 목록만 펴진다 */
    }
  };

  // 접혀 있는 동안(접었을 때·접힌 채로 열렸을 때) 창 높이를 달력에 딱 맞춘다 — 못 바꾸는 창이면 그대로
  useEffect(() => {
    if (listOpen) return;
    const w = rootRef.current?.ownerDocument.defaultView;
    const want = Math.ceil(topRef.current?.getBoundingClientRect().height ?? 0);
    if (!w || !want || want === w.innerHeight) return;
    try {
      w.resizeBy(0, want - w.innerHeight);
    } catch {
      /* 그대로 */
    }
  }, [listOpen]);

  return (
    <div ref={rootRef} className="flex h-dvh flex-col overflow-hidden bg-bg text-fg select-none">
      <div ref={topRef} className="shrink-0">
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
          {(pinned || canPin) && (
            <IconButton
              label={pinned ? "항상 위 끄기 — 다른 창 뒤로 갈 수 있게" : "항상 위에 띄우기 — 다른 창을 가려요"}
              className={cx("size-7", pinned && "bg-accent/20 text-accent-text")}
              onClick={onPin}
            >
              <Pin size={14} fill={pinned ? "currentColor" : "none"} />
            </IconButton>
          )}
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
                onClick={() => {
                  setSel(k === today ? null : k);
                  setOpen(true); // 접혀 있으면 그날 목록을 펴서 보여 준다
                }}
                title={listOpen ? undefined : "누르면 그날 일정이 펼쳐져요"}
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
      </div>

      {listOpen && (
        <div className="shrink-0 border-t border-line px-3 pt-2 pb-2">
          <button
            onClick={() => setOpen(false)}
            aria-expanded
            title="목록 접기 — 달력만 남고 창이 줄어요(날짜를 누르면 다시 펼쳐져요)"
            className="-mx-1 flex w-[calc(100%+0.5rem)] items-center gap-1 rounded-lg px-1 py-0.5 text-left text-xs font-semibold text-muted hover:bg-surface-2 hover:text-fg"
          >
            <ChevronDown size={14} className="shrink-0" />
            <span className="min-w-0 flex-1 truncate">
              {d.getMonth() + 1}월 {d.getDate()}일 ({WEEKDAYS[d.getDay()]}){day === today ? " · 오늘" : ""}
              {left ? ` · 남은 일정 ${left}개` : ""}
            </span>
          </button>
          {(cur || next) && (
            <p className="mt-1.5 truncate rounded-xl bg-[color-mix(in_oklab,var(--accent)_14%,transparent)] px-3 py-2 text-[13px] font-semibold">
              {cur
                ? `▶ 지금 ${cur.title} (~${fmtTime(cur.ends_at)})`
                : next && `다음 ${fmtTime(next.starts_at)} ${next.title} · ${fmtSpan(Date.parse(next.starts_at) - now)} 남음`}
            </p>
          )}
        </div>
      )}

      {listOpen && (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-2.5">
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
      )}
    </div>
  );
}
