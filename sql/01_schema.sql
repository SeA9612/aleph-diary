-- Plan-Do-See 다이어리 · 표와 규칙 (과제 6)
-- 규칙 요약
--   시간 양은 정수 분(minutes), 날짜만 있는 값은 date(시간대 변환 없음),
--   시각은 timestamptz(내부 UTC, 화면은 Asia/Seoul), "오늘"은 서울 날짜.
-- Supabase SQL Editor에서 01 → 02 → 03 순서로 실행한다.

create table if not exists plans (
  id                  uuid primary key default gen_random_uuid(),
  title               text not null check (char_length(btrim(title)) between 1 and 100),
  period_start        date not null,
  period_end          date not null,
  priority            smallint not null check (priority between 1 and 3),
  success_criteria    text not null check (char_length(btrim(success_criteria)) between 1 and 500),
  estimated_minutes   integer not null check (estimated_minutes between 1 and 100000),
  version             integer not null default 1 check (version >= 1),
  applied_retro_id    uuid null,
  applied_improvement text null check (applied_improvement is null or char_length(applied_improvement) <= 200),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint plans_period_order check (period_start <= period_end)
);

-- 계획 수정 이력: 만들 때 1판, 고칠 때마다 새 판. 기존 판은 고치거나 지우지 않는다.
create table if not exists plan_revisions (
  id                uuid primary key default gen_random_uuid(),
  plan_id           uuid not null references plans(id) on delete restrict,
  version           integer not null check (version >= 1),
  title             text not null,
  period_start      date not null,
  period_end        date not null,
  priority          smallint not null,
  success_criteria  text not null,
  estimated_minutes integer not null,
  applied_improvement text null,
  changed_at        timestamptz not null default now(),
  constraint plan_revisions_once unique (plan_id, version)
);

create table if not exists todos (
  id                uuid primary key default gen_random_uuid(),
  plan_id           uuid not null references plans(id) on delete restrict,
  title             text not null check (char_length(btrim(title)) between 1 and 200),
  due_date          date not null,
  priority          smallint not null check (priority between 1 and 3),
  tags              text[] not null default '{}' check (cardinality(tags) <= 10),
  estimated_minutes integer not null check (estimated_minutes between 0 and 100000),
  status            text not null default 'open' check (status in ('open', 'done')),
  deleted_at        timestamptz null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists todos_plan_idx on todos (plan_id) where deleted_at is null;

-- 완료 기록: 같은 요청(멱등성 키)은 한 번만, 한 할 일에 살아 있는 완료 기록은 한 건만.
create table if not exists todo_completions (
  id              uuid primary key default gen_random_uuid(),
  todo_id         uuid not null references todos(id) on delete restrict,
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 100),
  completed_at    timestamptz not null default now(),
  undone_at       timestamptz null,
  constraint todo_completions_key_once unique (idempotency_key)
);
create unique index if not exists todo_completions_one_active
  on todo_completions (todo_id) where undone_at is null;

-- 실행 기록: 계획·할 일의 예상 값과 분리해 저장한다.
create table if not exists work_logs (
  id             uuid primary key default gen_random_uuid(),
  todo_id        uuid not null references todos(id) on delete restrict,
  started_at     timestamptz not null,
  ended_at       timestamptz not null,
  actual_minutes integer not null check (actual_minutes between 1 and 1440),
  blocker        text null check (blocker is null or char_length(blocker) between 1 and 500),
  created_at     timestamptz not null default now(),
  constraint work_logs_order check (ended_at > started_at),
  constraint work_logs_fits check (actual_minutes <= ceil(extract(epoch from (ended_at - started_at)) / 60))
);
create index if not exists work_logs_todo_idx on work_logs (todo_id);

create table if not exists retrospectives (
  id               uuid primary key default gen_random_uuid(),
  plan_id          uuid not null references plans(id) on delete restrict,
  note             text not null check (char_length(btrim(note)) between 1 and 2000),
  improvement      text not null check (char_length(btrim(improvement)) between 1 and 200),
  metrics_snapshot jsonb not null,
  created_at       timestamptz not null default now()
);

do $$ begin
  alter table plans add constraint plans_applied_retro_fk
    foreign key (applied_retro_id) references retrospectives(id) on delete restrict;
exception when duplicate_object then null; end $$;

-- 7번 과제 전까지: 브라우저(anon)는 표에 직접 접근하지 못한다. 서버(service_role)만 함수로 접근.
alter table plans            enable row level security;
alter table plan_revisions   enable row level security;
alter table todos            enable row level security;
alter table todo_completions enable row level security;
alter table work_logs        enable row level security;
alter table retrospectives   enable row level security;
