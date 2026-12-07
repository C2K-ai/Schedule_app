// 스키마 테스트 — init.sql 을 실제 Postgres(PGlite, WASM)에서 돌려 트리거·RLS·함수 동작을 확인한다.
//   npm run test:db
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const sqlPath = process.argv[2] ?? new URL("../migrations/20261005000000_init.sql", import.meta.url);
const db = new PGlite();
let failures = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};
const q = async (sql, params) => (await db.query(sql, params)).rows;

// ── Supabase 환경 흉내 ──
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (
    id uuid primary key, email text, created_at timestamptz not null default clock_timestamp(),
    last_sign_in_at timestamptz, banned_until timestamptz, email_confirmed_at timestamptz,
    raw_app_meta_data jsonb not null default '{}'::jsonb, raw_user_meta_data jsonb not null default '{}'::jsonb
  );
  create table auth.sessions (
    id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users (id) on delete cascade,
    created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
    refreshed_at timestamp, not_after timestamptz
  );
  create table auth.refresh_tokens (id bigserial primary key, user_id varchar, session_id uuid, revoked boolean, token varchar);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to authenticated, anon;
  grant execute on function auth.uid() to authenticated, anon;
  grant usage on schema public to authenticated, anon, service_role;
  create publication supabase_realtime;
  create schema storage;
  create table storage.buckets (id text primary key, name text not null, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets (id), name text, owner uuid, metadata jsonb);
  create function storage.foldername(name text) returns text[] language sql immutable as
    $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
  alter table storage.objects enable row level security;
  grant usage on schema storage to authenticated, anon, service_role;
  grant all on storage.objects, storage.buckets to authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`);

await db.exec(readFileSync(sqlPath, "utf8"));
ok(true, "init.sql 실행됨");

// Vault 흉내 + 함수 설정 마이그레이션
await db.exec(`
  create schema vault;
  create table vault.decrypted_secrets (name text primary key, decrypted_secret text,
    id uuid not null default gen_random_uuid(), updated_at timestamptz not null default now());
  -- Supabase Vault 의 넣기·바꾸기 흉내(관리자 화면 AI 키 바꾸기 시험용)
  create function vault.create_secret(new_secret text, new_name text default null, new_description text default '', new_key_id uuid default null)
    returns uuid language sql as $$ insert into vault.decrypted_secrets (name, decrypted_secret) values (new_name, new_secret) returning id $$;
  create function vault.update_secret(secret_id uuid, new_secret text default null, new_name text default null, new_description text default null, new_key_id uuid default null)
    returns void language sql as $$ update vault.decrypted_secrets set decrypted_secret = coalesce(new_secret, decrypted_secret), updated_at = now() where id = secret_id $$;
  insert into vault.decrypted_secrets values ('must_vapid_public', 'PUB'), ('must_cron_secret', 'CRON'), ('other_app_secret', 'NOPE');
`);
await db.exec(readFileSync(new URL("../migrations/20261006000000_config.sql", import.meta.url), "utf8"));
await db.exec(readFileSync(new URL("../migrations/20261007000000_categories_notes.sql", import.meta.url), "utf8"));
ok(true, "카테고리·노트 마이그레이션 실행됨");
await db.exec(readFileSync(new URL("../migrations/20261008000000_ai_key.sql", import.meta.url), "utf8"));
await db.exec(readFileSync(new URL("../migrations/20261008000100_study.sql", import.meta.url), "utf8"));
// 다시 돌려도 안전해야 한다(이미 적용된 서버에 또 실행해도)
await db.exec(readFileSync(new URL("../migrations/20261008000100_study.sql", import.meta.url), "utf8"));
await db.exec(readFileSync(new URL("../migrations/20261008000200_career.sql", import.meta.url), "utf8"));
await db.exec(readFileSync(new URL("../migrations/20261008000200_career.sql", import.meta.url), "utf8"));
await db.exec(readFileSync(new URL("../migrations/20261008000300_briefing.sql", import.meta.url), "utf8"));
await db.exec(readFileSync(new URL("../migrations/20261008000300_briefing.sql", import.meta.url), "utf8"));
for (const f of ["20261008000400_admin.sql", "20261008000500_admin_guards.sql", "20261009000000_approval.sql", "20261009000100_drive.sql", "20261009000200_drive_lock.sql", "20261009000300_member_name.sql", "20261010000000_activities.sql", "20261011000000_diary.sql", "20261012000000_drive_folder.sql", "20261012000100_drive_rewrite.sql", "20261013000000_habit_range.sql", "20261014000000_calendar_feeds.sql", "20261015000000_marks.sql", "20261016000000_timetable.sql", "20261017000000_timetable_no_tasks.sql", "20261018000000_security_hardening.sql", "20261031000000_ai_key_swap.sql", "20261103000000_task_photo.sql", "20261127000000_activity_photo.sql", "20261206000000_task_position.sql"]) {
  await db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
  await db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
}
ok(true, "AI 키·공부 타이머·커리어·브리핑·관리자·일기 마이그레이션 실행됨(두 번)");
await db.exec(`set role service_role;`);
const cfg = (await q(`select public.must_function_config() c`))[0].c;
await db.exec(`reset role;`);
ok(cfg.must_vapid_public === "PUB" && cfg.must_cron_secret === "CRON" && !("other_app_secret" in cfg), "Vault 설정: 우리 값만 읽음");

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-000000000002";
// 실제 가입처럼 한 명씩(관리자 자동 지정은 '다른 사용자가 없을 때'만)
await db.exec(`insert into auth.users (id, email) values ('${A}', 'a@x'); insert into auth.users (id, email) values ('${B}', 'b@x');`);
const profs = await q(`select id, timezone, grace_min from public.profiles order by id`);
ok(profs.length === 2 && profs[0].timezone === "Asia/Seoul", "가입 시 프로필 자동 생성");

// 일정: 30분 뒤 시작, 60분 길이, 강제
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const T1 = "11111111-0000-4000-8000-000000000001";
await q(
  `insert into public.tasks (id, user_id, title, starts_at, ends_at, reminder_offsets, strict, created_at, updated_at)
   values ($1, $2, '독일어', $3, $4, '{10,0}', true, $5, $5)`,
  [T1, A, iso(now + 30 * 60e3), iso(now + 90 * 60e3), iso(now)],
);
let jobs = await q(`select kind, seq, fire_at from public.notification_jobs where task_id = $1 order by fire_at`, [T1]);
ok(jobs.length === 5, `알림 큐 5개 생성 (before, start, overdue×3) → ${jobs.map((j) => j.kind + j.seq).join(",")}`);
const syncedBefore = (await q(`select synced_at from public.tasks where id=$1`, [T1]))[0].synced_at;

// LWW: 오래된 updated_at 으로 덮어쓰기 → 무시
await q(`update public.tasks set title = '옛날 값', updated_at = $2 where id = $1`, [T1, iso(now - 60e3)]);
ok((await q(`select title from public.tasks where id=$1`, [T1]))[0].title === "독일어", "LWW: 오래된 쓰기는 버려짐");

// 최신 쓰기 → 반영 + 알림 재계산
await q(`update public.tasks set title='독일어 단어', starts_at=$2, ends_at=$3, updated_at=$4 where id=$1`, [
  T1, iso(now + 60 * 60e3), iso(now + 120 * 60e3), iso(now + 1000),
]);
const t1 = (await q(`select title, synced_at from public.tasks where id=$1`, [T1]))[0];
ok(t1.title === "독일어 단어", "LWW: 최신 쓰기는 반영");
ok(new Date(t1.synced_at) >= new Date(syncedBefore), "synced_at 갱신");
jobs = await q(`select kind, seq, fire_at from public.notification_jobs where task_id=$1 and sent_at is null order by fire_at`, [T1]);
const startJob = jobs.find((j) => j.kind === "start");
ok(startJob && Math.abs(new Date(startJob.fire_at).getTime() - (now + 60 * 60e3)) < 2000, "시간을 옮기면 알림 시점도 따라 이동");

// 유예 시간 변경 → 미시작 경고 재계산
await q(`update public.profiles set grace_min = 10, updated_at = now() + interval '1 second' where id = $1`, [A]);
const od1 = (await q(`select fire_at from public.notification_jobs where task_id=$1 and kind='overdue' and seq=1 and sent_at is null`, [T1]))[0];
ok(od1 && Math.abs(new Date(od1.fire_at).getTime() - (now + 70 * 60e3)) < 2000, "유예 시간 변경 → 첫 경고가 시작+10분으로");

// 시작하면 남은 알림 삭제
await q(`update public.tasks set status='in_progress', started_at=now(), updated_at=$2 where id=$1`, [T1, iso(now + 2000)]);
ok((await q(`select count(*)::int n from public.notification_jobs where task_id=$1 and sent_at is null`, [T1]))[0].n === 0, "시작하면 보낼 알림이 비워짐");

// 방금 만든 일정의 '이미 지난' 사전 알림은 만들지 않음
const T2 = "22222222-0000-4000-8000-000000000002";
await q(
  `insert into public.tasks (id, user_id, title, starts_at, ends_at, reminder_offsets, created_at, updated_at)
   values ($1, $2, '곧 시작', $3, $4, '{10,0}', $5, $5)`,
  [T2, A, iso(now + 3 * 60e3), iso(now + 33 * 60e3), iso(now)],
);
jobs = await q(`select kind from public.notification_jobs where task_id=$1`, [T2]);
ok(!jobs.some((j) => j.kind === "before") && jobs.some((j) => j.kind === "start"), "생성 전 시점의 '10분 전' 알림은 건너뜀");

// 보낼 때가 된 알림 가져가기
await q(`update public.notification_jobs set fire_at = now() - interval '1 minute' where task_id=$1 and kind='start'`, [T2]);
const claimed = await q(`select * from public.claim_due_notification_jobs(50)`);
ok(claimed.length === 1 && claimed[0].kind === "start", "claim: 때가 된 알림만 가져감");
const again = await q(`select * from public.claim_due_notification_jobs(50)`);
ok(again.length === 0, "claim: 방금 가져간 알림은 2분간 다시 안 가져감");

// 습관 → 회차 생성 + 결정적 id
const H = "c0ffee00-1234-4abc-8def-0123456789ab";
await q(
  `insert into public.habits (id, user_id, title, days, start_time, duration_min, created_at, updated_at)
   values ($1, $2, '아침 운동', '{0,1,2,3,4,5,6}', '07:00', 30, now() - interval '1 day', now())`,
  [H, A],
);
const made = (await q(`select public.materialize_habits() n`))[0].n;
ok(made === 2, `습관 회차 생성 (오늘·내일) → ${made}`);
const inst = await q(`select id, occurrence_date, starts_at, updated_at from public.tasks where habit_id=$1 order by occurrence_date`, [H]);
const habitInstanceId = (habitId, day) => {
  const hex = habitId.replace(/-/g, "").slice(0, 24) + day.replace(/-/g, "");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
};
const dayStr = (d) => {
  const x = new Date(d);
  return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, "0")}-${String(x.getUTCDate()).padStart(2, "0")}`;
};
ok(inst.every((r) => r.id === habitInstanceId(H, dayStr(r.occurrence_date))), "서버 회차 id == 앱 habitInstanceId() (같은 행으로 합쳐짐)");
const kst = new Date(inst[0].starts_at).toLocaleTimeString("en-GB", { timeZone: "Asia/Seoul", hour12: false });
ok(kst.startsWith("07:00"), `회차 시작이 현지(Asia/Seoul) 07:00 → ${kst}`);
ok(new Date(inst[0].updated_at).getTime() === 0, "자동 회차 updated_at = epoch (사람이 고친 값이 이김)");
ok((await q(`select public.materialize_habits() n`))[0].n === 0, "두 번 돌려도 중복 없음");

