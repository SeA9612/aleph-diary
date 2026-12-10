-- Plan-Do-See 다이어리 · 서버가 부르는 DB 함수
-- 여러 단계가 한 번에 일어나야 하는 일(계획 수정+이력, 완료+완료 기록)은 함수 하나 = 거래 하나로 처리한다.
-- 오류 코드: 22023 = 입력값 문제(400), P0002 = 찾을 수 없음(404), 55000 = 지금 상태에서 불가(409)

-- ───────────── 공통 도우미 ─────────────

create or replace function pds_bad(msg text) returns void
language plpgsql as $$ begin raise exception '%', msg using errcode = '22023'; end $$;

create or replace function pds_missing(what text) returns void
language plpgsql as $$ begin raise exception '%을(를) 찾을 수 없습니다.', what using errcode = 'P0002'; end $$;

create or replace function pds_conflict(msg text) returns void
language plpgsql as $$ begin raise exception '%', msg using errcode = '55000'; end $$;

-- 서울 기준 오늘 날짜
create or replace function pds_seoul_today() returns date
language sql stable as $$ select (now() at time zone 'Asia/Seoul')::date $$;

create or replace function pds_text(p jsonb, k text, label text, max_len int, required boolean default true)
returns text language plpgsql immutable as $$
declare v text;
begin
  if p is null or not (p ? k) or jsonb_typeof(p -> k) = 'null' then
    if required then perform pds_bad(label || '을(를) 입력하세요.'); end if;
    return null;
  end if;
  if jsonb_typeof(p -> k) <> 'string' then perform pds_bad(label || '은(는) 글자여야 합니다.'); end if;
  v := btrim(p ->> k);
  if v = '' then
    if required then perform pds_bad(label || '을(를) 입력하세요.'); end if;
    return null;
  end if;
  if char_length(v) > max_len then perform pds_bad(label || '은(는) ' || max_len || '자 이하여야 합니다.'); end if;
  return v;
end $$;

create or replace function pds_int(p jsonb, k text, label text, min_v int, max_v int, required boolean default true)
returns int language plpgsql immutable as $$
declare v numeric;
begin
  if p is null or not (p ? k) or jsonb_typeof(p -> k) = 'null' or (p ->> k) = '' then
    if required then perform pds_bad(label || '을(를) 입력하세요.'); end if;
    return null;
  end if;
  begin
    v := (p ->> k)::numeric;
  exception when others then
    perform pds_bad(label || '은(는) 숫자여야 합니다.');
  end;
  if v <> trunc(v) then perform pds_bad(label || '은(는) 정수(분 단위)여야 합니다.'); end if;
  if v < min_v or v > max_v then perform pds_bad(label || '은(는) ' || min_v || '~' || max_v || ' 사이여야 합니다.'); end if;
  return v::int;
end $$;

create or replace function pds_date(p jsonb, k text, label text, required boolean default true)
returns date language plpgsql immutable as $$
declare s text;
begin
  if p is null or not (p ? k) or jsonb_typeof(p -> k) = 'null' or (p ->> k) = '' then
    if required then perform pds_bad(label || '을(를) 입력하세요.'); end if;
    return null;
  end if;
  s := p ->> k;
  if s !~ '^\d{4}-\d{2}-\d{2}$' then perform pds_bad(label || '은(는) YYYY-MM-DD 형식이어야 합니다.'); end if;
  begin
    return s::date;
  exception when others then
    perform pds_bad(label || '이(가) 올바른 날짜가 아닙니다.');
  end;
  return null;
end $$;

-- 시각: 시간대 표시(Z, +09:00)가 있으면 그대로, 없으면 서울 시각으로 해석한다.
create or replace function pds_ts(p jsonb, k text, label text)
returns timestamptz language plpgsql stable as $$
declare s text;
begin
  s := p ->> k;
  if s is null or s = '' then perform pds_bad(label || '을(를) 입력하세요.'); end if;
  if s !~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$' then
    perform pds_bad(label || ' 형식이 올바르지 않습니다.');
  end if;
  begin
    if s ~ '(Z|[+-]\d{2}:?\d{2})$' then
      return s::timestamptz;
    end if;
    return s::timestamp at time zone 'Asia/Seoul';
  exception when others then
    perform pds_bad(label || '이(가) 올바른 시각이 아닙니다.');
  end;
  return null;
