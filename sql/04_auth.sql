-- Plan-Do-See 다이어리 · 계정·세션·접근 제어 (과제 7)
-- 01 → 02 → 03 뒤에 실행한다. 여러 번 실행해도 결과가 같다.
-- 소유자 규칙: plans.owner_id 가 자료의 주인이다. null 은 과제 6 공개 화면의 자료.
-- 서버는 자료 함수를 직접 부르지 않고 api_run(로그인한 사람, 함수, 인자) 한 곳만 부른다.

create table if not exists users (
  id            uuid primary key default gen_random_uuid(),
  login_id      text not null unique check (login_id ~ '^[a-z0-9_.@-]{3,64}$'),
  password_hash text not null check (password_hash like '$2%'),   -- bcrypt 결과만 저장된다
  created_at    timestamptz not null default now()
);

-- 세션: 브라우저에는 임의의 값을, DB에는 그 값의 SHA-256만 둔다.
create table if not exists sessions (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  user_id    uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

alter table plans add column if not exists owner_id uuid null references users(id) on delete restrict;
create index if not exists plans_owner_idx on plans (owner_id);

alter table users    enable row level security;
alter table sessions enable row level security;
revoke all on users, sessions from public, anon, authenticated;
grant select, insert, update on users to service_role;
grant select, insert, delete on sessions to service_role;

-- ───────────── 계정 ─────────────

create or replace function auth_create_user(p_login text, p_hash text) returns jsonb
language plpgsql as $$
declare r users;
begin
  insert into users (login_id, password_hash) values (p_login, p_hash) returning * into r;
  return jsonb_build_object('id', r.id, 'login_id', r.login_id);
exception
  when unique_violation then
    raise exception '이미 쓰고 있는 아이디입니다.' using errcode = '55000';
end $$;

-- 로그인 확인용. 해시는 서버 안에서 비교에만 쓰고 응답에 넣지 않는다.
create or replace function auth_find_user(p_login text) returns jsonb
language sql stable as $$
  select (select to_jsonb(u) from users u where u.login_id = p_login)
$$;

create or replace function auth_create_session(p_user uuid, p_token_hash text, p_seconds int) returns jsonb
language plpgsql as $$
begin
  delete from sessions where user_id = p_user and expires_at <= now();
  insert into sessions (token_hash, user_id, expires_at)
  values (p_token_hash, p_user, now() + make_interval(secs => p_seconds));
  return 'true'::jsonb;
end $$;

-- 만료되지 않은 세션의 주인. 없으면 null.
create or replace function auth_session_user(p_token_hash text) returns jsonb
language sql stable as $$
  select (select jsonb_build_object('id', u.id, 'login_id', u.login_id, 'password_hash', u.password_hash,
                                    'expires_at', s.expires_at)
            from sessions s join users u on u.id = s.user_id
           where s.token_hash = p_token_hash and s.expires_at > now())
$$;

create or replace function auth_delete_session(p_token_hash text) returns jsonb
language plpgsql as $$
begin
  delete from sessions where token_hash = p_token_hash;
  return 'true'::jsonb;
end $$;

-- 비밀번호를 바꾸면 이전에 발급한 세션을 모두 없앤다.
create or replace function auth_set_password(p_user uuid, p_hash text) returns jsonb
language plpgsql as $$
begin
  update users set password_hash = p_hash where id = p_user;
  delete from sessions where user_id = p_user;
  return 'true'::jsonb;
end $$;

-- 계정 삭제: 내 자료를 모두 지운 뒤 계정을 지운다(이력 표의 삭제 권한이 필요해 security definer).
create or replace function auth_delete_account(p_user uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if p_user is null then raise exception '계정이 없습니다.' using errcode = 'P0002'; end if;
  delete from work_logs where todo_id in (select t.id from todos t join plans p on p.id = t.plan_id where p.owner_id = p_user);
  delete from todo_completions where todo_id in (select t.id from todos t join plans p on p.id = t.plan_id where p.owner_id = p_user);
  delete from todos where plan_id in (select id from plans where owner_id = p_user);
  update plans set applied_retro_id = null where owner_id = p_user;
  delete from retrospectives where plan_id in (select id from plans where owner_id = p_user);
  delete from plan_revisions where plan_id in (select id from plans where owner_id = p_user);
  delete from plans where owner_id = p_user;
  delete from users where id = p_user;
  return 'true'::jsonb;
end $$;

-- ───────────── 소유자 기준 목록·내보내기 ─────────────

drop function if exists api_list_plans();
create or replace function api_list_plans(p_owner uuid default null) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(x.j order by x.period_start desc, x.created_at desc, x.id), '[]'::jsonb)
  from (
    select p.period_start, p.created_at, p.id,
      (to_jsonb(p) - 'owner_id') || jsonb_build_object(
        'todo_count', (select count(*) from todos t where t.plan_id = p.id and t.deleted_at is null),
        'done_count', (select count(*) from todos t where t.plan_id = p.id and t.deleted_at is null and t.status = 'done')
      ) as j
    from plans p
   where p.owner_id is not distinct from p_owner
  ) x
$$;

drop function if exists api_export();
create or replace function api_export(p_owner uuid default null) returns jsonb
language sql stable as $$
  with p as (select * from plans where owner_id is not distinct from p_owner),
       t as (select * from todos where plan_id in (select id from p))
  select jsonb_build_object(
    'app', 'aleph-diary',
    'schema', 'pds-schema-v2',
    'exported_at', now(),
    'units', jsonb_build_object('minutes', '정수 분', 'date', 'YYYY-MM-DD (시간대 없음)',
                                'timestamp', 'ISO 8601 UTC', 'today', 'Asia/Seoul 날짜'),
    'plans',            coalesce((select jsonb_agg(to_jsonb(x) - 'owner_id' order by x.created_at, x.id) from p x), '[]'::jsonb),
    'plan_revisions',   coalesce((select jsonb_agg(to_jsonb(x) order by x.plan_id, x.version) from plan_revisions x where x.plan_id in (select id from p)), '[]'::jsonb),
    'todos',            coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at, x.id) from t x), '[]'::jsonb),
    'todo_completions', coalesce((select jsonb_agg(to_jsonb(x) - 'idempotency_key' order by x.completed_at, x.id) from todo_completions x where x.todo_id in (select id from t)), '[]'::jsonb),
    'work_logs',        coalesce((select jsonb_agg(to_jsonb(x) order by x.started_at, x.id) from work_logs x where x.todo_id in (select id from t)), '[]'::jsonb),
    'retrospectives',   coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at, x.id) from retrospectives x where x.plan_id in (select id from p)), '[]'::jsonb)
  )