// ── 일정 종류 ──
const TD = "dddddddd-0000-4000-8000-000000000001";
await q(
  `insert into public.tasks (id, user_id, title, starts_at, ends_at, schedule, reminder_offsets, created_at, updated_at)
   values ($1, $2, '날짜만 할 일', $3, $4, 'day', '{10,0}', $5, $5)`,
  [TD, A, iso(now + 2 * 3600e3), iso(now + 26 * 3600e3), iso(now)],
);
ok((await q(`select count(*)::int n from public.notification_jobs where task_id=$1`, [TD]))[0].n === 0, "날짜만 할 일은 알림 큐가 안 생김");
const TT = "dddddddd-0000-4000-8000-000000000002";
await q(
  `insert into public.tasks (id, user_id, title, starts_at, ends_at, created_at, updated_at)
   values ($1, $2, '시각 지정', $3, $4, $5, $5)`,
  [TT, A, iso(now + 40 * 60e3), iso(now + 70 * 60e3), iso(now)],
);
const before = (await q(`select count(*)::int n from public.notification_jobs where task_id=$1 and sent_at is null`, [TT]))[0].n;
await q(`update public.tasks set schedule='day', updated_at=$2 where id=$1`, [TT, iso(now + 5000)]);
const after = (await q(`select count(*)::int n from public.notification_jobs where task_id=$1 and sent_at is null`, [TT]))[0].n;
ok(before > 0 && after === 0, `시각→날짜만으로 바꾸면 알림 큐 비움 (${before}→${after})`);
ok((await q(`select schedule, starred from public.tasks where id=$1`, [TD]))[0].starred === false, "starred 기본값 false");

// ── 카테고리·노트 ──
const CA = "cccccccc-0000-4000-8000-000000000001";
await q(`insert into public.categories (id, user_id, name, color, sort) values ($1, $2, '작업', 'blue', 1)`, [CA, A]);
await q(`update public.tasks set category_id=$2, updated_at=$3 where id=$1`, [TD, CA, iso(now + 6000)]);
await q(`insert into public.day_notes (user_id, day, body, mood) values ($1, '2026-10-07', '오늘은 단어 50개', 4)`, [A]);
let dup = false;
try {
  await q(`insert into public.day_notes (user_id, day, body) values ($1, '2026-10-07', '두 번째')`, [A]);
} catch {
  dup = true;
}
ok(dup, "하루 노트는 사용자·날짜당 하나");

// ── 공부 타이머 ──
const SU = "dddddddd-0000-4000-8000-000000000001";
await q(`insert into public.subjects (id, user_id, name, color) values ($1, $2, '독일어', 'amber')`, [SU, A]);
await q(`insert into public.study_sessions (user_id, subject_id, started_at, ended_at) values ($1, $2, now() - interval '50 minutes', now())`, [A, SU]);
await q(`insert into public.study_sessions (user_id, subject_id, started_at) values ($1, $2, now())`, [A, SU]);
let badRange = false;
try {
  await q(`insert into public.study_sessions (user_id, started_at, ended_at) values ($1, now(), now() - interval '1 minute')`, [A]);
} catch {
  badRange = true;
}
ok(badRange, "공부 기록: 끝이 시작보다 앞설 수 없음");
await q(`update public.subjects set deleted_at = now(), updated_at = now() + interval '1 second' where id = $1`, [SU]);
ok((await q(`select count(*)::int n from public.study_sessions where subject_id = $1`, [SU]))[0].n === 2, "과목을 지워도(soft) 기록은 남음");

// ── 아침 브리핑 ──
{
  // 지금 서울 시각 기준으로 '방금 지난' 시각과 '아직 안 온' 시각을 만든다
  const seoul = (await q(`select to_char(now() at time zone 'Asia/Seoul', 'HH24:MI') t, (now() at time zone 'Asia/Seoul')::time lt`))[0];
  const [hh, mm] = seoul.t.split(":").map(Number);
  const mins = hh * 60 + mm;
  const fmt = (m) => `${String(Math.floor(((m + 1440) % 1440) / 60)).padStart(2, "0")}:${String(((m % 60) + 60) % 60).padStart(2, "0")}`;
  const past = fmt(mins - 5);
  const future = fmt(mins + 30);
  await q(`insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, briefing_time) values
    ($1, 'https://fcm.googleapis.com/wp/a', 'k', 'a', $2), ($1, 'https://fcm.googleapis.com/wp/b', 'k', 'a', $3), ($1, 'https://fcm.googleapis.com/wp/c', 'k', 'a', null)`, [A, past, future]);
  let badTime = false;
  try {
    await q(`insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, briefing_time) values ($1, 'https://fcm.googleapis.com/wp/x', 'k', 'a', '25:00')`, [A]);
  } catch {
    badTime = true;
  }
  ok(badTime, "브리핑 시각 형식 검사");
  await db.exec(`set role service_role;`);
  const first = await q(`select endpoint, local_day, day_end - day_start as span from public.claim_due_briefings()`);
  const second = await q(`select endpoint from public.claim_due_briefings()`);
  await db.exec(`reset role;`);
  // 자정 근처(00:00~00:05, 21:00 이후)에는 'past' 가 조건 밖이라 0개가 정상
  const inWindow = mins >= 5 && mins - 5 < 21 * 60;
  ok(
    inWindow ? first.length === 1 && first[0].endpoint === "https://fcm.googleapis.com/wp/a" : first.length === 0,
    `브리핑: 시각이 지난 기기만 꺼냄 (${first.map((r) => r.endpoint).join(",") || "없음"})`,
  );
  ok(second.length === 0, "브리핑: 같은 날 두 번 꺼내지 않음");
  let claimDenied = false;
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${A}', false);`);
  try {
    await q(`select * from public.claim_due_briefings()`);
  } catch {
    claimDenied = true;
  }
  await db.exec(`reset role;`);
  ok(claimDenied, "브리핑: 일반 사용자는 꺼낼 수 없음");
}

// ── 커리어 ──
await q(
  `insert into public.career_entries (user_id, title, kind, start_day, end_day, raw, skills, task_ids)
   values ($1, '플래너 앱 개발', 'project', '2026-10-01', '2026-10-31', '혼자 만듦', '{Next.js,Supabase}', $2)`,
  [A, `{${T1}}`],
);
let badKind = false;
try {
  await q(`insert into public.career_entries (user_id, title, kind, start_day) values ($1, 'x', 'hobby', '2026-10-01')`, [A]);
} catch {
  badKind = true;
}
ok(badKind, "커리어: 정해진 종류만");
let badPeriod = false;
try {
  await q(`insert into public.career_entries (user_id, title, start_day, end_day) values ($1, 'x', '2026-10-02', '2026-10-01')`, [A]);
} catch {
  badPeriod = true;
}
ok(badPeriod, "커리어: 끝 날짜가 시작보다 앞설 수 없음");

// ── RLS ──
await db.exec(`insert into public.task_logs (id, user_id, kind, reason, title) values
  ('99999999-0000-4000-8000-000000000001', '${A}', 'postponed', '회의가 길어짐', '독일어');`);
await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${B}', false);`);
ok((await q(`select count(*)::int n from public.tasks`))[0].n === 0, "RLS: B 는 A 의 일정을 못 봄");
ok((await q(`select count(*)::int n from public.categories`))[0].n === 0, "RLS: B 는 A 의 카테고리를 못 봄");
ok((await q(`select count(*)::int n from public.day_notes`))[0].n === 0, "RLS: B 는 A 의 하루 노트를 못 봄");
ok((await q(`select count(*)::int n from public.study_sessions`))[0].n === 0, "RLS: B 는 A 의 공부 기록을 못 봄");
ok((await q(`select count(*)::int n from public.subjects`))[0].n === 0, "RLS: B 는 A 의 과목을 못 봄");
ok((await q(`select count(*)::int n from public.career_entries`))[0].n === 0, "RLS: B 는 A 의 커리어 기록을 못 봄");
await db.exec(`select set_config('request.jwt.claim.sub', '${A}', false);`);
ok((await q(`select count(*)::int n from public.tasks`))[0].n === 6, "RLS: A 는 자기 일정 6개를 봄");
// 트리거 함수 EXECUTE 를 회수해도 로그인 사용자의 쓰기에서 트리거는 그대로 돈다
const T9 = "99999999-0000-4000-8000-0000000000aa";
await q(`insert into public.tasks (id, user_id, title, starts_at, ends_at) values ($1, $2, '트리거 확인', now() + interval '1 hour', now() + interval '2 hours')`, [T9, A]);
const jobsT9 = (await q(`select count(*)::int n from public.notification_jobs where task_id = $1`, [T9]))[0].n;
ok(jobsT9 >= 2, `권한 회수 뒤에도 트리거 동작 (알림 ${jobsT9}개 생성)`);
let rpcDenied = false;
try { await q(`select public.sync_task_jobs()`); } catch { rpcDenied = true; }
ok(rpcDenied, "트리거 함수는 직접 호출 불가");
let threw = false;
try {
  await q(`insert into public.tasks (id, user_id, title, starts_at, ends_at) values (gen_random_uuid(), '${B}', '남의 것', now(), now() + interval '1 hour')`);
} catch {
  threw = true;
}
ok(threw, "RLS: 남의 user_id 로는 못 씀");
const denied = async (sql) => {
  try {
    return (await db.query(sql)).affectedRows === 0;
  } catch {
    return true;
  }
};
ok(await denied(`update public.task_logs set reason = '조작' where kind = 'postponed'`), "사유 기록은 수정 불가");
ok(await denied(`delete from public.task_logs`), "사유 기록은 삭제 불가");
ok(await denied(`insert into public.notification_jobs (user_id, task_id, kind, seq, fire_at) values ('${A}', '${T1}', 'start', 0, now())`), "알림 큐는 앱이 직접 못 씀");
// 앱이 쓰는 upsert(중복 무시) 경로
await q(`insert into public.task_logs (id, user_id, kind, reason) values ('99999999-0000-4000-8000-000000000001', '${A}', 'postponed', 'x') on conflict (id) do nothing`);
ok((await q(`select reason from public.task_logs`))[0].reason === "회의가 길어짐", "사유 기록 재전송(중복)은 무시");
threw = false;
try {
  await q(`select * from public.claim_due_notification_jobs(1)`);
} catch {
  threw = true;
}
ok(threw, "일반 사용자는 claim 함수 호출 불가");
threw = false;
try {
  await q(`select public.must_function_config()`);
} catch {
  threw = true;
}
ok(threw, "일반 사용자는 Vault 설정 못 읽음");
await db.exec(`reset role;`);

