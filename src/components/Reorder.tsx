"use client";

// 끌어서 순서 바꾸기 — 같은 날 일정 목록(작업 탭 오늘·내일·날짜 없음, 캘린더 그날 칸). 2026-12 사용자 요청.
//   PC(마우스): 줄에 올리면 오른쪽에 손잡이(⋮⋮)가 보이고, 그걸 잡고 위아래로 끈다. 키보드는 손잡이에서 ↑/↓, 끄는 중 Esc 는 취소.
//   폰(손가락): 줄을 길게 눌렀다가(0.3초, 시간표와 같게) 끈다 — 그냥 쓸면 평소처럼 스크롤.
//   끄는 동안 다른 줄이 비켜나고, 놓으면 그 순서로 저장한다. 화면 끝에 가까이 끌면 저절로 스크롤.
import { GripVertical } from "lucide-react";
import { useCallback, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { cx } from "./ui";

/** 줄(li)에 붙이는 것 */
export interface RowBits {
  ref: (el: HTMLElement | null) => void;
  style: CSSProperties | undefined;
  onPointerDown: (e: PointerEvent<HTMLElement>) => void;
  onPointerMove: (e: PointerEvent<HTMLElement>) => void;
  onPointerUp: (e: PointerEvent<HTMLElement>) => void;
  onPointerCancel: (e: PointerEvent<HTMLElement>) => void;
  onContextMenu: (e: MouseEvent<HTMLElement>) => void;
  onClickCapture: (e: MouseEvent<HTMLElement>) => void;
}

export interface ReorderBits {
  row: RowBits;
  /** 지금 끌고 있는 줄 */
  lifted: boolean;
  /** 줄 오른쪽 끝 손잡이(마우스·키보드용) */
  handle: ReactNode;
}

interface Drag {
  id: string;
  pointerId: number;
  ids: string[];
  from: number;
  to: number;
  dy: number;
  startY: number;
  lastY: number;
  startScroll: number;
  scroller: Element;
  tops: number[];
  heights: number[];
  /** 비켜나는 줄이 움직이는 거리(끄는 줄 높이 + 줄 사이 간격) */
  shift: number;
  minDy: number;
  maxDy: number;
  raf: number;
  off: () => void;
}

/** 길게 누르는 중(손가락) — 아직 끌기 전 */
interface Press {
  id: string;
  pointerId: number;
  x: number;
  y: number;
  lastY: number;
  timer: number;
}

/** 길게 누르기 — 시간표 블록 끌기와 같은 0.3초 */
const HOLD_MS = 320;
/** 이만큼 움직이면 길게 누르기가 아니라 스크롤 */
const SLOP = 8;
/** 저절로 스크롤되는 화면 가장자리 폭(위 막대·아래 탭 막대가 덮는 만큼 넉넉히) */
const EDGE = 84;

/** 가장 가까운 세로 스크롤 상자(없으면 문서) */
function scrollParent(el: Element): Element {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === "auto" || oy === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return document.scrollingElement ?? document.documentElement;
}

const isDoc = (s: Element) => s === document.scrollingElement || s === document.documentElement;
/** 스크롤 상자가 화면에서 차지하는 위·아래 */
const edges = (s: Element) => (isDoc(s) ? { top: 0, bottom: window.innerHeight } : s.getBoundingClientRect());

/**
 * ids = 지금 화면 순서. onReorder 는 놓았을 때 새 순서로 한 번 불린다.
 * listRef 는 줄들을 감싼 ul 에 — 손가락으로 끄는 동안 화면이 같이 스크롤되지 않게 막는다.
 */
export function useReorder(ids: string[], onReorder: (ids: string[]) => void) {
  const rows = useRef(new Map<string, HTMLElement>());
  const drag = useRef<Drag | null>(null);
  const press = useRef<Press | null>(null);
  const suppressClick = useRef(0);
  const [view, setView] = useState<{ id: string; from: number; to: number; dy: number; shift: number } | null>(null);
  // 놓은 직후 한두 프레임은 줄 움직임 효과를 끈다 — 새 순서로 바뀐 줄이 옛 자리에서 미끄러져 오는 게 보이지 않게
  const [settling, setSettling] = useState(false);

  // passive:false 라야 preventDefault 로 스크롤을 막을 수 있다(React 의 onTouchMove 는 passive)
  const listRef = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const block = (e: TouchEvent) => {
      if (drag.current && e.cancelable) e.preventDefault();
    };
    el.addEventListener("touchmove", block, { passive: false });
    return () => el.removeEventListener("touchmove", block);
  }, []);

  const show = (d: Drag) => setView({ id: d.id, from: d.from, to: d.to, dy: d.dy, shift: d.shift });

  const update = (d: Drag) => {
    const raw = d.lastY - d.startY + (d.scroller.scrollTop - d.startScroll);
    d.dy = Math.min(d.maxDy, Math.max(d.minDy, raw));
    const center = d.tops[d.from] + d.heights[d.from] / 2 + d.dy;
    let to = 0;
    for (let i = 0; i < d.ids.length; i++) if (i !== d.from && center > d.tops[i] + d.heights[i] / 2) to++;
    d.to = to;
    show(d);
  };

  const autoScroll = () => {
    const d = drag.current;
    if (!d) return;
    const { top, bottom } = edges(d.scroller);
    const v = d.lastY < top + EDGE ? -Math.ceil((top + EDGE - d.lastY) / 5) : d.lastY > bottom - EDGE ? Math.ceil((d.lastY - (bottom - EDGE)) / 5) : 0;
    const before = d.scroller.scrollTop;
    if (v) d.scroller.scrollTop = before + v;
    if (v && d.scroller.scrollTop !== before) {
      update(d);
      d.raf = requestAnimationFrame(autoScroll);
    } else d.raf = 0;
  };

  const finish = (commit: boolean) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (d.raf) cancelAnimationFrame(d.raf);
    d.off();
    setView(null);
    if (!commit || d.to === d.from) return; // 제자리·취소 — 끄는 줄이 부드럽게 돌아간다
    const next = [...d.ids];
    next.splice(d.from, 1);
    next.splice(d.to, 0, d.id);
    setSettling(true);
    onReorder(next);
    requestAnimationFrame(() => requestAnimationFrame(() => setSettling(false)));
  };

  /** 끌기 시작 — 줄 위치를 재 두고 그 줄을 들어 올린다 */
  const begin = (id: string, pointerId: number, y: number): boolean => {
    const list = [...ids];
    const els = list.map((x) => rows.current.get(x));
    const from = list.indexOf(id);
    if (from < 0 || els.some((x) => !x)) return false;
    const rects = (els as HTMLElement[]).map((x) => x.getBoundingClientRect());
    const tops = rects.map((r) => r.top);
    const heights = rects.map((r) => r.height);
    const n = list.length;
    const gap = n > 1 ? Math.max(0, tops[1] - (tops[0] + heights[0])) : 0;
    const scroller = scrollParent(els[0]!);
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") finish(false);
    };
    window.addEventListener("keydown", onKey);
    const d: Drag = {
      id,
      pointerId,
      ids: list,
      from,
      to: from,
      dy: 0,
      startY: y,
      lastY: y,
      startScroll: scroller.scrollTop,
      scroller,
      tops,
      heights,
      shift: heights[from] + gap,
      minDy: tops[0] - tops[from],
      maxDy: tops[n - 1] + heights[n - 1] - (tops[from] + heights[from]),
      raf: 0,
      off: () => window.removeEventListener("keydown", onKey),
    };
    drag.current = d;
    // 끌고 나서 손을 뗄 때 생기는 '누름'이 일정 열기·완료로 이어지지 않게
    suppressClick.current = Date.now() + 1500;
    show(d);
    return true;
  };

  const clearPress = () => {
    const p = press.current;
    if (p) window.clearTimeout(p.timer);
    press.current = null;
  };

  const rowBits = (id: string): RowBits => ({
    ref: (el) => {
      if (el) rows.current.set(id, el);
      else rows.current.delete(id);
    },
    style: undefined,
    onPointerDown: (e) => {
      // 마우스는 손잡이로 끈다(손잡이가 먼저 받아 이미 끌고 있으면 여기선 할 게 없다)
      if (e.pointerType === "mouse" || e.button !== 0 || drag.current) return;
      clearPress();
      const p: Press = { id, pointerId: e.pointerId, x: e.clientX, y: e.clientY, lastY: e.clientY, timer: 0 };
      p.timer = window.setTimeout(() => {
        if (press.current !== p) return;
        press.current = null;
        if (begin(id, p.pointerId, p.lastY)) {
          try {
            navigator.vibrate?.(12);
          } catch {
            /* 진동 못 하면 그만 */
          }
        }
      }, HOLD_MS);
      press.current = p;
    },
    onPointerMove: (e) => {
      const p = press.current;
      if (p && p.pointerId === e.pointerId) {
        p.lastY = e.clientY;
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > SLOP) clearPress(); // 길게 누르기 전에 움직임 → 스크롤
        return;
      }
      const d = drag.current;
      if (!d || d.pointerId !== e.pointerId) return;
      d.lastY = e.clientY;
      update(d);
      if (!d.raf) d.raf = requestAnimationFrame(autoScroll);
    },
    onPointerUp: (e) => {
      clearPress();
      if (drag.current?.pointerId === e.pointerId) finish(true);
    },
    onPointerCancel: (e) => {
      clearPress();
      if (drag.current?.pointerId === e.pointerId) finish(false);
    },
    onContextMenu: (e) => {
      // 길게 누르는 중·끄는 중엔 폰의 길게 누르기 메뉴를 띄우지 않는다
      if (press.current || drag.current) e.preventDefault();
    },
    onClickCapture: (e) => {
      if (Date.now() < suppressClick.current) {
        suppressClick.current = 0;
        e.preventDefault();
        e.stopPropagation();
      }
    },
  });

  const onHandleDown = (id: string, e: PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === "touch" || e.button !== 0 || drag.current) return; // 손가락은 줄을 길게 눌러서
    e.preventDefault(); // 글자 선택 대신 끌기
    e.currentTarget.setPointerCapture(e.pointerId);
    begin(id, e.pointerId, e.clientY);
  };

  const onHandleKey = (id: string, e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const i = ids.indexOf(id);
    const j = e.key === "ArrowUp" ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= ids.length) return;
    const next = [...ids];
    [next[i], next[j]] = [next[j], next[i]];
    const el = e.currentTarget;
    onReorder(next);
    // 줄이 옮겨져도 같은 손잡이에 포커스를 둔다(연달아 ↑↓)
    requestAnimationFrame(() => el.focus());
  };

  const bits = (id: string): ReorderBits => {
    const i = ids.indexOf(id);
    const lifted = view?.id === id;
    let style: CSSProperties | undefined;
    if (view && lifted) {
      style = { transform: `translateY(${view.dy}px)`, transition: "none", position: "relative", zIndex: 10 };
    } else if (view) {
      const { from, to, shift } = view;
      const y = from < to && i > from && i <= to ? -shift : to < from && i >= to && i < from ? shift : 0;
      style = { transform: y ? `translateY(${y}px)` : undefined, transition: "transform 160ms ease" };
    } else if (settling) {
      style = { transition: "none" };
    }
    return {
      row: { ...rowBits(id), style },
      lifted,
      handle: (
        <button
          type="button"
          aria-label="끌어서 순서 바꾸기"
          title="끌어서 순서 바꾸기 — 키보드는 ↑ ↓"
          onPointerDown={(e) => onHandleDown(id, e)}
          onKeyDown={(e) => onHandleKey(id, e)}
          className={cx(
            "-mr-1.5 grid h-10 w-7 shrink-0 cursor-grab touch-none place-items-center rounded-lg text-faint select-none hover:text-muted active:cursor-grabbing",
            // 마우스가 있는 기기(PC)만 — 줄에 올렸을 때 보인다. 폰은 줄을 길게 눌러서 끈다
            "[@media(hover:none)]:hidden",
            lifted ? "text-accent-text" : "[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100",
          )}
        >
          <GripVertical size={17} />
        </button>
      ),
    };
  };

  return { bits, listRef, dragging: view?.id ?? null };
}
