-- ════════════════════════════════════════════════════════════════════
--  DREAM — '한 일' 기록에도 사진 한 장 (2026-11-27)
--   일정 사진(20261103000000_task_photo)과 같은 방식: 사진은 드라이브('한 일 사진' 폴더)에, 기록에는 그 파일 id(photo_id)만.
--   · 내 드라이브 파일만 붙는다 — must_task_photo_owner 를 그대로 쓴다(new.photo_id·new.user_id 만 보는 함수).
--   · 드라이브에서 지우면 일정·한 일 둘 다에서 photo_id 를 비운다(다른 기기도 받아 가게 updated_at 도 올림).
--  다시 돌려도 안전.
-- ════════════════════════════════════════════════════════════════════

alter table public.activities add column if not exists photo_id uuid;

create or replace trigger activities_photo_owner before insert or update of photo_id on public.activities
  for each row execute function public.must_task_photo_owner();

create or replace function public.must_task_photo_gone() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.tasks set photo_id = null, updated_at = now()
   where photo_id = old.id and user_id = old.user_id;
  update public.activities set photo_id = null, updated_at = now()
   where photo_id = old.id and user_id = old.user_id;
  return old;
end $$;
revoke all on function public.must_task_photo_gone() from public, anon, authenticated;