end $$;

-- 태그: 배열 또는 "a, b" 글자. 앞뒤 공백 제거, 중복 제거, 최대 10개, 각 20자.
create or replace function pds_tags(p jsonb) returns text[]
language plpgsql immutable as $$
declare raw text[]; t text; outv text[] := '{}';
begin
  if p is null or not (p ? 'tags') or jsonb_typeof(p -> 'tags') = 'null' then return '{}'; end if;
  if jsonb_typeof(p -> 'tags') = 'array' then
    if exists (select 1 from jsonb_array_elements(p -> 'tags') e where jsonb_typeof(e) <> 'string') then
      perform pds_bad('태그는 글자여야 합니다.');
    end if;
    select coalesce(array_agg(x), '{}') into raw from jsonb_array_elements_text(p -> 'tags') x;
  elsif jsonb_typeof(p -> 'tags') = 'string' then
    raw := string_to_array(p ->> 'tags', ',');
  else
    perform pds_bad('태그 형식이 올바르지 않습니다.');
  end if;
  foreach t in array raw loop
    t := btrim(t);
    if t = '' then continue; end if;
    if char_length(t) > 20 then perform pds_bad('태그는 하나에 20자 이하여야 합니다.'); end if;
    if not (t = any(outv)) then outv := outv || t; end if;
  end loop;
  if cardinality(outv) > 10 then perform pds_bad('태그는 10개까지 넣을 수 있습니다.'); end if;
  return outv;
end $$;

create or replace function pds_uuid(s text, what text) returns uuid
language plpgsql immutable as $$
begin
  if s is null or s !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    perform pds_missing(what);
  end if;
  return s::uuid;
end $$;

-- 할 일 한 건 + 계산 값(실제 시간 합, 실행 기록 수, 막힘, 지연)
create or replace function pds_todo_json(t todos, today date) returns jsonb
language sql stable as $$
  select to_jsonb(t) || jsonb_build_object(
    'actual_minutes', coalesce((select sum(w.actual_minutes) from work_logs w where w.todo_id = t.id), 0),
    'log_count',      (select count(*) from work_logs w where w.todo_id = t.id),
    'blocked',        exists (select 1 from work_logs w where w.todo_id = t.id and w.blocker is not null),
    'delayed',        (t.deleted_at is null and t.status = 'open' and t.due_date < today)
  )
$$;

-- ───────────── 계획 ─────────────

create or replace function api_list_plans() returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(x.j order by x.period_start desc, x.created_at desc, x.id), '[]'::jsonb)
  from (
    select p.period_start, p.created_at, p.id,
      to_jsonb(p) || jsonb_build_object(
        'todo_count', (select count(*) from todos t where t.plan_id = p.id and t.deleted_at is null),
        'done_count', (select count(*) from todos t where t.plan_id = p.id and t.deleted_at is null and t.status = 'done')
      ) as j
    from plans p
  ) x
$$;

create or replace function api_create_plan(p jsonb) returns jsonb
language plpgsql as $$
declare
  r plans;
  retro retrospectives;
  v_retro uuid;
  v_impr text;
begin
  if p ? 'applied_retro_id' and jsonb_typeof(p -> 'applied_retro_id') = 'string' and (p ->> 'applied_retro_id') <> '' then
    v_retro := pds_uuid(p ->> 'applied_retro_id', '반영할 회고');
    select * into retro from retrospectives where id = v_retro;
    if not found then perform pds_missing('반영할 회고'); end if;
    v_impr := coalesce(pds_text(p, 'applied_improvement', '반영한 개선점', 200, false), retro.improvement);
  end if;

  insert into plans (title, period_start, period_end, priority, success_criteria, estimated_minutes,
                     applied_retro_id, applied_improvement)
  values (
    pds_text(p, 'title', '계획 이름', 100),
    pds_date(p, 'period_start', '시작일'),
    pds_date(p, 'period_end', '종료일'),
    pds_int(p, 'priority', '우선순위', 1, 3),
    pds_text(p, 'success_criteria', '성공 기준', 500),
    pds_int(p, 'estimated_minutes', '예상 시간(분)', 1, 100000),
    v_retro, v_impr
  ) returning * into r;

  if r.period_start > r.period_end then perform pds_bad('종료일은 시작일과 같거나 뒤여야 합니다.'); end if;

  insert into plan_revisions (plan_id, version, title, period_start, period_end, priority,
                              success_criteria, estimated_minutes, applied_improvement, changed_at)
  values (r.id, 1, r.title, r.period_start, r.period_end, r.priority,
          r.success_criteria, r.estimated_minutes, r.applied_improvement, r.created_at);
  return to_jsonb(r);