// ── 관리자 ──
{
  const admins = await q(`select user_id from public.must_admins`);
  ok(admins.length === 1 && admins[0].user_id === A, "첫 가입자(A)만 자동으로 관리자");
  await db.exec(readFileSync(new URL("../migrations/20261008000400_admin.sql", import.meta.url), "utf8"));
  ok((await q(`select count(*)::int n from public.must_admins`))[0].n === 1, "마이그레이션을 다시 돌려도 관리자 그대로");

  const as = async (uid, sql) => {
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`);
    try {
      return await q(sql);
    } finally {
      await db.exec(`reset role;`);
    }
  };
  const fails = async (uid, sql) => {
    try {
      const r = await as(uid, sql);
      return r.length === 0;
    } catch {
      return true;
    }
  };
  ok((await as(A, `select public.must_is_admin() v`))[0].v === true, "must_is_admin: 관리자는 true");
  ok((await as(B, `select public.must_is_admin() v`))[0].v === false, "must_is_admin: 일반 사용자는 false");
  ok(await fails(B, `select * from public.must_admins`), "일반 사용자는 관리자 목록 못 읽음");
  ok(await fails(A, `select * from public.must_admins`), "관리자도 앱에서 직접은 못 읽음(Edge Function 경유)");
  ok(await fails(B, `select * from public.must_app_settings`), "앱 설정 표는 직접 못 읽음");
  ok(await fails(B, `insert into public.must_admins (user_id) values ('${B}') returning user_id`), "스스로 관리자 등록 불가");
  ok(await fails(A, `select * from public.must_admin_users()`), "관리자 통계 함수는 앱에서 직접 못 부름");
  ok(await fails(A, `select public.must_admin_overview()`), "관리자 개요 함수도 직접 못 부름");
  ok(await fails(B, `select public.must_admin_signout('${A}')`), "남을 로그아웃시키는 함수 직접 호출 불가");
  ok(await fails(B, `select public.must_ai_claim('${B}', 'parse-schedule', 'm')`), "AI 한도 예약 함수 직접 호출 불가");
  ok(await fails(B, `insert into public.ai_usage (user_id, fn, model) values ('${B}', 'x', 'm') returning id`), "AI 사용 기록은 앱이 못 씀");

  // 가입 승인 — 첫 사용자는 바로, 그 뒤 가입자는 관리자가 승인해야
  ok((await as(A, `select public.must_my_access() v`))[0].v.approved === true, "승인: 첫 사용자(주인)는 바로 승인");
  const accB = (await as(B, `select public.must_my_access() v`))[0].v;
  ok(accB.approved === false && accB.admin === false && Boolean(accB.requested_at), "승인: 나중 가입자는 승인 대기");
  ok(await fails(B, `select * from public.must_members`), "승인 표는 앱에서 직접 못 읽음");
  ok(await fails(B, `update public.must_members set approved = true where user_id = '${B}' returning user_id`), "스스로 승인 불가");
  await db.exec(`set role anon;`);
  let anonThrew = false;
  try {
    await q(`select public.must_my_access()`);
  } catch {
    anonThrew = true;
  }
  await db.exec(`reset role;`);
  ok(anonThrew, "승인 상태 함수는 로그인한 사람만");
  await db.exec(`set role service_role;`);
  const pc = (await q(`select public.must_ai_claim('${B}', 'parse-schedule', 'm') v`))[0].v;
  const pend = (await q(`select count(*)::int n from public.must_members where not approved`))[0].n;
  await q(`update public.must_members set approved = true, approved_at = now(), approved_by = '${A}' where user_id = '${B}'`);
  await db.exec(`reset role;`);
  ok(pc.ok === false && pc.pending === true && pc.limit === 0, "승인 대기: AI 못 씀(기록도 안 남음)");
  ok(pend === 1, "관리자(서버)는 승인 대기 수를 셀 수 있음");
  ok((await as(B, `select public.must_my_access() v`))[0].v.approved === true, "승인 뒤 앱 사용 가능");

  // AI 사용 기록·한도
  await db.exec(`insert into public.ai_usage (user_id, fn, model, input_tokens, output_tokens, created_at) values
    ('${B}', 'parse-schedule', 'claude-haiku-4-5', 1000, 200, now()),
    ('${B}', 'parse-schedule', 'claude-haiku-4-5', 1200, 300, now()),
    ('${B}', 'career-polish', 'claude-haiku-4-5', 3000, 600, now()),
    ('${B}', 'parse-schedule', 'claude-haiku-4-5', 900, 100, now() - interval '2 days'),
    ('${A}', 'parse-schedule', 'claude-haiku-4-5', 800, 150, now())`);
  ok((await as(B, `select count(*)::int n from public.ai_usage`))[0].n === 4, "AI 사용 기록: 내 것만 보임");

  // 통계
  await db.exec(`reset role;`);
  await db.exec(`insert into auth.sessions (user_id, updated_at) values ('${B}', now()), ('${B}', now() - interval '1 hour');
                 insert into auth.refresh_tokens (user_id, revoked, token) values ('${B}', false, 't1'), ('${A}', false, 't2');
                 update auth.users set last_sign_in_at = now() - interval '30 days' where id = '${B}';`);
  await db.exec(`set role service_role;`);
  const users = await q(`select * from public.must_admin_users()`);
  const ub = users.find((u) => u.id === B);
  const ua = users.find((u) => u.id === A);
  ok(users.length === 2 && ua.is_admin && !ub.is_admin, "사용자 목록: 2명, 관리자 표시");
  ok(ub.ai_today === 3 && ub.ai_month_calls >= 3 && Number(ub.ai_month_input) >= 5200, `사용자 목록: AI 사용량 → 오늘 ${ub.ai_today}, 이번 달 ${ub.ai_month_calls}`);
  ok(ub.sessions === 2 && ub.last_active_at && Date.now() - new Date(ub.last_active_at).getTime() < 3600e3, "사용자 목록: 세션 수·최근 활동(세션 기준)");
  ok(typeof ua.tasks === "number" && ua.tasks >= 1 && ub.provider === "email", "사용자 목록: 일정 수·로그인 방식");
  const ov = (await q(`select public.must_admin_overview() v`))[0].v;
  ok(ov.users === 2 && ov.ai_today === 4 && ov.settings.signups_open === false && ov.settings.ai_daily_limit === 30, `개요: ${JSON.stringify({ users: ov.users, ai: ov.ai_today, settings: ov.settings })}`);
  ok(Array.isArray(ov.ai_month) && ov.ai_month[0]?.model === "claude-haiku-4-5" && Array.isArray(ov.cron), "개요: 모델별 이번 달 사용량, 크론(없으면 빈 목록)");
  const n = (await q(`select public.must_admin_signout('${B}') n`))[0].n;
  await db.exec(`reset role;`);
  ok(
    n === 2 && (await q(`select count(*)::int n from auth.sessions where user_id = '${B}' and (not_after is null or not_after > now())`))[0].n === 0,
    "모든 기기 로그아웃: 세션 만료",
  );
  const rt = await q(`select user_id, revoked from auth.refresh_tokens order by id`);
  ok(rt[0].revoked === true && rt[1].revoked === false, "모든 기기 로그아웃: 그 사람 갱신 토큰만 무효");
  await db.exec(`set role service_role;`);
  ok((await q(`select sessions from public.must_admin_users() where id = '${B}'`))[0].sessions === 0, "로그아웃 뒤 로그인 기기 0");
  await db.exec(`reset role;`);

  // AI 한도 예약(원자적) — 한국 자정 기준, 프로필 시간대와 무관
  await db.exec(`update public.must_app_settings set ai_daily_limit = 5`);
  await db.exec(`set role service_role;`);
  const claim = async (u) => (await q(`select public.must_ai_claim('${u}', 'parse-schedule', 'claude-haiku-4-5') v`))[0].v;
  const c1 = await claim(B);
  const c2 = await claim(B);
  const c3 = await claim(B);
  ok(c1.ok && c1.used === 4 && c2.used === 5 && c3.ok === false && c3.limit === 5, `AI 예약: 오늘 3회 + 2회 → 6번째는 막힘 (${c1.used},${c2.used},${c3.ok})`);
  await db.exec(`reset role;`);
  // 시간대를 바꿔 '오늘'을 당기는 꼼수가 안 통함 + 이상한 시간대는 서울로
  await as(B, `update public.profiles set timezone = '<X>-9:14:07', updated_at = now() + interval '1 minute' where id = '${B}' returning id`);
  await db.exec(`set role service_role;`);
  ok((await claim(B)).ok === false, "AI 예약: 프로필 시간대를 바꿔도 한도 그대로");
  await db.exec(`reset role;`);
  await as(B, `update public.profiles set timezone = 'Not/AZone', updated_at = now() + interval '2 minutes' where id = '${B}' returning id`);
  ok((await q(`select timezone from public.profiles where id = '${B}'`))[0].timezone === "Asia/Seoul", "잘못된 시간대는 서울로 되돌림(크론 보호)");
  await db.exec(`set role service_role;`);
  const ca = await claim(A);
  ok(ca.ok && ca.admin === true, "AI 예약: 관리자는 한도 없음");
  const placeholder = (await q(`select model, input_tokens from public.ai_usage where id = ${ca.id}`))[0];
  ok(placeholder.model === "claude-haiku-4-5" && placeholder.input_tokens === 0, "AI 예약: 자리 표시 행이 생김(나중에 토큰 채움)");
  await db.exec(`reset role;`);
  // 관리자 해제: 마지막 관리자는 못 뺀다(트리거)
  threw = false;
  try {
    await q(`delete from public.must_admins where user_id = '${A}'`);
  } catch (e) {
    threw = String(e.message).includes("last_admin");
  }
  ok(threw, "마지막 관리자는 뺄 수 없음");
  await q(`insert into public.must_admins (user_id) values ('${B}')`);
  await q(`delete from public.must_admins where user_id = '${B}'`);
  ok((await q(`select count(*)::int n from public.must_admins`))[0].n === 1, "다른 관리자는 뺄 수 있고 한 명 남음");
  await db.exec(`update public.must_app_settings set ai_daily_limit = 30`);

  // 1인 전용 잠금 ↔ 가입 받기
  await db.exec(readFileSync(new URL("../migrations/20261006000100_single_owner.sql", import.meta.url), "utf8"));
  await db.exec(readFileSync(new URL("../migrations/20261008000400_admin.sql", import.meta.url), "utf8"));
  const C = "cccccccc-0000-4000-8000-000000000003";
  threw = false;
  try {
    await q(`insert into auth.users (id, email) values ('${C}', 'c@x')`);
  } catch {
    threw = true;
  }
  ok(threw, "가입 받기 꺼짐: 새 가입 막힘");
  await db.exec(`set role anon;`);
  ok((await q(`select public.must_signups_open() v`))[0].v === false, "로그인 화면: 가입 닫힘을 알 수 있음(익명)");
  await db.exec(`reset role;`);
  await db.exec(`update public.must_app_settings set signups_open = true`);
  await q(`insert into auth.users (id, email) values ('${C}', 'c@x')`);
  ok((await q(`select count(*)::int n from public.must_admins where user_id = '${C}'`))[0].n === 0, "가입 받기 켜짐: 가입됨, 관리자는 아님");
  ok((await q(`select approved from public.must_members where user_id = '${C}'`))[0].approved === false, "가입 받기 켜짐: 새 가입자는 승인 대기");
  const E = "eeeeeeee-0000-4000-8000-000000000005";
  await q(`insert into auth.users (id, email, raw_user_meta_data) values ('${E}', 'e@x', '{"name": "  홍길동  "}')`);
  ok((await q(`select name, approved from public.must_members where user_id = '${E}'`))[0].name === "홍길동", "가입 신청 이름이 승인 표에 저장됨(앞뒤 공백 정리)");
  ok((await q(`select name from public.must_members where user_id = '${C}'`))[0].name === null, "이름 없이 가입하면 비어 있음");
  // 관리자가 아무도 없게 된 서버에서도, 다른 사용자가 있으면 새 가입자는 관리자가 되지 않는다
  await db.exec(`alter table public.must_admins disable trigger must_keep_one_admin; delete from public.must_admins;
                 alter table public.must_admins enable trigger must_keep_one_admin;`);
  const D = "dddddddd-0000-4000-8000-000000000004";
  await q(`insert into auth.users (id, email) values ('${D}', 'd@x')`);
  ok((await q(`select count(*)::int n from public.must_admins`))[0].n === 0, "관리자 없는 서버: 새 가입자가 자동 관리자 안 됨");
  await q(`insert into public.must_admins (user_id) values ('${A}')`);
  await db.exec(`set role anon;`);
  ok((await q(`select public.must_signups_open() v`))[0].v === true, "로그인 화면: 가입 열림");
  await db.exec(`reset role;`);
  await db.exec(`update public.must_app_settings set signups_open = false`);
  threw = false;
  try {
    await db.exec(`update public.must_app_settings set ai_daily_limit = -1`);
  } catch {
    threw = true;
  }
  ok(threw, "AI 한도는 0~1000 만");
}

// ── 드라이브 ──
{
  const as = async (uid, sql, params) => {
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`);
    try {
      return await q(sql, params);
    } finally {
      await db.exec(`reset role;`);
    }
  };
  const fails = async (uid, sql) => {
    try {
      const r = await as(uid, sql);
      return r.length === 0;
    } catch {
      return true;
    }
  };
  const C = "cccccccc-0000-4000-8000-000000000003"; // 위에서 가입 받기로 들어온 승인 대기 사용자
  const bucket = (await q(`select public, file_size_limit from storage.buckets where id = 'drive'`))[0];
  ok(bucket && bucket.public === false && Number(bucket.file_size_limit) === 52428800, "드라이브 버킷: 비공개, 파일 하나 50MB");
  const f1 = (await as(B, `insert into public.drive_files (filename, size, mime) values ('여권 사본.pdf', 1048576, 'application/pdf') returning id, user_id, ready`))[0];
  ok(f1 && f1.user_id === B && f1.ready === false, "드라이브: 한글 이름 그대로 한 줄 등록(주인은 자동, 아직 안 올림)");
  ok((await as(B, `insert into storage.objects (bucket_id, name, owner) values ('drive', '${B}/${f1.id}', '${B}') returning id`)).length === 1, "Storage: 등록한 경로로 올리기 됨");
  ok(await fails(B, `insert into storage.objects (bucket_id, name, owner) values ('drive', '${B}/${A}', '${B}') returning id`), "Storage: 등록 안 한 경로는 못 올림");
  ok(await fails(B, `insert into storage.objects (bucket_id, name, owner) values ('drive', '${A}/${f1.id}', '${B}') returning id`), "Storage: 남의 폴더엔 못 올림");
  await as(B, `update public.drive_files set ready = true, filename = '여권.pdf', starred = true, updated_at = now() where id = '${f1.id}' returning id`);
  ok((await as(B, `select filename, ready, starred from public.drive_files`))[0].ready === true, "드라이브: 이름·별표·다 올림 표시는 고칠 수 있음");
  ok(await fails(B, `update public.drive_files set size = 1 where id = '${f1.id}' returning id`), "드라이브: 크기는 못 바꿈(용량 속이기 막기)");
  ok(await fails(B, `update public.drive_files set user_id = '${A}' where id = '${f1.id}' returning id`), "드라이브: 주인은 못 바꿈");
  ok((await as(A, `select * from public.drive_files`)).length === 0, "드라이브: 남의 파일 목록은 안 보임");
  ok((await as(A, `select * from storage.objects where bucket_id = 'drive'`)).length === 0, "Storage: 남의 파일은 안 보임");
  ok((await as(B, `select * from storage.objects where bucket_id = 'drive'`)).length === 1, "Storage: 내 파일은 보임");
  // 용량 — 기본 150MB, 관리자가 바꿀 수 있음
  await db.exec(`update public.must_app_settings set drive_quota_mb = 2`);
  let msg = "";
  try {
    await as(B, `insert into public.drive_files (filename, size) values ('큰 파일.zip', 1500000) returning id`);
  } catch (e) {
    msg = String(e.message);
  }
  ok(msg.includes("drive_quota"), `드라이브: 용량을 넘으면 막힘 (${msg.slice(0, 40)})`);
  ok((await as(B, `insert into public.drive_files (filename, size) values ('작은 파일.txt', 900000) returning id`)).length === 1, "드라이브: 남은 용량 안이면 됨");
  const use = (await as(B, `select public.must_drive_usage() v`))[0].v;
  ok(Number(use.used) === 1948576 && Number(use.quota) === 2 * 1048576 && use.files === 1, `드라이브 사용량: ${JSON.stringify(use)}`);
  msg = "";
  try {
    await as(C, `insert into public.drive_files (filename, size) values ('a.txt', 10) returning id`);
  } catch (e) {
    msg = String(e.message);
  }
  ok(msg.includes("drive_pending"), "드라이브: 승인 대기 중이면 못 올림");
  ok(await fails(B, `select * from public.must_admin_drive()`), "드라이브 관리자 통계는 앱에서 직접 못 부름");
  await db.exec(`set role service_role;`);
  const ad = await q(`select * from public.must_admin_drive()`);
  await db.exec(`reset role;`);
  ok(ad.length === 1 && ad[0].user_id === B && ad[0].files === 2 && Number(ad[0].bytes) === 1948576, "관리자: 사람별 드라이브 사용량");
  await db.exec(`update public.must_app_settings set drive_quota_mb = 150`);
  const lk = (await as(B, `insert into public.drive_files (filename, size, mime, locked) values ('잠긴 메모.txt', 100, 'text/plain', true) returning locked`))[0];
  ok(lk && lk.locked === true, "드라이브: 비밀번호로 잠근 파일 표시");
  ok(await fails(B, `update public.drive_files set locked = false where filename = '잠긴 메모.txt' returning id`), "드라이브: 잠금 표시는 나중에 못 바꿈");
  ok((await as(B, `delete from public.drive_files where id = '${f1.id}' returning id`)).length === 1, "드라이브: 내 파일 지우기");
  await db.exec(readFileSync(new URL("../migrations/20261009000100_drive.sql", import.meta.url), "utf8"));
  ok((await q(`select count(*)::int n from pg_policies where policyname in ('own drive files', 'drive own folder')`))[0].n === 2, "드라이브 마이그레이션 다시 돌려도 정책 그대로");
  // 처음 드라이브 파일을 다시 돌리면 열 권한이 처음 상태로 돌아가므로, 뒤 마이그레이션도 차례대로 다시
  for (const f of ["20261009000200_drive_lock.sql", "20261012000000_drive_folder.sql", "20261012000100_drive_rewrite.sql", "20261018000000_security_hardening.sql"]) await db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));

  // ── 폴더(Study 공부 노트)·같은 파일 고쳐 쓰기 ──
  const nt = (await as(B, `insert into public.drive_files (filename, size, mime, folder) values ('10월 9일 공부 노트.txt', 20, 'text/plain', 'Study') returning id, folder`))[0];
  ok(nt?.folder === "Study", "드라이브: Study 폴더에 노트 만들기");
  ok(await fails(B, `insert into public.drive_files (filename, size, folder) values ('x.txt', 1, '') returning id`), "드라이브: 빈 폴더 이름은 막힘");
  const rz = (await as(B, `select public.must_drive_resize('${nt.id}', 4096) v`))[0].v;
  const rzRow = (await as(B, `select size from public.drive_files where id = '${nt.id}'`))[0];
  ok(Number(rz.size) === 4096 && Number(rzRow.size) === 4096, "드라이브: 노트를 고쳐 쓰면 크기가 바뀜");
  ok(await fails(A, `select public.must_drive_resize('${nt.id}', 10)`), "드라이브: 남의 파일 크기는 못 바꿈");
  ok(await fails(B, `select public.must_drive_resize('${nt.id}', 52428801)`), "드라이브: 50MB 넘게는 못 바꿈");
  await db.exec(`update public.must_app_settings set drive_quota_mb = 1`);
  let rzMsg = "";
  try {
    await as(B, `select public.must_drive_resize('${nt.id}', 200000)`);
  } catch (e) {
    rzMsg = String(e.message);
  }
  ok(rzMsg.includes("drive_quota"), "드라이브: 고쳐 쓸 때도 용량 확인");
  ok(Number((await as(B, `select public.must_drive_resize('${nt.id}', 10) v`))[0].v.size) === 10, "드라이브: 줄이는 건 용량을 넘어도 됨");
  await db.exec(`update public.must_app_settings set drive_quota_mb = 150`);
  ok(await fails(B, `update public.drive_files set size = 1 where id = '${nt.id}' returning id`), "드라이브: 크기를 직접 고치기는 여전히 막힘");
  ok((await as(B, `update public.drive_files set folder = null where id = '${nt.id}' returning folder`))[0].folder === null, "드라이브: 폴더 옮기기 됨");
  let anonCan = true;
  await db.exec(`set role anon`);
  try {
    await q(`select public.must_drive_resize('${nt.id}', 1)`);
  } catch {
    anonCan = false;
  } finally {
    await db.exec(`reset role`);
  }
  ok(!anonCan, "드라이브: 로그인 안 하면 크기 바꾸기 못 부름");

  // ── 덮어쓰기 v2: 판 확인 + 시각은 안 건드림 ──
  const base = (await as(B, `update public.drive_files set folder = 'Study', updated_at = '2026-10-09T06:00:00.123Z' where id = '${nt.id}' returning updated_at`))[0].updated_at;
  const w1 = (await as(B, `select public.must_drive_rewrite('${nt.id}', 300, '2026-10-09T06:00:00.123+00:00') v`))[0].v;
  const afterW1 = (await as(B, `select size, updated_at from public.drive_files where id = '${nt.id}'`))[0];
  ok(Number(w1.size) === 300 && Number(afterW1.size) === 300, "덮어쓰기: 같은 판이면 크기 바뀜");
  ok(new Date(afterW1.updated_at).getTime() === new Date(base).getTime(), "덮어쓰기: 시각은 그대로(올린 뒤 앱이 바꿈)");
  let cMsg = "";
  try {
    await as(B, `select public.must_drive_rewrite('${nt.id}', 310, '2026-10-09T05:59:59Z')`);
  } catch (e) {
    cMsg = String(e.message);
  }
  ok(cMsg.includes("drive_conflict"), "덮어쓰기: 다른 기기가 그새 고쳤으면 거절");
  ok(Number((await as(B, `select size from public.drive_files where id = '${nt.id}'`))[0].size) === 300, "덮어쓰기: 거절되면 크기도 그대로");
  ok(Number((await as(B, `select public.must_drive_rewrite('${nt.id}', 320, null) v`))[0].v.size) === 320, "덮어쓰기: 판 확인 없이(되돌리기)도 됨");
  const r1 = (await as(B, `select public.must_drive_resize('${nt.id}', 330) v`))[0].v;
  const afterR1 = (await as(B, `select updated_at from public.drive_files where id = '${nt.id}'`))[0];
  ok(Number(r1.size) === 330 && new Date(afterR1.updated_at).getTime() === new Date(base).getTime(), "예전 크기 바꾸기도 이제 시각을 안 바꿈");
  ok(await fails(A, `select public.must_drive_rewrite('${nt.id}', 10, null)`), "덮어쓰기: 남의 파일은 못 함");
  let anonW = true;
  await db.exec(`set role anon`);
  try {
    await q(`select public.must_drive_rewrite('${nt.id}', 1, null)`);
  } catch {
    anonW = false;
  } finally {
    await db.exec(`reset role`);
  }
  ok(!anonW, "덮어쓰기: 로그인 안 하면 못 부름");
}

