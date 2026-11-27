"use client";

import { useCallback, useEffect, useRef } from "react";
import { pendingWritePhoto } from "@/lib/pending";
import { shrinkPhoto } from "@/lib/photo";
import { SHARED_KEY, sharedText, takeSharedFromWorker } from "@/lib/share";
import { setAppBadge, showSystemNotification, registerServiceWorker } from "@/lib/notify";
import { activeFocus, checkinQueue, completeTask, enforcementQueue, finishFocus, focusRemaining, startFocus, startTask } from "@/lib/planner";
import { ensurePush, pushStatus } from "@/lib/push";
import {
  addSnooze,
  computeTriggers,
  describeTrigger,
  dueTriggers,
  markFired,
  readFired,
  readSnoozes,
  soundForKind,
  triggerTag,
  type Trigger,
} from "@/lib/reminders";
import { alarmOutput } from "@/lib/settings";
import { findSound, playSound, preloadSounds, speak, unlockAudio, vibrate } from "@/lib/sound";
import { getSupabase } from "@/lib/supabase";
import { DAY } from "@/lib/time";
import type { AlarmKind, Task } from "@/lib/types";
import { withBase } from "@/lib/base";
import { usePlanner } from "./PlannerProvider";

const PRIORITY: Record<AlarmKind, number> = { overdue: 5, start: 4, snooze: 3, end: 2, before: 1, focus: 0 };

/** 여러 탭이 열려 있어도 한 번만 울리도록 Web Locks 로 감싼다 */
async function once(key: string, fn: () => void) {
  const run = () => {
    if (readFired()[key]) return;
    markFired(key);
    fn();
  };
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  if (locks?.request) await locks.request("must-fire", run);
  else run();
}

interface PushPayload {
  kind?: AlarmKind;
  seq?: number;
  taskId?: string;
  startsAt?: string;
  title?: string;
  body?: string;
}

/**
 * 화면 없는 컴포넌트 — 앱 안 알림 엔진.
 * 1초마다 알림 시점을 확인하고, 때가 되면 자체 소리 + 전체화면 알람 + (탭이 가려져 있으면) 시스템 알림.
 * 서버 푸시가 같은 시점에 와도 tag/키가 같아서 한 번만 울린다.
 */
