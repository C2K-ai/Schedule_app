"use client";

// 기록에 사진 한 장 붙이기 — 일정 창(TaskEditor)과 한 일 창(ActivityEditor)이 같이 쓴다.
//   고르면 바로 줄여서 드라이브에 올리고(lib/taskPhoto.ts), 저장할 때 남은 것(바꾸기 전·안 쓴 것)을 치우고,
//   저장 안 하고 닫으면 이번에 올린 것만 지운다. 기록을 지우면 사진도 지운다.
import { Camera } from "lucide-react";
import { useRef, useState } from "react";
import { getSupabase } from "@/lib/supabase";
import { removeTaskPhoto, uploadTaskPhoto } from "@/lib/taskPhoto";
import { usePlanner } from "./PlannerProvider";

export function usePhotoAttach({
  initial,
  title,
  folder,
  onError,
}: {
  initial: string | null;
  title: string;
  folder: string;
  onError: (message: string | null) => void;
}) {
  const { session } = usePlanner();
  const sb = getSupabase();
  const uid = session.userId;
  const [photoId, setPhotoId] = useState<string | null>(initial);
  const [uploading, setUploading] = useState<number | null>(null);
  const uploaded = useRef<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  const pick = async (file?: File) => {
    if (!file) return;
    if (!sb || !uid) return onError("사진은 로그인하면 붙일 수 있어요 — 설정 → 동기화에서 로그인해 주세요.");
    onError(null);
    setUploading(0);
    try {
      const id = await uploadTaskPhoto(sb, file, title, (p) => setUploading(p), folder);
      uploaded.current.push(id);
      setPhotoId(id);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setUploading(null);
    }
  };

  return {
    photoId,
    setPhotoId,
    uploading,
    canAttach: Boolean(sb && uid),
    /** 사진 고르기 창 열기 */
    open: () => inputRef.current?.click(),
    /** 창 어딘가에 한 번 넣어 두는 숨은 파일 칸 */
    input: (
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => void pick(e.target.files?.[0]).finally(() => (e.target.value = ""))}
      />
    ),
    /** 저장했을 때 — kept 말고 이번에 올린 것·바꾸기 전 사진을 치운다 */
    commit: (kept: string | null) => {
      for (const id of uploaded.current) if (id !== kept) void removeTaskPhoto(sb, uid, id);
      if (initial && initial !== kept) void removeTaskPhoto(sb, uid, initial);
    },
    /** 저장 안 하고 닫을 때 — 이번에 올린 것만 지운다 */
    discard: () => {
      for (const id of uploaded.current) void removeTaskPhoto(sb, uid, id);
    },
    /** 기록을 지울 때 — 이번에 올린 것 + 원래 사진 */
    removeAll: () => {
      for (const id of new Set([...uploaded.current, ...(initial ? [initial] : [])])) void removeTaskPhoto(sb, uid, id);
    },
  };
}

/** 올리는 중 % 막대 */
export function PhotoUploading({ progress }: { progress: number }) {
  const pct = Math.round(progress * 100);
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-surface-2">
      <p className="px-4 pt-3 text-sm font-semibold">사진 올리는 중… {pct}%</p>
      <div className="m-4 mt-2 h-1.5 overflow-hidden rounded-full bg-line">
        <div className="h-full bg-accent transition-[width]" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** '사진' 버튼(별표 옆) */
export function PhotoButton({ onClick, disabled, canAttach }: { onClick: () => void; disabled?: boolean; canAttach: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={canAttach ? "사진 붙이기 — 열면 사진부터 보여요" : "로그인하면 사진을 붙일 수 있어요"}
      className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-surface-2 px-3 text-[13px] font-semibold text-muted transition hover:text-fg disabled:opacity-50"
    >
      <Camera size={15} /> 사진
    </button>
  );
}