exception
  when check_violation then
    perform pds_bad('종료일은 시작일과 같거나 뒤여야 합니다.');
    return null;
end $$;

create or replace function api_get_plan(p_id text) returns jsonb
language plpgsql stable as $$
declare r plans; v_id uuid; applied jsonb;
begin
  v_id := pds_uuid(p_id, '계획');
  select * into r from plans where id = v_id;
  if not found then perform pds_missing('계획'); end if;

  if r.applied_retro_id is not null then
    select jsonb_build_object('retro_id', re.id, 'improvement', re.improvement,
                              'from_plan_id', pl.id, 'from_plan_title', pl.title)
      into applied
      from retrospectives re join plans pl on pl.id = re.plan_id
     where re.id = r.applied_retro_id;
  end if;

  return jsonb_build_object(
    'plan', to_jsonb(r),
    'applied_from', applied,
    'revisions', coalesce((select jsonb_agg(to_jsonb(v) order by v.version)
                             from plan_revisions v where v.plan_id = r.id), '[]'::jsonb),
    'retros', coalesce((select jsonb_agg(to_jsonb(re) order by re.created_at desc, re.id)
                          from retrospectives re where re.plan_id = r.id), '[]'::jsonb),
    'next_plans', coalesce((select jsonb_agg(jsonb_build_object('id', np.id, 'title', np.title,
                                                               'applied_improvement', np.applied_improvement)
                                             order by np.created_at)
                              from plans np join retrospectives re on re.id = np.applied_retro_id
                             where re.plan_id = r.id), '[]'::jsonb)
  );
end $$;

-- 계획 수정: 현재 값을 바꾸고 새 판을 이력에 추가한다. 바뀐 것이 없으면 판을 늘리지 않는다.
create or replace function api_update_plan(p_id text, p jsonb) returns jsonb
language plpgsql as $$
declare
  old plans; r plans; v_id uuid;
  n_title text; n_start date; n_end date; n_pri smallint; n_crit text; n_est int;
begin
  v_id := pds_uuid(p_id, '계획');
  select * into old from plans where id = v_id for update;
  if not found then perform pds_missing('계획'); end if;

  n_title := case when p ? 'title' then pds_text(p, 'title', '계획 이름', 100) else old.title end;
  n_start := case when p ? 'period_start' then pds_date(p, 'period_start', '시작일') else old.period_start end;
  n_end   := case when p ? 'period_end' then pds_date(p, 'period_end', '종료일') else old.period_end end;
  n_pri   := case when p ? 'priority' then pds_int(p, 'priority', '우선순위', 1, 3) else old.priority end;
  n_crit  := case when p ? 'success_criteria' then pds_text(p, 'success_criteria', '성공 기준', 500) else old.success_criteria end;
  n_est   := case when p ? 'estimated_minutes' then pds_int(p, 'estimated_minutes', '예상 시간(분)', 1, 100000) else old.estimated_minutes end;

  if n_start > n_end then perform pds_bad('종료일은 시작일과 같거나 뒤여야 합니다.'); end if;

  if (n_title, n_start, n_end, n_pri, n_crit, n_est)
     is not distinct from (old.title, old.period_start, old.period_end, old.priority, old.success_criteria, old.estimated_minutes) then
    return to_jsonb(old) || jsonb_build_object('unchanged', true);
  end if;

  update plans set title = n_title, period_start = n_start, period_end = n_end, priority = n_pri,
                   success_criteria = n_crit, estimated_minutes = n_est,
                   version = old.version + 1, updated_at = now()
   where id = v_id returning * into r;

  insert into plan_revisions (plan_id, version, title, period_start, period_end, priority,
                              success_criteria, estimated_minutes, applied_improvement, changed_at)
  values (r.id, r.version, r.title, r.period_start, r.period_end, r.priority,
          r.success_criteria, r.estimated_minutes, r.applied_improvement, r.updated_at);
  return to_jsonb(r);