// ── 한 일 기록 ──
{
  const as = async (uid, sql) => {
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`);
    try {
      return await q(sql);
    } finally {
      await db.exec(`reset role;`);
    }
  };
  const throws = async (uid, sql) => {
    try {
      await as(uid, sql);
      return false;
    } catch {
      return true;
    }
  };
  const a1 = (await as(A, `insert into public.activities (title, day) values ('헬스장 다녀옴', '2026-10-08') returning user_id, starts_at`))[0];
  ok(a1 && a1.user_id === A && a1.starts_at === null, "한 일: 시각 없이 날짜만으로 기록");
  const a2 = await as(
    A,
    `insert into public.activities (title, day, starts_at, ends_at) values ('독서', '2026-10-08', '2026-10-08 05:00+00', '2026-10-08 06:30+00') returning id`,
  );
  ok(a2.length === 1, "한 일: 시작·끝 시각을 넣어 기록");
  ok(await throws(A, `insert into public.activities (title, day, starts_at) values ('x', '2026-10-08', now())`), "한 일: 시작만 있고 끝이 없으면 안 됨");
  ok(
    await throws(A, `insert into public.activities (title, day, starts_at, ends_at) values ('x', '2026-10-08', now(), now() - interval '1 hour')`),
    "한 일: 끝이 시작보다 앞설 수 없음",
  );
  ok(await throws(A, `insert into public.activities (title, day) values ('', '2026-10-08')`), "한 일: 제목은 비울 수 없음");
  ok((await as(B, `select count(*)::int n from public.activities`))[0].n === 0, "RLS: B 는 A 의 한 일을 못 봄");
  ok(await throws(B, `insert into public.activities (user_id, title, day) values ('${A}', '남의 기록', '2026-10-08')`), "RLS: 남의 이름으로 한 일을 못 씀");
  ok((await q(`select count(*)::int n from public.notification_jobs j join public.activities a on a.id = j.task_id`))[0].n === 0, "한 일: 알림이 생기지 않음");
  await db.exec(readFileSync(new URL("../migrations/20261010000000_activities.sql", import.meta.url), "utf8"));
  ok((await as(A, `select count(*)::int n from public.activities`))[0].n === 2, "한 일 마이그레이션 다시 돌려도 기록 그대로");
}

// ── 일기 ──
{
  const as = async (uid, sql, params) => {
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`);
    try {
      return await q(sql, params);
    } finally {
      await db.exec(`reset role;`);
    }
  };
  const throws = async (uid, sql, params) => {
    try {
      await as(uid, sql, params);
      return false;
    } catch (e) {
      return String(e.message);
    }
  };
  // 'v1.<kid 22>.<iv 16>.<암호문>' — 앱이 만드는 가장 짧은 모양(747자)
  const sealed = (tag = "A") => `v1.${"K".repeat(22)}.${"I".repeat(16)}.${tag.repeat(704)}`;
  const E1 = "eeeeeeee-0000-4000-8000-0000000000d1";
  const content = async () => (await q(`select sealed, ver, day::text from public.diary_entries where id = $1`, [E1]))[0];
  // PostgREST upsert 흉내 — 보낸 열만 EXCLUDED 로 덮는다
  const upsert = (uid, row) =>
    as(
      uid,
      `insert into public.diary_entries (id, day, sealed, created_at, updated_at, deleted_at, base_ver)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (id) do update set day = excluded.day, sealed = excluded.sealed, created_at = excluded.created_at,
         updated_at = excluded.updated_at, deleted_at = excluded.deleted_at, base_ver = excluded.base_ver
       returning id, ver, synced_at, base_ver, user_id`,
      [row.id, row.day, row.sealed, row.created_at ?? iso(Date.now()), iso(Date.now()), row.deleted_at ?? null, row.base_ver ?? null],
    );

  let r = await upsert(A, { id: E1, day: "2026-10-08", sealed: sealed("A") });
  ok(r.length === 1 && r[0].ver === 1 && r[0].user_id === A, "일기: 첫 저장은 ver 1, 주인은 자동");
  const created = (await q(`select created_at from public.diary_entries where id = $1`, [E1]))[0].created_at;
  r = await upsert(A, { id: E1, day: "2026-10-08", sealed: sealed("B"), base_ver: 1, created_at: iso(0) });
  ok(r.length === 1 && r[0].ver === 2 && r[0].base_ver === null, "일기: 본 판(base_ver)이 맞으면 ver 2, base_ver 는 비움");
  ok(
    (await q(`select created_at from public.diary_entries where id = $1`, [E1]))[0].created_at.getTime() === created.getTime(),
    "일기: 처음 쓴 시각은 못 바꿈",
  );
  r = await upsert(A, { id: E1, day: "2026-10-08", sealed: sealed("C"), base_ver: 1 });
  let c = await content();
  ok(r.length === 0 && c.sealed === sealed("B") && c.ver === 2, "일기: 옛 판을 보고 쓴 것은 조용히 버려짐(RETURNING 비어 있음)");
  r = await upsert(A, { id: E1, day: "2026-10-08", sealed: sealed("C") });
  c = await content();
  ok(r.length === 0 && c.sealed === sealed("B"), "일기: base_ver 없이 있는 id 에 쓰면 버려짐(새 글 id 충돌)");
  r = await upsert(A, { id: E1, day: "2026-10-09", sealed: sealed("C"), base_ver: 2 });
  c = await content();
  ok(r.length === 0 && c.day === "2026-10-08" && c.ver === 2, "일기: 날짜는 못 옮김");
  r = await as(A, `insert into public.diary_entries (id, day, sealed, ver) values (gen_random_uuid(), '2026-10-08', $1, 99) returning ver, synced_at`, [sealed("D")]);
  ok(r[0].ver === 1 && r[0].synced_at, "일기: ver·synced_at 은 서버가 정함");
  let m = await throws(
    A,
    `insert into public.diary_entries (id, day, updated_at) values ($1, '2026-10-08', now()) on conflict (id) do update set updated_at = excluded.updated_at returning id`,
    [E1],
  );
  ok(m && /null/i.test(m), "일기: sealed 없는 옛 앱 쓰기는 NOT NULL 로 막힘");
  m = await throws(A, `insert into public.diary_entries (id, day, sealed) values (gen_random_uuid(), '2026-10-08', '오늘은 기분이 좋았다') returning id`);
  ok(m && /diary_entries_sealed_shape/.test(m), "일기: 평문은 CHECK 로 막힘");
  m = await throws(A, `insert into public.diary_entries (id, day, sealed) values (gen_random_uuid(), '2026-10-08', $1) returning id`, [
    `v1.${"K".repeat(22)}.${"I".repeat(16)}.${"A".repeat(100)}`,
  ]);
  ok(m && /diary_entries_sealed_shape/.test(m), "일기: 너무 짧은 sealed 막힘(채우기 없이 길이가 드러나지 않게)");
  m = await throws(A, `insert into public.diary_entries (id, day, sealed) values (gen_random_uuid(), '2026-10-08', $1) returning id`, [
    `v1.${"K".repeat(22)}.${"I".repeat(16)}.${"A".repeat(100000)}`,
  ]);
  ok(m && /diary_entries_sealed_shape/.test(m), "일기: 10만 자 넘는 sealed 막힘");
  const cols = (await q(`select column_name from information_schema.columns where table_schema = 'public' and table_name = 'diary_entries'`)).map((x) => x.column_name);
  ok(!cols.some((x) => /body|mood|text|content/.test(x)), `일기: 서버엔 본문·기분 열이 없음 (${cols.sort().join(",")})`);
  ok((await as(B, `select count(*)::int n from public.diary_entries`))[0].n === 0, "RLS: B 는 A 의 일기를 못 봄");
  ok(
    await throws(B, `insert into public.diary_entries (id, user_id, day, sealed) values (gen_random_uuid(), '${A}', '2026-10-08', $1) returning id`, [sealed()]),
    "RLS: 남의 이름으로 일기를 못 씀",
  );
  ok((await as(B, `update public.diary_entries set deleted_at = now(), base_ver = ver where id = $1 returning id`, [E1])).length === 0, "RLS: 남의 일기를 못 고침");
  r = await as(A, `update public.diary_entries set user_id = '${B}', base_ver = ver where id = $1 returning user_id`, [E1]);
  ok(r.length === 0 || r[0].user_id === A, "일기: 주인은 못 바꿈");
  ok(await throws(A, `delete from public.diary_entries where id = $1 returning id`, [E1]), "일기: 진짜 삭제는 못 함(지움 표시만)");
  await db.exec(`set role anon;`);
  let anonDenied = false;
  try {
    await q(`select * from public.diary_entries`);
  } catch {
    anonDenied = true;
  }
  await db.exec(`reset role;`);
  ok(anonDenied, "일기: 익명은 못 읽음");

  // 열쇠
  const W = `${"I".repeat(16)}.${"W".repeat(64)}`;
  r = await as(A, `insert into public.diary_keys (kid, salt, iterations, wrapped) values ($1, $2, 600000, $3) on conflict (user_id) do nothing returning rev, user_id, ring, needs_rewrap`, [
    "K".repeat(22),
    "S".repeat(22),
    W,
  ]);
  ok(r.length === 1 && r[0].rev === 1 && r[0].user_id === A && r[0].ring.length === 0 && r[0].needs_rewrap === false, "일기 열쇠: 처음 올리기");
  r = await as(A, `insert into public.diary_keys (kid, salt, iterations, wrapped) values ($1, $2, 600000, $3) on conflict (user_id) do nothing returning rev`, [
    "Z".repeat(22),
    "S".repeat(22),
    W,
  ]);
  ok(r.length === 0 && (await q(`select kid from public.diary_keys where user_id = $1`, [A]))[0].kid === "K".repeat(22), "일기 열쇠: 두 번째 기기의 올리기는 무시(먼저 만든 열쇠 그대로)");
  ok(await throws(B, `insert into public.diary_keys (kid, salt, iterations, wrapped) values ($1, $2, 1000, $3) returning rev`, ["K".repeat(22), "S".repeat(22), W]), "일기 열쇠: 반복 횟수 하한(낮춰치기 막기)");
  ok(await throws(B, `insert into public.diary_keys (kid, salt, iterations, wrapped) values ($1, $2, 600000, 'not-a-wrap') returning rev`, ["K".repeat(22), "S".repeat(22)]), "일기 열쇠: 모양이 틀린 wrapped 막힘");
  r = await as(A, `update public.diary_keys set kid = $1, needs_rewrap = false where user_id = $2 and rev = 1 returning rev`, ["N".repeat(22), A]);
  ok(r.length === 1 && r[0].rev === 2, "일기 열쇠: 지금 rev 로 바꾸면 됨(rev 2)");
  r = await as(A, `update public.diary_keys set kid = $1 where user_id = $2 and rev = 1 returning rev`, ["M".repeat(22), A]);
  ok(r.length === 0, "일기 열쇠: 옛 rev 로는 못 바꿈(CAS)");
  r = await as(A, `update public.diary_keys set rev = 99, user_id = '${B}' where user_id = $1 returning rev, user_id`, [A]);
  ok(r.length === 0 || (r[0].rev === 3 && r[0].user_id === A), "일기 열쇠: rev·주인은 서버가 정함");
  ok((await as(B, `select count(*)::int n from public.diary_keys`))[0].n === 0, "RLS: B 는 A 의 일기 열쇠를 못 봄");
  ok((await as(B, `update public.diary_keys set needs_rewrap = true returning user_id`)).length === 0, "RLS: 남의 일기 열쇠를 못 고침");
  ok(await throws(A, `delete from public.diary_keys returning user_id`), "일기 열쇠: 삭제 못 함");

  const pub = (await q(`select tablename from pg_publication_tables where pubname = 'supabase_realtime' and tablename like 'diary%' order by 1`)).map((x) => x.tablename);
  ok(pub.join() === "diary_entries,diary_keys", "일기: 실시간 알림에 글·열쇠 둘 다");

  await db.exec(readFileSync(new URL("../migrations/20261011000000_diary.sql", import.meta.url), "utf8"));
  ok((await q(`select count(*)::int n from public.diary_entries where user_id = $1`, [A]))[0].n === 2, "일기 마이그레이션 다시 돌려도 글 그대로");

  // 계정을 지우면 일기·열쇠도 같이 사라진다(A 는 다른 블록이 쓰므로 D 로)
  const DD = "dddddddd-0000-4000-8000-000000000004";
  await as(DD, `insert into public.diary_entries (id, day, sealed) values (gen_random_uuid(), '2026-10-08', $1) returning id`, [sealed("E")]);
  await as(DD, `insert into public.diary_keys (kid, salt, iterations, wrapped) values ($1, $2, 600000, $3) returning rev`, ["K".repeat(22), "S".repeat(22), W]);
  const countD = async () =>
    (await q(`select (select count(*) from public.diary_entries where user_id = $1)::int + (select count(*) from public.diary_keys where user_id = $1)::int n`, [DD]))[0].n;
  ok((await countD()) === 2, "일기: D 의 글·열쇠 준비");
  await q(`delete from auth.users where id = $1`, [DD]);
  ok((await countD()) === 0 && (await q(`select count(*)::int n from public.diary_entries where user_id = $1`, [A]))[0].n === 2, "일기: 계정 삭제 → 그 사람 일기·열쇠만 같이 삭제");
}