$$;

-- ───────────── 접근 제어 관문 ─────────────

-- 이 계획이 요청한 사람의 것이 아니면 "없음"(404)으로 답한다. 있는지 여부도 알려 주지 않는다.
create or replace function auth_require_plan(p_owner uuid, p_plan uuid, what text) returns void
language plpgsql stable as $$
begin
  if not exists (select 1 from plans where id = p_plan and owner_id is not distinct from p_owner) then
    perform pds_missing(what);
  end if;
end $$;

create or replace function api_run(p_owner uuid, p_fn text, p_args jsonb) returns jsonb
language plpgsql as $$
declare
  a jsonb := coalesce(p_args, '{}'::jsonb);
  body jsonb := coalesce(a -> 'p', '{}'::jsonb);
  v_id uuid;
  result jsonb;
begin
  if p_fn = 'api_list_plans' then return api_list_plans(p_owner); end if;
  if p_fn = 'api_export' then return api_export(p_owner); end if;

  if p_fn = 'api_create_plan' then
    -- 남의 회고를 "반영한 회고"로 붙이지 못하게 한다.
    if jsonb_typeof(body -> 'applied_retro_id') = 'string' and (body ->> 'applied_retro_id') <> '' then
      v_id := pds_uuid(body ->> 'applied_retro_id', '반영할 회고');
      perform auth_require_plan(p_owner, (select plan_id from retrospectives where id = v_id), '반영할 회고');
    end if;
    result := api_create_plan(body);
    update plans set owner_id = p_owner where id = (result ->> 'id')::uuid;
    return result - 'owner_id';
  end if;

  -- 나머지 함수는 모두 대상 계획의 주인을 먼저 확인한다.
  if p_fn in ('api_get_plan', 'api_update_plan') then
    perform auth_require_plan(p_owner, pds_uuid(a ->> 'p_id', '계획'), '계획');
  elsif p_fn in ('api_list_todos', 'api_create_todo', 'api_metrics', 'api_metric_evidence', 'api_create_retro') then
    perform auth_require_plan(p_owner, pds_uuid(a ->> 'p_plan_id', '계획'), '계획');
  elsif p_fn in ('api_get_todo', 'api_update_todo', 'api_delete_todo', 'api_restore_todo', 'api_complete_todo', 'api_uncomplete_todo') then
    v_id := pds_uuid(a ->> 'p_id', '할 일');
    perform auth_require_plan(p_owner, (select plan_id from todos where id = v_id), '할 일');
  elsif p_fn = 'api_create_log' then
    v_id := pds_uuid(a ->> 'p_todo_id', '할 일');
    perform auth_require_plan(p_owner, (select plan_id from todos where id = v_id), '할 일');
  elsif p_fn = 'api_delete_log' then
    v_id := pds_uuid(a ->> 'p_id', '실행 기록');
    perform auth_require_plan(p_owner,
      (select t.plan_id from work_logs w join todos t on t.id = w.todo_id where w.id = v_id), '실행 기록');
  else
    perform pds_missing('기능');
  end if;

  result := case p_fn
    when 'api_get_plan'        then api_get_plan(a ->> 'p_id')
    when 'api_update_plan'     then api_update_plan(a ->> 'p_id', body)
    when 'api_list_todos'      then api_list_todos(a ->> 'p_plan_id', body)
    when 'api_create_todo'     then api_create_todo(a ->> 'p_plan_id', body)
    when 'api_metrics'         then api_metrics(a ->> 'p_plan_id')
    when 'api_metric_evidence' then api_metric_evidence(a ->> 'p_plan_id', a ->> 'p_metric')
    when 'api_create_retro'    then api_create_retro(a ->> 'p_plan_id', body)
    when 'api_get_todo'        then api_get_todo(a ->> 'p_id')
    when 'api_update_todo'     then api_update_todo(a ->> 'p_id', body)
    when 'api_delete_todo'     then api_delete_todo(a ->> 'p_id')
    when 'api_restore_todo'    then api_restore_todo(a ->> 'p_id')
    when 'api_complete_todo'   then api_complete_todo(a ->> 'p_id', a ->> 'p_key')
    when 'api_uncomplete_todo' then api_uncomplete_todo(a ->> 'p_id')
    when 'api_create_log'      then api_create_log(a ->> 'p_todo_id', body)
    when 'api_delete_log'      then api_delete_log(a ->> 'p_id')
  end;

  -- 응답에 주인 번호를 싣지 않는다.
  if p_fn = 'api_get_plan' then
    result := jsonb_set(result, '{plan}', (result -> 'plan') - 'owner_id');
  elsif p_fn = 'api_update_plan' then
    result := result - 'owner_id';
  end if;
  return result;