end $$;

-- ───────────── 할 일 ─────────────

-- 검색·필터·정렬. 정렬은 서버에서, 값이 같으면 만든 시각 → ID 순으로 항상 같은 결과.
create or replace function api_list_todos(p_plan_id text, p jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable as $$
declare
  v_plan uuid; today date := pds_seoul_today();
  q text; f_status text; f_view text; f_pri int; f_tag text; f_from date; f_to date;
  s text; o text; items jsonb; s_label text;
begin
  v_plan := pds_uuid(p_plan_id, '계획');
  if not exists (select 1 from plans where id = v_plan) then perform pds_missing('계획'); end if;
  p := coalesce(p, '{}'::jsonb);

  q        := nullif(btrim(coalesce(p ->> 'q', '')), '');
  f_status := coalesce(nullif(p ->> 'status', ''), 'all');
  f_view   := coalesce(nullif(p ->> 'view', ''), 'all');
  f_pri    := pds_int(p, 'priority', '우선순위', 1, 3, false);
  f_tag    := nullif(btrim(coalesce(p ->> 'tag', '')), '');
  f_from   := pds_date(p, 'due_from', '마감일 시작', false);
  f_to     := pds_date(p, 'due_to', '마감일 끝', false);
  s        := coalesce(nullif(p ->> 'sort', ''), 'due_date');
  o        := coalesce(nullif(p ->> 'order', ''), 'asc');

  if q is not null and char_length(q) > 100 then perform pds_bad('검색어는 100자 이하여야 합니다.'); end if;
  if f_status not in ('all', 'open', 'done') then perform pds_bad('상태 필터가 올바르지 않습니다.'); end if;
  if f_view not in ('all', 'done', 'open', 'delayed', 'blocked', 'logged') then perform pds_bad('보기 필터가 올바르지 않습니다.'); end if;
  if s not in ('due_date', 'priority', 'created_at', 'updated_at', 'title', 'estimated_minutes') then perform pds_bad('정렬 기준이 올바르지 않습니다.'); end if;
  if o not in ('asc', 'desc') then perform pds_bad('정렬 방향이 올바르지 않습니다.'); end if;

  s_label := (case s when 'due_date' then '마감일' when 'priority' then '우선순위' when 'created_at' then '만든 시각'
                     when 'updated_at' then '고친 시각' when 'title' then '제목' else '예상 시간' end)
             || ' ' || (case o when 'asc' then '오름차순' else '내림차순' end)
             || ' → 만든 시각 오름차순 → ID 오름차순';

  select coalesce(jsonb_agg(pds_todo_json(x.tr, today) order by x.ord), '[]'::jsonb) into items
  from (
    select t as tr, row_number() over (order by
        case when s = 'due_date'          and o = 'asc'  then t.due_date end asc,
        case when s = 'due_date'          and o = 'desc' then t.due_date end desc,
        case when s = 'priority'          and o = 'asc'  then t.priority end asc,
        case when s = 'priority'          and o = 'desc' then t.priority end desc,
        case when s = 'created_at'        and o = 'asc'  then t.created_at end asc,
        case when s = 'created_at'        and o = 'desc' then t.created_at end desc,
        case when s = 'updated_at'        and o = 'asc'  then t.updated_at end asc,
        case when s = 'updated_at'        and o = 'desc' then t.updated_at end desc,
        case when s = 'title'             and o = 'asc'  then lower(t.title) end asc,
        case when s = 'title'             and o = 'desc' then lower(t.title) end desc,
        case when s = 'estimated_minutes' and o = 'asc'  then t.estimated_minutes end asc,
        case when s = 'estimated_minutes' and o = 'desc' then t.estimated_minutes end desc,
        t.created_at asc, t.id asc) as ord
    from todos t
    where t.plan_id = v_plan
      and t.deleted_at is null
      and (q is null
           or position(lower(q) in lower(t.title)) > 0
           or exists (select 1 from unnest(t.tags) tg where position(lower(q) in lower(tg)) > 0))
      and (f_status = 'all' or t.status = f_status)
      and (f_pri is null or t.priority = f_pri)
      and (f_tag is null or exists (select 1 from unnest(t.tags) tg where lower(tg) = lower(f_tag)))
      and (f_from is null or t.due_date >= f_from)
      and (f_to is null or t.due_date <= f_to)
      and (f_view = 'all'
           or (f_view = 'done' and t.status = 'done')
           or (f_view = 'open' and t.status = 'open')
           or (f_view = 'delayed' and t.status = 'open' and t.due_date < today)
           or (f_view = 'blocked' and exists (select 1 from work_logs w where w.todo_id = t.id and w.blocker is not null))
           or (f_view = 'logged' and exists (select 1 from work_logs w where w.todo_id = t.id)))
  ) x;

  return jsonb_build_object(
    'today', today,
    'sort', jsonb_build_object('key', s, 'order', o, 'label', s_label),
    'items', items
  );
end $$;

create or replace function api_create_todo(p_plan_id text, p jsonb) returns jsonb
language plpgsql as $$
declare v_plan uuid; r todos;
begin
  v_plan := pds_uuid(p_plan_id, '계획');
  if not exists (select 1 from plans where id = v_plan) then perform pds_missing('계획'); end if;
  insert into todos (plan_id, title, due_date, priority, tags, estimated_minutes)
  values (v_plan,
          pds_text(p, 'title', '할 일', 200),
          pds_date(p, 'due_date', '마감일'),
          pds_int(p, 'priority', '우선순위', 1, 3),
          pds_tags(p),
          pds_int(p, 'estimated_minutes', '예상 시간(분)', 0, 100000))
  returning * into r;
  return pds_todo_json(r, pds_seoul_today());
end $$;

create or replace function api_get_todo(p_id text) returns jsonb
language plpgsql stable as $$
declare v_id uuid; r todos; pl plans;
begin
  v_id := pds_uuid(p_id, '할 일');
  select * into r from todos where id = v_id;
  if not found then perform pds_missing('할 일'); end if;
  select * into pl from plans where id = r.plan_id;
  return jsonb_build_object(
    'todo', pds_todo_json(r, pds_seoul_today()),
    'plan', jsonb_build_object('id', pl.id, 'title', pl.title),
    'logs', coalesce((select jsonb_agg(to_jsonb(w) order by w.started_at, w.id)
                        from work_logs w where w.todo_id = r.id), '[]'::jsonb),
    'completions', coalesce((select jsonb_agg(to_jsonb(c) - 'idempotency_key' order by c.completed_at, c.id)
                               from todo_completions c where c.todo_id = r.id), '[]'::jsonb)
  );
end $$;

create or replace function api_update_todo(p_id text, p jsonb) returns jsonb
language plpgsql as $$
declare v_id uuid; old todos; r todos;
begin
  v_id := pds_uuid(p_id, '할 일');
  select * into old from todos where id = v_id for update;
  if not found then perform pds_missing('할 일'); end if;
  if old.deleted_at is not null then perform pds_conflict('삭제한 할 일은 되살린 뒤 고칠 수 있습니다.'); end if;

  update todos set
    title             = case when p ? 'title' then pds_text(p, 'title', '할 일', 200) else old.title end,
    due_date          = case when p ? 'due_date' then pds_date(p, 'due_date', '마감일') else old.due_date end,
    priority          = case when p ? 'priority' then pds_int(p, 'priority', '우선순위', 1, 3) else old.priority end,
    tags              = case when p ? 'tags' then pds_tags(p) else old.tags end,
    estimated_minutes = case when p ? 'estimated_minutes' then pds_int(p, 'estimated_minutes', '예상 시간(분)', 0, 100000) else old.estimated_minutes end,
    updated_at        = now()
  where id = v_id returning * into r;
  return pds_todo_json(r, pds_seoul_today());
end $$;

-- 삭제는 표시만 한다(근거 기록이 끊기지 않게). 목록·집계에서는 빠진다.
create or replace function api_delete_todo(p_id text) returns jsonb
language plpgsql as $$
declare v_id uuid; r todos;
begin
  v_id := pds_uuid(p_id, '할 일');
  update todos set deleted_at = coalesce(deleted_at, now()), updated_at = now()
   where id = v_id returning * into r;
  if not found then perform pds_missing('할 일'); end if;
  return pds_todo_json(r, pds_seoul_today());
end $$;

create or replace function api_restore_todo(p_id text) returns jsonb
language plpgsql as $$
declare v_id uuid; r todos;
begin
  v_id := pds_uuid(p_id, '할 일');
  update todos set deleted_at = null, updated_at = now()
   where id = v_id returning * into r;
  if not found then perform pds_missing('할 일'); end if;
  return pds_todo_json(r, pds_seoul_today());
end $$;

-- 완료: 같은 멱등성 키로 다시 오거나 이미 완료 상태면 아무것도 늘리지 않고 같은 결과를 돌려준다.
create or replace function api_complete_todo(p_id text, p_key text) returns jsonb
language plpgsql as $$
declare v_id uuid; r todos; c todo_completions;
begin
  v_id := pds_uuid(p_id, '할 일');
  if p_key is null or char_length(p_key) not between 8 and 100 or p_key !~ '^[A-Za-z0-9_-]+$' then
    perform pds_bad('완료 요청 식별 키(Idempotency-Key)가 올바르지 않습니다.');
  end if;

  select * into r from todos where id = v_id for update;   -- 같은 할 일에 대한 요청은 줄 세운다
  if not found then perform pds_missing('할 일'); end if;
  if r.deleted_at is not null then perform pds_conflict('삭제한 할 일은 완료할 수 없습니다.'); end if;

  select * into c from todo_completions where idempotency_key = p_key;
  if found then
    if c.todo_id <> v_id then perform pds_bad('다른 할 일에 쓴 식별 키입니다.'); end if;
    return jsonb_build_object('todo', pds_todo_json(r, pds_seoul_today()),
                              'completion', to_jsonb(c) - 'idempotency_key', 'duplicate', true);
  end if;

  if r.status = 'done' then
    select * into c from todo_completions where todo_id = v_id and undone_at is null;
    return jsonb_build_object('todo', pds_todo_json(r, pds_seoul_today()),
                              'completion', to_jsonb(c) - 'idempotency_key', 'duplicate', true);
  end if;

  insert into todo_completions (todo_id, idempotency_key) values (v_id, p_key) returning * into c;
  update todos set status = 'done', updated_at = now() where id = v_id returning * into r;
  return jsonb_build_object('todo', pds_todo_json(r, pds_seoul_today()),
                            'completion', to_jsonb(c) - 'idempotency_key', 'duplicate', false);
end $$;

-- 완료 취소: 살아 있는 완료 기록에 취소 시각을 남기고 진행 중으로 되돌린다(기록은 지우지 않음).
create or replace function api_uncomplete_todo(p_id text) returns jsonb
language plpgsql as $$
declare v_id uuid; r todos;
begin
  v_id := pds_uuid(p_id, '할 일');
  select * into r from todos where id = v_id for update;
  if not found then perform pds_missing('할 일'); end if;
  if r.deleted_at is not null then perform pds_conflict('삭제한 할 일은 바꿀 수 없습니다.'); end if;
  if r.status = 'open' then
    return jsonb_build_object('todo', pds_todo_json(r, pds_seoul_today()), 'changed', false);
  end if;
  update todo_completions set undone_at = now() where todo_id = v_id and undone_at is null;
  update todos set status = 'open', updated_at = now() where id = v_id returning * into r;
  return jsonb_build_object('todo', pds_todo_json(r, pds_seoul_today()), 'changed', true);
end $$;

-- ───────────── 실행 기록 ─────────────

-- 실행 기록은 work_logs에만 쓴다. 계획·할 일의 예상 값은 건드리지 않는다.
create or replace function api_create_log(p_todo_id text, p jsonb) returns jsonb
language plpgsql as $$
declare v_id uuid; t todos; v_start timestamptz; v_end timestamptz; v_span int; v_min int; r work_logs;
begin
  v_id := pds_uuid(p_todo_id, '할 일');
  select * into t from todos where id = v_id;
  if not found then perform pds_missing('할 일'); end if;
  if t.deleted_at is not null then perform pds_conflict('삭제한 할 일에는 실행 기록을 남길 수 없습니다.'); end if;

  v_start := pds_ts(p, 'started_at', '시작 시각');
  v_end   := pds_ts(p, 'ended_at', '종료 시각');
  if v_end <= v_start then perform pds_bad('종료 시각은 시작 시각보다 뒤여야 합니다.'); end if;
  v_span := ceil(extract(epoch from (v_end - v_start)) / 60)::int;
  if v_span > 1440 then perform pds_bad('실행 기록 한 건은 24시간(1440분)을 넘을 수 없습니다.'); end if;

  v_min := pds_int(p, 'actual_minutes', '실제 소요 시간(분)', 1, 1440, false);
  if v_min is null then v_min := greatest(1, round(extract(epoch from (v_end - v_start)) / 60)::int); end if;
  if v_min > v_span then perform pds_bad('실제 소요 시간은 시작~종료 사이 시간(' || v_span || '분)보다 길 수 없습니다.'); end if;

  insert into work_logs (todo_id, started_at, ended_at, actual_minutes, blocker)
  values (v_id, v_start, v_end, v_min, pds_text(p, 'blocker', '막힘 사유', 500, false))
  returning * into r;
  return to_jsonb(r);
end $$;

create or replace function api_delete_log(p_id text) returns jsonb
language plpgsql as $$
declare v_id uuid; r work_logs;
begin
  v_id := pds_uuid(p_id, '실행 기록');
  delete from work_logs where id = v_id returning * into r;
  if not found then perform pds_missing('실행 기록'); end if;
  return to_jsonb(r);
end $$;

-- ───────────── 회고 집계 ─────────────

-- 집계와 근거를 한 곳에서 계산해 값과 근거 목록이 항상 일치하게 한다.
create or replace function pds_metrics(v_plan uuid, today date) returns jsonb
language sql stable as $$
  with t as (
    select * from todos where plan_id = v_plan and deleted_at is null
  ), lg as (
    select w.* from work_logs w join t on t.id = w.todo_id
  )
  select jsonb_build_object(
    'today',             today,
    'plan_count',        (select count(*) from t),
    'done_count',        (select count(*) from t where status = 'done'),
    'delayed_count',     (select count(*) from t where status = 'open' and due_date < today),
    'blocked_count',     (select count(distinct todo_id) from lg where blocker is not null),
    'estimated_minutes', coalesce((select sum(estimated_minutes) from t), 0),
    'actual_minutes',    coalesce((select sum(actual_minutes) from lg), 0),
    'diff_minutes',      coalesce((select sum(actual_minutes) from lg), 0) - coalesce((select sum(estimated_minutes) from t), 0),
    'log_count',         (select count(*) from lg)
  )
$$;

create or replace function api_metrics(p_plan_id text) returns jsonb
language plpgsql stable as $$
declare v_plan uuid;
begin
  v_plan := pds_uuid(p_plan_id, '계획');
  if not exists (select 1 from plans where id = v_plan) then perform pds_missing('계획'); end if;
  return pds_metrics(v_plan, pds_seoul_today());
end $$;

-- 집계 값 하나의 근거 기록
create or replace function pds_evidence(v_plan uuid, metric text, today date) returns jsonb
language plpgsql stable as $$
declare m jsonb; todos_j jsonb; logs_j jsonb; rule text; label text;
begin
  m := pds_metrics(v_plan, today);
  if metric not in ('plan_count', 'done_count', 'delayed_count', 'blocked_count',
                    'estimated_minutes', 'actual_minutes', 'diff_minutes') then
    perform pds_missing('집계 항목');
  end if;

  label := case metric
    when 'plan_count' then '계획 수' when 'done_count' then '완료 수' when 'delayed_count' then '지연 수'
    when 'blocked_count' then '막힘 수' when 'estimated_minutes' then '예상 시간'
    when 'actual_minutes' then '실제 시간' else '차이(실제 − 예상)' end;
  rule := case metric
    when 'plan_count' then '이 계획에 속한 할 일 가운데 삭제하지 않은 할 일 수'
    when 'done_count' then '그중 지금 완료 상태인 할 일 수'
    when 'delayed_count' then '완료하지 않았고 마감일이 서울 기준 오늘(' || today || ')보다 앞선 할 일 수. 완료한 할 일은 넣지 않음'
    when 'blocked_count' then '막힘 사유가 하나 이상 기록된 할 일 수'
    when 'estimated_minutes' then '대상 할 일의 예상 시간 합계(분)'
    when 'actual_minutes' then '대상 할 일의 실행 기록 실제 소요 시간 합계(분)'
    else '실제 시간 합계 − 예상 시간 합계(분). 대상이 없으면 0' end;

  select coalesce(jsonb_agg(pds_todo_json(t, today) order by t.due_date, t.created_at, t.id), '[]'::jsonb)
    into todos_j
    from todos t
   where t.plan_id = v_plan and t.deleted_at is null
     and (metric in ('plan_count', 'estimated_minutes', 'diff_minutes')
          or (metric = 'done_count' and t.status = 'done')
          or (metric = 'delayed_count' and t.status = 'open' and t.due_date < today)
          or (metric = 'blocked_count' and exists (select 1 from work_logs w where w.todo_id = t.id and w.blocker is not null))
          or (metric = 'actual_minutes' and exists (select 1 from work_logs w where w.todo_id = t.id)));

  select coalesce(jsonb_agg(to_jsonb(w) || jsonb_build_object('todo_title', t.title)
                            order by w.started_at, w.id), '[]'::jsonb)
    into logs_j
    from work_logs w join todos t on t.id = w.todo_id
   where t.plan_id = v_plan and t.deleted_at is null
     and (metric in ('actual_minutes', 'diff_minutes')
          or (metric = 'blocked_count' and w.blocker is not null));

  return jsonb_build_object('metric', metric, 'label', label, 'rule', rule,
                            'value', m -> metric, 'metrics', m,
                            'todos', todos_j, 'logs', logs_j);
end $$;

create or replace function api_metric_evidence(p_plan_id text, p_metric text) returns jsonb
language plpgsql stable as $$
declare v_plan uuid; pl plans;
begin
  v_plan := pds_uuid(p_plan_id, '계획');
  select * into pl from plans where id = v_plan;
  if not found then perform pds_missing('계획'); end if;
  return pds_evidence(v_plan, p_metric, pds_seoul_today())
         || jsonb_build_object('plan', jsonb_build_object('id', pl.id, 'title', pl.title));
end $$;

-- ───────────── 회고 ─────────────

create or replace function api_create_retro(p_plan_id text, p jsonb) returns jsonb
language plpgsql as $$
declare v_plan uuid; r retrospectives;
begin
  v_plan := pds_uuid(p_plan_id, '계획');
  if not exists (select 1 from plans where id = v_plan) then perform pds_missing('계획'); end if;
  insert into retrospectives (plan_id, note, improvement, metrics_snapshot)
  values (v_plan,
          pds_text(p, 'note', '회고 내용', 2000),
          pds_text(p, 'improvement', '다음 계획에 반영할 개선점', 200),
          pds_metrics(v_plan, pds_seoul_today()))
  returning * into r;
  return to_jsonb(r);
end $$;

-- ───────────── 내보내기 ─────────────

create or replace function api_export() returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'app', 'aleph-diary',
    'schema', 'pds-schema-v2',
    'exported_at', now(),
    'units', jsonb_build_object('minutes', '정수 분', 'date', 'YYYY-MM-DD (시간대 없음)',
                                'timestamp', 'ISO 8601 UTC', 'today', 'Asia/Seoul 날짜'),
    'plans',            coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at, x.id) from plans x), '[]'::jsonb),
    'plan_revisions',   coalesce((select jsonb_agg(to_jsonb(x) order by x.plan_id, x.version) from plan_revisions x), '[]'::jsonb),
    'todos',            coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at, x.id) from todos x), '[]'::jsonb),
    'todo_completions', coalesce((select jsonb_agg(to_jsonb(x) - 'idempotency_key' order by x.completed_at, x.id) from todo_completions x), '[]'::jsonb),
    'work_logs',        coalesce((select jsonb_agg(to_jsonb(x) order by x.started_at, x.id) from work_logs x), '[]'::jsonb),
    'retrospectives',   coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at, x.id) from retrospectives x), '[]'::jsonb)
  )
$$;