// ── 반복(습관) 기간: 시작·끝 날짜 ──
{
  // 회차 id 는 습관 id 앞 24글자 + 날짜 — 시험 습관끼리 앞부분이 겹치지 않게
  const H2 = "c0ffee02-1234-4abc-8def-000000000002";
  const H3 = "c0ffee03-1234-4abc-8def-000000000003";
  const today = (await q(`select (now() at time zone 'Asia/Seoul')::date::text d`))[0].d;
  await q(
    `insert into public.habits (id, user_id, title, days, start_time, duration_min, start_day, end_day, created_at, updated_at)
     values ($1, $2, '이번 달만 운동', '{0,1,2,3,4,5,6}', '07:00', 30, $3::date - 3, $3::date, now() - interval '5 day', now()),
            ($4, $2, '내일부터 독서', '{0,1,2,3,4,5,6}', '21:00', 30, $3::date + 1, null, now() - interval '1 day', now())`,
    [H2, A, today, H3],
  );
  await q(`select public.materialize_habits()`);
  const d2 = (await q(`select occurrence_date::text d from public.tasks where habit_id = $1 order by 1`, [H2])).map((r) => r.d);
  const d3 = (await q(`select occurrence_date::text d from public.tasks where habit_id = $1 order by 1`, [H3])).map((r) => r.d);
  ok(d2.length === 1 && d2[0] === today, `반복 기간: 끝나는 날(오늘) 다음 날은 안 만듦 → ${d2.join(",")}`);
  ok(d3.length === 1 && d3[0] > today, `반복 기간: 시작하는 날(내일) 전은 안 만듦 → ${d3.join(",")}`);
  let bad = false;
  try {
    await q(`insert into public.habits (user_id, title, days, start_time, duration_min, start_day, end_day) values ($1, 'x', '{1}', '07:00', 30, '2026-10-20', '2026-10-10')`, [A]);
  } catch {
    bad = true;
  }
  ok(bad, "반복 기간: 끝나는 날이 시작보다 앞이면 거절");
  // 만들기 전에 이미 지난 오늘 회차는 안 만든다(오후에 '매일 아침 7시'를 넣은 경우)
  const H4 = "c0ffee04-1234-4abc-8def-000000000004";
  await q(
    `insert into public.habits (id, user_id, title, days, start_time, duration_min, created_at, updated_at)
     values ($1, $2, '방금 만든 습관', '{0,1,2,3,4,5,6}', to_char((now() at time zone 'Asia/Seoul') - interval '1 minute', 'HH24:MI'), 30, now(), now())`,
    [H4, A],
  );
  await q(`select public.materialize_habits()`);
  const d4 = (await q(`select occurrence_date::text d from public.tasks where habit_id = $1 order by 1`, [H4])).map((r) => r.d);
  ok(d4.length === 1 && d4[0] > today, `만들기 전에 지난 오늘 회차는 안 만들고 내일부터 → ${d4.join(",")}`);
}