export function ReminderEngine() {
  const p = usePlanner();
  const { session } = p;
  const latest = useRef(p);
  useEffect(() => {
    latest.current = p;
  });

  // 알람 소리 미리 받기 — 울릴 때 네트워크를 기다리지 않게
  const { settings, tasks } = p;
  useEffect(() => {
    const now = Date.now();
    const ids = new Set<string>(Object.values(settings.sounds));
    for (const t of tasks) if (t.sound_id && Math.abs(Date.parse(t.starts_at) - now) < 2 * DAY) ids.add(t.sound_id);
    preloadSounds([...ids].map((id) => findSound(id, settings.customSounds)));
  }, [settings.sounds, settings.customSounds, tasks]);

  // 오디오 잠금 해제 — 첫 터치/클릭 때
  useEffect(() => {
    const unlock = () => unlockAudio();
    window.addEventListener("pointerdown", unlock, { once: false, passive: true });
    window.addEventListener("keydown", unlock, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  const fire = useCallback(
    (kind: AlarmKind, seq: number, task: Task | null, key: string, text?: { title: string; body: string }) => {
      const { settings: s, ring, toast, store: st, snap } = latest.current;
      // 끝난 일정은 '미시작' 경고로 울리지 않는다 — 앱을 열면 '했나요?'로 묻는다
      if (kind === "overdue" && task && Date.now() >= Date.parse(task.ends_at)) return;
      const desc = text ?? (task ? describeTrigger({ kind, seq, task }) : { title: "DREAM", body: "" });
      const soundId = soundForKind(kind, task, s);
      const sound = findSound(soundId, s.customSounds);
      const hidden = document.visibilityState !== "visible";
      const focusOn = Boolean(activeFocus(snap.db));
      // 일정 하나 = 알림창 한 자리(곧 시작 → 정각 → 미시작이 같은 자리에서 바뀐다, 서버 푸시와 같은 tag)
      const tag = task ? triggerTag(task.id) : key;
      // 알람 방식(설정 → 알림): 소리 / 진동 / 무음(화면만)
      const out = alarmOutput(s);

      if (hidden) {
        void showSystemNotification({
          title: desc.title,
          body: desc.body,
          tag,
          kind,
          taskId: task?.id,
          startsAt: task?.starts_at,
          seq,
          vibration: out.vibration,
          silent: s.alarmMode === "silent",
        });
      }

      if (kind === "before") {
        // 집중 모드(방해금지) 중에는 사전 알림을 조용히
        if (!focusOn && out.sound) playSound(sound, { volume: s.volume * 0.8 });
        else if (!focusOn && out.vibration !== "none") vibrate("short");
        toast({ text: desc.title, ttl: 8000 });
        return;
      }
      if (kind === "end" && task) {
        if (out.sound) playSound(findSound(s.sounds.before, s.customSounds), { volume: s.volume * 0.8 });
        else if (out.vibration !== "none") vibrate("short");
        toast({
          text: desc.title,
          ttl: 15000,
          action: { label: "완료", onClick: () => completeTask(st, task.id) },
        });
        return;
      }
      vibrate(out.vibration);
      if (kind === "overdue") {
        // 경고창이 이미 떠 있으니 화면은 덮지 않고 소리만 — 사유를 쓰던 중이어도 입력이 날아가지 않는다
        latest.current.ringOverdue({
          key,
          kind,
          seq,
          taskId: task?.id ?? null,
          title: desc.title,
          body: desc.body,
          soundId,
          at: Date.now(),
        });
        if (out.voice && task) window.setTimeout(() => speak(`${task.title}, 아직 시작하지 않았습니다.`, s.volume), 1800);
        return;
      }
      ring({
        key,
        kind,
        seq,
        taskId: task?.id ?? null,
        title: desc.title,
        body: desc.body,
        soundId,
        at: Date.now(),
      });
      if (out.voice && task) {
        const line = kind === "focus" ? desc.title : `${task.title}, 시작할 시간입니다.`;
        window.setTimeout(() => speak(line, s.volume), 1800);
      }
    },
    [],
  );

  // 1초 루프
  useEffect(() => {
    let titleFlip = false;
    const baseTitle = document.title;
    const tick = () => {
      const { tasks: all, settings: s, snap, store: st } = latest.current;
      const now = Date.now();
      const near = all.filter((t) => Math.abs(Date.parse(t.starts_at) - now) < 2 * DAY);
      const triggers = computeTriggers(near, s, readSnoozes());
      const due = dueTriggers(triggers, now, readFired());
      if (due.length) {
        // 앱을 늦게 열어 알림이 여러 개 밀렸으면: 일정마다 가장 최근 것, 그중 가장 급한 것 하나만 울린다.
        // 나머지는 조용히 처리(미시작 일정은 어차피 경고창이 하나씩 보여 준다).
        const latestByTask = new Map<string, Trigger>();
        for (const tr of due) {
          const cur = latestByTask.get(tr.task.id);
          if (!cur || tr.fireAt > cur.fireAt) latestByTask.set(tr.task.id, tr);
        }
        const [primary, ...rest] = [...latestByTask.values()].sort(
          (a, b) => PRIORITY[b.kind] - PRIORITY[a.kind] || b.fireAt - a.fireAt,
        );
        for (const tr of due) if (tr !== primary) markFired(tr.key);
        void once(primary.key, () => fire(primary.kind, primary.seq, primary.task, primary.key));
        if (rest.length) latest.current.toast({ text: `밀린 알림 ${rest.length}건이 더 있어요 — 목록을 확인하세요`, ttl: 6000 });
      }

      // 뽀모도로 종료
      const f = activeFocus(snap.db);
      if (f && !f.paused_at && focusRemaining(f, now) <= 0) {
        void once(`focus:${f.id}`, () => {
          finishFocus(st, f.id);
          const task = f.task_id ? (st.db.tasks[f.task_id] ?? null) : null;
          const isFocus = f.mode === "focus";
          fire("focus", f.cycle, task, `focus:${f.id}`, {
            title: isFocus ? "🎉 집중 완료! 잠깐 쉬세요" : "⏰ 휴식 끝 — 다시 집중할 시간",
            body: task ? task.title : "",
          });
          if (isFocus && s.autoStartBreak) {
            startFocus(st, s, { mode: "break", cycle: f.cycle, taskId: f.task_id });
          }
        });
      }

      // 탭 제목 깜빡임 + 앱 아이콘 배지
      const overdue = enforcementQueue(all, now, s.graceMin).length;
      // 아이콘 배지: 미시작 + '했나요?' 물어볼 일정
      setAppBadge(overdue + checkinQueue(all, now).length);
      if (overdue > 0 && document.visibilityState !== "visible") {
        titleFlip = !titleFlip;
        document.title = titleFlip ? `⚠ 미시작 ${overdue}건 — DREAM` : "DREAM — 지금 처리하세요";
      } else if (document.title !== baseTitle) {
        document.title = baseTitle;
      }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
      document.title = baseTitle;
    };
  }, [fire]);

  // 서비스 워커 메시지(서버 푸시 도착 / 알림 버튼 클릭)
  const handleAction = useCallback(
    (action: string, taskId: string | null | undefined, handled: boolean) => {
      const { store: st, setFocusScreen, openEditor, openSheet, dismissAlarm } = latest.current;
      if (handled) {
        void st.pull();
        return;
      }
      if (action === "new") return openEditor({});
      if (action === "focus") return setFocusScreen(true);
      if (action === "voice") return openSheet("voice");
      if (action === "admin") return openSheet("admin", "users");
      if (!taskId || !st.db.tasks[taskId]) return;
      if (action === "start") {
        startTask(st, taskId);
        dismissAlarm();
      } else if (action === "snooze") {
        addSnooze(taskId, 5);
        dismissAlarm();
      }
    },
    [],
  );

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    void registerServiceWorker();
    const onMsg = (e: MessageEvent) => {
      const data = e.data as { type?: string; payload?: PushPayload; action?: string; taskId?: string; handled?: boolean };
      if (data?.type === "must:push" && data.payload) {
        const pl = data.payload;
        // 아침 브리핑·가입 신청 알림은 알람이 아니다 — 소리 없이 한 줄만
        if ((pl.kind as string) === "briefing" || (pl.kind as string) === "signup") {
          latest.current.toast({ text: `${pl.title} — ${pl.body ?? ""}`, ttl: 8000 });
          return;
        }
        const task = pl.taskId ? (latest.current.store.db.tasks[pl.taskId] ?? null) : null;
        const kind = pl.kind ?? "start";
        // 로컬 일정의 starts_at 으로 키를 만든다 — 앱 안 알림과 같은 키라서 둘 다 와도 한 번만 울린다
        const key = task ? `${task.id}:${kind}:${pl.seq ?? 0}:${task.starts_at}` : `push:${pl.title}:${pl.startsAt}`;
        void once(key, () =>
          fire(kind, pl.seq ?? 0, task, key, pl.title ? { title: pl.title, body: pl.body ?? "" } : undefined),
        );
      } else if (data?.type === "must:notification-action") {
        handleAction(data.action ?? "open", data.taskId, Boolean(data.handled));
      } else if (data?.type === "must:resubscribe") {
        const sb = getSupabase();
        const uid = latest.current.session.userId;
        if (sb && uid) void ensurePush(sb, uid);
      }
    };
    navigator.serviceWorker.addEventListener("message", onMsg);
    return () => navigator.serviceWorker.removeEventListener("message", onMsg);
  }, [fire, handleAction]);

  // 알림을 눌러 앱이 새로 열린 경우: ?action=start&task=...
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const action = q.get("action");
    if (action) {
      handleAction(action, q.get("task"), false);
      window.history.replaceState(null, "", withBase("/"));
      return;
    }
    // 카톡·갤러리에서 '공유 → DREAM'(POST) — 서비스 워커가 받아 둔 사진·글을 꺼내 'Write' 창에 채워서 연다
    if (q.get("shared") === "1") {
      window.history.replaceState(null, "", withBase("/"));
      void (async () => {
        const got = await takeSharedFromWorker(withBase("")).catch(() => ({ text: "", image: null }));
        if (got.text) {
          try {
            sessionStorage.setItem(SHARED_KEY, got.text);
          } catch {
            /* 못 넘기면 빈 창 */
          }
        }
        if (got.image) {
          try {
            pendingWritePhoto.set(await shrinkPhoto(got.image));
          } catch (e) {
            latest.current.toast({ text: (e as Error).message, tone: "danger" });
          }
        }
        latest.current.openSheet("write");
      })();
      return;
    }
    // 예전 방식(GET ?text=)으로 공유받은 글 → 'Write' 창에 채워서 연다
    const shared = sharedText(q);
    if (shared) {
      try {
        sessionStorage.setItem(SHARED_KEY, shared);
      } catch {
        /* 못 넘기면 빈 창 */
      }
      latest.current.openSheet("write");
      window.history.replaceState(null, "", withBase("/"));
    }
  }, [handleAction]);

  // 시작·완료·건너뜀·삭제한 일정의 알림은 알림창에서 치운다(지난 '시작 안 함'이 남아 겹쳐 보이지 않게).
  //   진행 중인 일정의 '끝날 시간' 알림은 남긴다. 이 기기가 아직 모르는 일정(다른 기기에서 막 만든 것)의 알림은 건드리지 않는다
  const taskRows = p.snap.db.tasks;
  useEffect(() => {
    void registerServiceWorker().then(async (reg) => {
      if (!reg) return;
      const list = await reg.getNotifications().catch(() => [] as Notification[]);
      let closed = 0;
      for (const n of list) {
        const d = n.data as { taskId?: string; kind?: string } | null;
        const t = d?.taskId ? taskRows[d.taskId] : undefined;
        if (!t) continue;
        const stale = Boolean(t.deleted_at) || (t.status !== "planned" && !(t.status === "in_progress" && d?.kind === "end"));
        if (stale) {
          n.close();
          closed++;
        }
      }
      // 일정 알림을 치웠으면 비켜 있던 잠금화면 카드가 돌아오게
      if (closed) reg.active?.postMessage({ type: "must:lock-refresh" });
    });
  }, [taskRows]);

  // 로그인 상태면 앱을 열 때마다 이 기기 푸시를 살피고 고친다(서버가 지운 죽은 구독이면 새로 받아 다시 등록).
  // 앱을 오래 켜 둔 채 다시 볼 때도 3시간에 한 번
  useEffect(() => {
    const sb = getSupabase();
    const uid = session.userId;
    if (!sb || !uid) return;
    void ensurePush(sb, uid);
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - pushStatus().at > 3 * 3600_000) void ensurePush(sb, uid);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [session.userId]);

  return null;
}