end $$;

-- ───────────── 과제 6 자료를 내 계정으로 복사 (한 번만, SQL Editor에서 직접) ─────────────

create or replace function auth_copy_public_data(p_login text) returns jsonb
language plpgsql as $$
declare
  v_user uuid;
  pm jsonb := '{}'; tm jsonb := '{}'; rm jsonb := '{}';   -- 옛 번호 → 새 번호
  p plans; t todos; r retrospectives; nid uuid;
begin
  select id into v_user from users where login_id = lower(p_login);
  if v_user is null then raise exception '그 아이디의 계정이 없습니다.'; end if;
  if exists (select 1 from plans where owner_id = v_user) then raise exception '이 계정에는 이미 자료가 있습니다.'; end if;

  for p in select * from plans where owner_id is null order by created_at loop
    nid := gen_random_uuid();
    pm := pm || jsonb_build_object(p.id::text, nid);
    insert into plans (id, title, period_start, period_end, priority, success_criteria, estimated_minutes,
                       version, applied_improvement, created_at, updated_at, owner_id)
    values (nid, p.title, p.period_start, p.period_end, p.priority, p.success_criteria, p.estimated_minutes,
            p.version, p.applied_improvement, p.created_at, p.updated_at, v_user);
    insert into plan_revisions (plan_id, version, title, period_start, period_end, priority, success_criteria,
                                estimated_minutes, applied_improvement, changed_at)
    select nid, version, title, period_start, period_end, priority, success_criteria,
           estimated_minutes, applied_improvement, changed_at
      from plan_revisions where plan_id = p.id;
  end loop;

  for r in select * from retrospectives where pm ? plan_id::text loop
    nid := gen_random_uuid();
    rm := rm || jsonb_build_object(r.id::text, nid);
    insert into retrospectives (id, plan_id, note, improvement, metrics_snapshot, created_at)
    values (nid, (pm ->> r.plan_id::text)::uuid, r.note, r.improvement, r.metrics_snapshot, r.created_at);
  end loop;

  update plans n set applied_retro_id = (rm ->> o.applied_retro_id::text)::uuid
    from plans o
   where o.owner_id is null and o.applied_retro_id is not null and n.id = (pm ->> o.id::text)::uuid;

  for t in select * from todos where pm ? plan_id::text loop
    nid := gen_random_uuid();
    tm := tm || jsonb_build_object(t.id::text, nid);
    insert into todos (id, plan_id, title, due_date, priority, tags, estimated_minutes, status, deleted_at, created_at, updated_at)
    values (nid, (pm ->> t.plan_id::text)::uuid, t.title, t.due_date, t.priority, t.tags, t.estimated_minutes,
            t.status, t.deleted_at, t.created_at, t.updated_at);
  end loop;

  insert into todo_completions (todo_id, idempotency_key, completed_at, undone_at)
  select (tm ->> todo_id::text)::uuid, 'copy-' || gen_random_uuid(), completed_at, undone_at
    from todo_completions where tm ? todo_id::text;

  insert into work_logs (todo_id, started_at, ended_at, actual_minutes, blocker, created_at)
  select (tm ->> todo_id::text)::uuid, started_at, ended_at, actual_minutes, blocker, created_at
    from work_logs where tm ? todo_id::text;

  return jsonb_build_object('plans', (select count(*) from jsonb_object_keys(pm)),
                            'todos', (select count(*) from jsonb_object_keys(tm)),
                            'retros', (select count(*) from jsonb_object_keys(rm)));
end $$;

revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on all functions in schema public to service_role;
revoke execute on function auth_copy_public_data(text) from service_role;