// ── 구글 캘린더 구독 주소 ──
{
  // 살아 있는 로그인 세션(접속 토큰의 session_id) — 구독 주소는 살아 있는 세션에서만 만들고 바꿈(보안 점검)
  const SID = {};
  for (const u of [A, B]) SID[u] = (await q(`insert into auth.sessions (user_id) values ($1) returning id`, [u]))[0].id;
  const as = async (uid, sql, params) => {
    const claims = JSON.stringify({ sub: uid, session_id: SID[uid] });
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false); select set_config('request.jwt.claims', '${claims}', false);`);
    try {
      return await q(sql, params);
    } finally {
      await db.exec(`reset role;`);
    }
  };
  const throws = async (uid, sql, params) => {
    try {
      await as(uid, sql, params);
      return false;
    } catch (e) {
      return String(e.message);
    }
  };
  const TK = "t".repeat(43);
  let r = await as(A, `insert into public.calendar_feeds (token) values ($1) returning user_id`, [TK]);
  ok(r.length === 1 && r[0].user_id === A, "캘린더 구독: 내 주소 만들기(주인은 로그인한 사람)");
  ok(await throws(A, `insert into public.calendar_feeds (user_id, token) values ($1, $2)`, [B, "u".repeat(43)]), "캘린더 구독: 남의 이름으로 못 만듦");
  ok(await throws(B, `insert into public.calendar_feeds (token) values ($1)`, [TK]), "캘린더 구독: 같은 토큰 두 번 못 씀");
  ok(await throws(B, `insert into public.calendar_feeds (token) values ('짧음')`), "캘린더 구독: 짧거나 이상한 토큰 막힘");
  ok((await as(B, `select count(*)::int n from public.calendar_feeds`))[0].n === 0, "RLS: B 는 A 의 구독 주소를 못 봄");
  ok((await as(B, `update public.calendar_feeds set token = $1 returning user_id`, ["v".repeat(43)])).length === 0, "RLS: 남의 주소를 못 바꿈");
  r = await as(A, `update public.calendar_feeds set token = $1 returning token`, ["w".repeat(43)]);
  ok(r.length === 1 && r[0].token === "w".repeat(43), "캘린더 구독: 새 주소로 바꾸기");
  let anonSee = true;
  await db.exec(`set role anon`);
  try {
    await q(`select token from public.calendar_feeds`);
  } catch {
    anonSee = false;
  } finally {
    await db.exec(`reset role`);
  }
  ok(!anonSee, "캘린더 구독: 로그인 안 하면 표를 못 읽음");
  r = await as(A, `delete from public.calendar_feeds returning user_id`);
  ok(r.length === 1, "캘린더 구독: 끄기(내 행 지우기)");
  // '모든 기기 로그아웃'(세션 끝냄) 뒤 남은 접속 토큰으로는 새 주소를 못 만듦
  await q(`update auth.sessions set not_after = now() - interval '1 second' where id = $1`, [SID[A]]);
  ok(String(await throws(A, `insert into public.calendar_feeds (token) values ($1)`, ["x".repeat(43)])).includes("live session"), "보안: 로그아웃된 세션의 토큰으로는 구독 주소를 못 만듦");
  await db.exec(`select set_config('request.jwt.claims', '', false)`);
}

// ── 표시(생일·기념일) ──
{
  const as = async (uid, sql, params) => {
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`);
    try {
      return await q(sql, params);
    } finally {
      await db.exec(`reset role;`);
    }
  };
  const throws = async (uid, sql, params) => {
    try {
      await as(uid, sql, params);
      return false;
    } catch (e) {
      return String(e.message);
    }
  };
  const M1 = "dddddddd-0000-4000-8000-0000000000a1";
  let r = await as(A, `insert into public.marks (id, title, day, yearly, emoji, updated_at) values ($1, '내 생일', '2026-10-11', true, '🎂', now()) returning user_id, color`, [M1]);
  ok(r.length === 1 && r[0].user_id === A && r[0].color === "pink", "표시: 내 표시 만들기(주인·기본 색)");
  ok(await throws(A, `insert into public.marks (title, day, end_day) values ('여행', '2026-10-12', '2026-10-10')`), "표시: 끝 날이 시작보다 앞이면 막힘");
  ok(await throws(A, `insert into public.marks (title, day, end_day, yearly) values ('x', '2026-10-12', '2026-10-13', true)`), "표시: 매년 반복은 하루짜리만");
  ok((await as(B, `select count(*)::int n from public.marks`))[0].n === 0, "RLS: B 는 A 의 표시를 못 봄");
  ok((await as(B, `update public.marks set title = 'x' returning id`)).length === 0, "RLS: 남의 표시를 못 고침");
  const pub = (await q(`select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'marks'`)).length;
  ok(pub === 1, "표시: 실시간 알림에 들어감");
}

// ── 시간표: 습관에 '시간표에 보이기'·강의실 ──
{
  const H9 = "c0ffee09-1234-4abc-8def-000000000009";
  const r = await q(
    `insert into public.habits (id, user_id, title, days, start_time, duration_min, start_day, end_day, in_timetable, place)
     values ($1, $2, '자료구조', '{1,3}', '10:30', 75, '2026-09-01', '2026-12-21', true, '공학관 301') returning in_timetable, place`,
    [H9, A],
  );
  ok(r[0].in_timetable === true && r[0].place === "공학관 301", "시간표: 수업(요일·학기 기간·강의실) 저장");
  const d = await q(`insert into public.habits (user_id, title, days, start_time, duration_min) values ($1, '운동', '{1}', '07:00', 30) returning in_timetable, place`, [A]);
  ok(d[0].in_timetable === false && d[0].place === null, "시간표: 예전처럼 만든 습관은 시간표에 안 보임(기본 false)");
  const n = await q(`insert into public.habits (user_id, title, days, start_time, duration_min, in_timetable) values ($1, 'x', '{1}', '07:00', 30, null) returning in_timetable`, [A]);
  ok(n[0].in_timetable === null, "시간표: null 도 받음(섞인 upsert 가 거절되지 않게)");
  let long = false;
  try {
    await q(`insert into public.habits (user_id, title, days, start_time, duration_min, place) values ($1, 'x', '{1}', '07:00', 30, $2)`, [A, "가".repeat(61)]);
  } catch {
    long = true;
  }
  ok(long, "시간표: 강의실은 60자까지");
  // 수업은 서버가 회차를 만들지 않는다(매일 수업 하나 + 같은 조건의 보통 습관 하나)
  const C1 = "c0ffee10-1234-4abc-8def-000000000010";
  const R1 = "c0ffee11-1234-4abc-8def-000000000011";
  await q(
    `insert into public.habits (id, user_id, title, days, start_time, duration_min, in_timetable, created_at, updated_at)
     values ($1, $3, '매일 수업', '{0,1,2,3,4,5,6}', '23:59', 50, true, now() - interval '2 day', now()),
            ($2, $3, '매일 습관', '{0,1,2,3,4,5,6}', '23:59', 50, false, now() - interval '2 day', now())`,
    [C1, R1, A],
  );
  await q(`select public.materialize_habits()`);
  const cnt = async (id) => (await q(`select count(*)::int n from public.tasks where habit_id = $1 and deleted_at is null`, [id]))[0].n;
  ok((await cnt(C1)) === 0 && (await cnt(R1)) > 0, `시간표: 수업은 회차를 안 만듦(수업 ${await cnt(C1)}, 습관 ${await cnt(R1)})`);
}

// ── 보안 점검(2026-10-11) — 20261018000000_security_hardening ──
{
  const as = async (uid, sql, params) => {
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`);
    try {
      return await q(sql, params);
    } finally {
      await db.exec(`reset role;`);
    }
  };
  const throws = async (uid, sql, params) => {
    try {
      await as(uid, sql, params);
      return "";
    } catch (e) {
      return String(e.message);
    }
  };
  // 1. ai_usage — 앱 역할은 내 기록 읽기만
  const g = (await q(`select has_table_privilege('authenticated', 'public.ai_usage', 'insert') i,
                             has_table_privilege('authenticated', 'public.ai_usage', 'delete') d,
                             has_table_privilege('anon', 'public.ai_usage', 'select') a,
                             has_table_privilege('authenticated', 'public.ai_usage', 'select') s`))[0];
  ok(!g.i && !g.d && !g.a && g.s, "보안: ai_usage 는 앱에서 읽기만(넣기·지우기·익명 권한 없음)");

  // 2. 드라이브 — 크기를 0 이라고 속이고 큰 파일을 올려도 실제 바이트로 센다
  await db.exec(`update public.must_app_settings set drive_quota_mb = 160`);
  const big = 50 * 1048576;
  const ids = [];
  let blocked = "";
  for (let i = 0; i < 5 && !blocked; i++) {
    const f = (await as(B, `insert into public.drive_files (filename, size) values ('속임${i}.bin', 0) returning id`))[0];
    ids.push(f.id);
    const m = await throws(B, `insert into storage.objects (bucket_id, name, owner, metadata) values ('drive', '${B}/${f.id}', '${B}', '{"size": ${big}}'::jsonb)`);
    if (m) blocked = `${i}:${m}`;
  }
  ok(blocked.startsWith("3:") && blocked.includes("drive_quota"), `보안: 크기를 0 으로 속여도 실제 바이트로 세어 4번째 50MB 는 막힘 (${blocked.slice(0, 40)})`);
  const used = Number((await as(B, `select public.must_drive_usage() v`))[0].v.used);
  ok(used >= 3 * big, `보안: 사용량 = 실제 저장 바이트 (${Math.round(used / 1048576)}MB)`);
  ok((await throws(B, `insert into public.drive_files (filename, size) values ('더.bin', 10485760)`)).includes("drive_quota"), "보안: 실제 사용량 기준으로 새 파일도 막힘");
  // 표 줄을 지워도 남은 파일은 계속 셈
  await as(B, `delete from public.drive_files where id = '${ids[0]}' returning id`);
  ok(Number((await as(B, `select public.must_drive_usage() v`))[0].v.used) >= 3 * big, "보안: 표 줄만 지운 파일도 사용량에 셈");
  // 고쳐 쓰기에서 크기를 줄여 적어도 실제 크기로 셈
  await as(B, `select public.must_drive_rewrite('${ids[1]}', 0)`);
  ok(Number((await as(B, `select public.must_drive_usage() v`))[0].v.used) >= 3 * big, "보안: 고쳐 쓰기로 크기를 속여도 실제 크기로 셈");
  await db.exec(`set role service_role;`);
  const adm = (await q(`select bytes from public.must_admin_drive() where user_id = '${B}'`))[0];
  await db.exec(`reset role;`);
  ok(Number(adm.bytes) >= 3 * big, "보안: 관리자 화면 드라이브 사용량도 실제 바이트");
  // 용량을 넘은 상태에서도 같은 파일을 줄여 고쳐 쓰는 건 됨(공부 노트 저장), 늘리는 건 막힘
  const shrink = await throws(B, `update storage.objects set metadata = '{"size": 1000}'::jsonb where name = '${B}/${ids[1]}' returning id`);
  ok(shrink === "", `보안: 용량을 넘어도 파일을 줄여 쓰기는 됨 (${shrink.slice(0, 40)})`);
  ok((await throws(B, `update storage.objects set metadata = '{"size": ${big * 2}}'::jsonb where name = '${B}/${ids[1]}' returning id`)).includes("drive_quota"), "보안: 늘려서 용량을 넘기는 막힘");
  await db.exec(`update public.must_app_settings set drive_quota_mb = 150`);

  // 3. 반복 시각 '25:00' 은 못 넣음
  ok((await throws(A, `insert into public.habits (title, days, start_time, duration_min) values ('x', '{1}', '25:00', 30)`)).includes("habits_start_time"), "보안: 반복 시각 25:00 은 막힘");
  ok((await as(A, `insert into public.habits (title, days, start_time, duration_min) values ('밤', '{1}', '23:59', 30) returning id`)).length === 1, "보안: 23:59 는 됨");

  // 4. 시간대 — 이름 있는 것만('UTC+3' 같은 건 서울로)
  await as(A, `update public.profiles set timezone = 'UTC+3', updated_at = now() + interval '3 minutes' where id = '${A}' returning id`);
  ok((await q(`select timezone from public.profiles where id = '${A}'`))[0].timezone === "Asia/Seoul", "보안: 'UTC+3' 같은 시간대는 서울로");
  await as(A, `update public.profiles set timezone = 'Europe/Berlin', updated_at = now() + interval '4 minutes' where id = '${A}' returning id`);
  ok((await q(`select timezone from public.profiles where id = '${A}'`))[0].timezone === "Europe/Berlin", "보안: 이름 있는 시간대는 그대로");
  await as(A, `update public.profiles set timezone = 'Asia/Seoul', updated_at = now() + interval '5 minutes' where id = '${A}' returning id`);

  // 5. 푸시 구독 — 알려진 푸시 서버만, 한 사람 20개까지
  ok((await throws(A, `insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://evil.example/hang', 'k', 'a')`)).includes("endpoint_host"), "보안: 모르는 주소로는 알림 구독 못 함");
  ok((await throws(A, `insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://fcm.googleapis.com.evil.example/x', 'k', 'a')`)).includes("endpoint_host"), "보안: 푸시 서버 이름을 흉내 낸 주소도 막힘");
  ok((await as(A, `insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://wns2-par02p.notify.windows.com/w/?token=x', 'k', 'a') returning id`)).length === 1, "보안: 윈도우 푸시 주소는 됨");
  const have = Number((await q(`select count(*)::int n from public.push_subscriptions where user_id = '${A}'`))[0].n);
  for (let i = have; i < 20; i++) await as(A, `insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://fcm.googleapis.com/wp/n${i}', 'k', 'a') returning id`);
  ok((await throws(A, `insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://fcm.googleapis.com/wp/n21', 'k', 'a')`)).includes("push_limit"), "보안: 알림 기기 21번째는 막힘");
  const re = await throws(A, `insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://fcm.googleapis.com/wp/n19', 'k2', 'a2')
    on conflict (endpoint) do update set p256dh = excluded.p256dh returning id`);
  ok(re === "", `보안: 20개여도 이미 있는 기기 다시 저장(upsert)은 됨 (${re.slice(0, 40)})`);

  // 8. 일정·반복 하나의 알림은 10개까지
  ok((await throws(A, `insert into public.tasks (title, starts_at, ends_at, reminder_offsets) values ('x', now(), now() + interval '1 hour', (select array_agg(g) from generate_series(1, 11) g))`)).includes("reminders_max"), "보안: 알림 11개짜리 일정은 막힘");
  ok((await as(A, `insert into public.tasks (title, starts_at, ends_at, reminder_offsets) values ('x', now() + interval '3 days', now() + interval '3 days 1 hour', '{30,10,0}') returning id`)).length === 1, "보안: 알림 3개 일정은 됨");

  // 6. 알림 꺼내기 — 한 사람이 일정을 잔뜩 만들어도 한 번에 10건까지, 다른 사람 알림이 함께 나감
  const tb = (await q(`insert into public.tasks (user_id, title, starts_at, ends_at, reminder_offsets) values ($1, '알림 폭탄', now() + interval '2 days', now() + interval '2 days 1 hour', '{}') returning id`, [B]))[0].id;
  const ta = (await q(`insert into public.tasks (user_id, title, starts_at, ends_at, reminder_offsets) values ($1, '내 알림', now() + interval '2 days', now() + interval '2 days 1 hour', '{}') returning id`, [A]))[0].id;
  await q(`insert into public.notification_jobs (user_id, task_id, kind, seq, fire_at)
           select $1, $2, 'before', g, now() - interval '1 minute' from generate_series(1, 50) g`, [B, tb]);
  const jb = (await q(`select count(*)::int n from public.notification_jobs where user_id = $1 and sent_at is null and fire_at <= now()`, [B]))[0].n;
  if (jb >= 50) {
    await q(`insert into public.notification_jobs (user_id, task_id, kind, seq, fire_at) values ($1, $2, 'before', 1, now() - interval '30 seconds')`, [A, ta]);
    await db.exec(`set role service_role;`);
    const got = await q(`select user_id from public.claim_due_notification_jobs(300)`);
    await db.exec(`reset role;`);
    const fromB = got.filter((g) => g.user_id === B).length;
    ok(fromB === 10 && got.some((g) => g.user_id === A), `보안: 알림은 한 사람 한 번에 10건까지 + 다른 사람 것도 같이 (B ${fromB}건)`);
  } else {
    ok(false, `알림 공정성 시험 준비 실패(${jb})`);
  }
}

// ── 관리자 화면 AI 키 바꾸기(20261031000000_ai_key_swap) ──
{
  const as = async (uid, sql, params) => {
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`);
    try {
      return await q(sql, params);
    } finally {
      await db.exec(`reset role;`);
    }
  };
  const asService = async (sql, params) => {
    await db.exec(`set role service_role;`);
    try {
      return await q(sql, params);
    } finally {
      await db.exec(`reset role;`);
    }
  };
  const err = async (fn) => {
    try {
      await fn();
      return "";
    } catch (e) {
      return String(e.message);
    }
  };
  const K1 = `sk-ant-api03-${"a".repeat(80)}WXYZ`;
  const K2 = `sk-ant-api03-Bcd${"b".repeat(77)}LAST`;
  ok((await asService(`select public.must_ai_key_hint() v`))[0].v.exists === false, "AI 키: 처음엔 없음");
  ok((await err(() => as(A, `select public.must_set_ai_key($1)`, [K1]))).length > 0, "AI 키: 로그인 사용자(관리자 포함)는 직접 못 바꿈 — Edge(service role)만");
  ok((await err(() => as(A, `select public.must_ai_key_hint()`))).length > 0, "AI 키: 알아보기용 글자도 앱에서 직접 못 읽음");
  ok((await err(() => asService(`select public.must_set_ai_key($1)`, ["sk-proj-nope"]))).includes("bad_key"), "AI 키: 모양이 다르면 거절");
  let h = (await asService(`select public.must_set_ai_key($1) v`, [K1]))[0].v;
  ok(h.exists === true && h.hint === `${K1.slice(0, 16)}…WXYZ`, `AI 키: 없으면 새로 넣음 + 앞 16·뒤 4글자만 돌려줌 (${h.hint})`);
  h = (await asService(`select public.must_set_ai_key($1) v`, [K2]))[0].v;
  const rows = (await q(`select decrypted_secret from vault.decrypted_secrets where name = 'must_anthropic_key'`)).map((r) => r.decrypted_secret);
  ok(rows.length === 1 && rows[0] === K2 && h.hint === "sk-ant-api03-Bcd…LAST", "AI 키: 있으면 그 자리를 바꿈(하나만 남음)");
  const cfg = (await asService(`select public.must_function_config() v`))[0].v;
  ok(cfg.must_anthropic_key === K2, "AI 키: AI 함수들이 읽는 설정(must_function_config)에 새 키가 보임");
}

// ── 일정 사진(20261103000000_task_photo) ──
{
  const as = async (uid, sql, params) => {
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`);
    try {
      return await q(sql, params);
    } finally {
      await db.exec(`reset role;`);
    }
  };
  await db.exec(`update public.must_app_settings set drive_quota_mb = 150`);
  const mine = (await as(B, `insert into public.drive_files (filename, size, mime, folder) values ('택배 사진.jpg', 300000, 'image/jpeg', '일정 사진') returning id`))[0].id;
  const theirs = (await as(A, `insert into public.drive_files (filename, size, mime) values ('남의 사진.jpg', 1000, 'image/jpeg') returning id`))[0].id;
  const add = (title, photo) =>
    as(B, `insert into public.tasks (title, starts_at, ends_at, photo_id) values ($1, now() + interval '1 day', now() + interval '25 hours', $2) returning id, photo_id`, [title, photo]);
  const t1 = (await add("택배 갖고 오기", mine))[0];
  ok(t1.photo_id === mine, "일정 사진: 내 드라이브 사진은 붙음");
  ok((await add("남의 사진", theirs))[0].photo_id === null, "일정 사진: 남의 파일 id 는 안 붙음(비움)");
  ok((await add("없는 사진", "12345678-1234-4123-8123-123456789abc"))[0].photo_id === null, "일정 사진: 없는 파일 id 도 안 붙음");
  const t2 = (await add("나중에 붙임", null))[0];
  await as(B, `update public.tasks set photo_id = $1 where id = $2 returning id`, [theirs, t2.id]);
  ok((await as(B, `select photo_id from public.tasks where id = $1`, [t2.id]))[0].photo_id === null, "일정 사진: 고칠 때도 남의 파일은 안 붙음");
  await as(B, `update public.tasks set title = '택배 갖고 오기(경비실)' where id = $1 returning id`, [t1.id]);
  ok((await as(B, `select photo_id from public.tasks where id = $1`, [t1.id]))[0].photo_id === mine, "일정 사진: 다른 칸을 고쳐도 사진은 그대로");
  const before = (await as(B, `select updated_at from public.tasks where id = $1`, [t1.id]))[0].updated_at;
  await as(B, `delete from public.drive_files where id = $1 returning id`, [mine]);
  const after = (await as(B, `select photo_id, updated_at from public.tasks where id = $1`, [t1.id]))[0];
  ok(after.photo_id === null && new Date(after.updated_at) >= new Date(before), "일정 사진: 드라이브에서 사진을 지우면 일정에서도 빠짐(다른 기기도 받게 시각 올림)");
}

// ── 한 일 사진(20261127000000_activity_photo) ──
{
  const as = async (uid, sql, params) => {
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`);
    try {
      return await q(sql, params);
    } finally {
      await db.exec(`reset role;`);
    }
  };
  const mine = (await as(B, `insert into public.drive_files (filename, size, mime, folder) values ('헬스 사진.jpg', 200000, 'image/jpeg', '한 일 사진') returning id`))[0].id;
  const theirs = (await as(A, `insert into public.drive_files (filename, size, mime) values ('남의 것.jpg', 1000, 'image/jpeg') returning id`))[0].id;
  const add = (title, photo) =>
    as(B, `insert into public.activities (title, day, photo_id) values ($1, current_date, $2) returning id, photo_id`, [title, photo]);
  const a1 = (await add("헬스 1시간", mine))[0];
  ok(a1.photo_id === mine, "한 일 사진: 내 드라이브 사진은 붙음");
  ok((await add("남의 사진", theirs))[0].photo_id === null, "한 일 사진: 남의 파일 id 는 안 붙음");
  const t = (await as(B, `insert into public.tasks (title, starts_at, ends_at, photo_id) values ('같은 사진 일정', now() + interval '2 days', now() + interval '49 hours', $1) returning id, photo_id`, [mine]))[0];
  ok(t.photo_id === mine, "한 일 사진: 같은 사진을 일정에도 붙일 수 있음");
  await as(B, `delete from public.drive_files where id = $1 returning id`, [mine]);
  const a1b = (await as(B, `select photo_id from public.activities where id = $1`, [a1.id]))[0];
  const tb = (await as(B, `select photo_id from public.tasks where id = $1`, [t.id]))[0];
  ok(a1b.photo_id === null && tb.photo_id === null, "한 일 사진: 드라이브에서 지우면 한 일·일정 둘 다에서 빠짐");
}

// ── 같은 날 일정 순서(20261206000000_task_position) ──
{
  const as = async (uid, sql, params) => {
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`);
    try {
      return await q(sql, params);
    } finally {
      await db.exec(`reset role;`);
    }
  };
  const t = (await as(B, `insert into public.tasks (title, starts_at, ends_at) values ('순서 시험', now() + interval '3 days', now() + interval '73 hours') returning id, position`))[0];
  ok(t.position === null, "일정 순서: 처음엔 비어 있음(원래 순서)");
  await as(B, `update public.tasks set position = 2 where id = $1 returning id`, [t.id]);
  ok(Number((await as(B, `select position from public.tasks where id = $1`, [t.id]))[0].position) === 2, "일정 순서: 내 일정 순서는 바꿀 수 있음");
  ok((await as(A, `update public.tasks set position = 9 where id = $1 returning id`, [t.id])).length === 0, "일정 순서: 남의 일정 순서는 못 바꿈");
}

console.log(failures ? `\n${failures}개 실패` : "\n전부 통과");
process.exit(failures ? 1 : 0);
