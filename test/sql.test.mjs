// DB 함수 시험: 통과 기준(T06-Cxx)을 실제 SQL로 확인한다.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers/db.mjs';

let h;
const PLAN = {
  title: '발로란트 에임 연습',
  period_start: '2026-12-01',
  period_end: '2026-12-14',
  priority: 1,
  success_criteria: '에임 연습장 평균 점수 10% 올리기',
  estimated_minutes: 600,
};

before(async () => { h = await freshDb(); });

async function newPlan(extra = {}) {
  return h.call('api_create_plan', { ...PLAN, ...extra });
}
async function newTodo(planId, extra = {}) {
  return h.call('api_create_todo', planId, {
    title: '에임 연습장 30분', due_date: '2026-12-05', priority: 2,
    tags: ['에임'], estimated_minutes: 30, ...extra,
  });
}

test('C04~C07 계획에 기간·우선순위·성공 기준·예상 시간이 저장된다', async () => {
  const p = await newPlan();
  const got = (await h.call('api_get_plan', p.id)).plan;
  assert.equal(got.period_start, '2026-12-01');
  assert.equal(got.period_end, '2026-12-14');
  assert.equal(got.priority, 1);
  assert.equal(got.success_criteria, PLAN.success_criteria);
  assert.equal(got.estimated_minutes, 600);
});

test('C08 계획을 고쳐도 처음 계획(1판)이 그대로 남고 ID는 유지된다', async () => {
  const p = await newPlan();
  const u = await h.call('api_update_plan', p.id, { estimated_minutes: 720, title: '에임 연습 (수정)' });
  assert.equal(u.id, p.id);
  assert.equal(u.version, 2);
  const again = await h.call('api_update_plan', p.id, { estimated_minutes: 720 });
  assert.equal(again.unchanged, true, '바뀐 게 없으면 판을 늘리지 않는다');
  const full = await h.call('api_get_plan', p.id);
  assert.equal(full.revisions.length, 2);
  assert.equal(full.revisions[0].version, 1);
  assert.equal(full.revisions[0].title, PLAN.title);
  assert.equal(full.revisions[0].estimated_minutes, 600);
  assert.equal(full.revisions[1].estimated_minutes, 720);
  assert.equal(full.plan.title, '에임 연습 (수정)');
});

test('이력 표는 서버 역할로도 고치거나 지울 수 없다', async () => {
  const p = await newPlan();
  await h.db.exec('set role service_role');
  try {
    await assert.rejects(h.db.query(`update plan_revisions set title = 'x' where plan_id = $1`, [p.id]));
    await assert.rejects(h.db.query(`delete from plan_revisions where plan_id = $1`, [p.id]));
    await assert.rejects(h.db.query(`delete from todo_completions`));
  } finally {
    await h.db.exec('reset role');
  }
});

test('브라우저 역할(anon)은 표와 함수에 직접 접근하지 못한다', async () => {
  await h.db.exec('set role anon');
  try {
    await assert.rejects(h.db.query('select * from plans'));
    await assert.rejects(h.db.query('select api_export()'));
  } finally {
    await h.db.exec('reset role');
  }
});

test('잘못된 계획 입력은 한국어 메시지로 거절된다', async () => {
  let e = await h.fails('api_create_plan', { ...PLAN, period_end: '2026-11-01' });
  assert.match(e.message, /종료일/);
  e = await h.fails('api_create_plan', { ...PLAN, priority: 7 });
  assert.match(e.message, /우선순위/);
  e = await h.fails('api_create_plan', { ...PLAN, estimated_minutes: 1.5 });
  assert.match(e.message, /정수/);
  e = await h.fails('api_create_plan', { ...PLAN, period_start: '2026-02-30' });
  assert.match(e.message, /날짜/);
  e = await h.fails('api_get_plan', 'not-a-uuid');
  assert.equal(e.code, 'P0002');
});

test('C09~C17 할 일 만들기·고치기·완료·완료 취소·삭제와 저장 값', async () => {
  const p = await newPlan();
  const t = await newTodo(p.id, { tags: ['에임', ' 루틴 ', '에임'] });
  assert.equal(t.due_date, '2026-12-05');
  assert.equal(t.priority, 2);
  assert.deepEqual(t.tags, ['에임', '루틴']);
  assert.equal(t.estimated_minutes, 30);
  assert.equal(t.status, 'open');

  const u = await h.call('api_update_todo', t.id, { title: '에임 연습장 40분', estimated_minutes: 40, tags: '에임, 트래킹' });
  assert.equal(u.title, '에임 연습장 40분');
  assert.deepEqual(u.tags, ['에임', '트래킹']);

  const c = await h.call('api_complete_todo', t.id, 'key-aaaaaaaa');
  assert.equal(c.todo.status, 'done');
  const un = await h.call('api_uncomplete_todo', t.id);
  assert.equal(un.todo.status, 'open');
  assert.equal(un.changed, true);

  const d = await h.call('api_delete_todo', t.id);
  assert.ok(d.deleted_at);
  const list = await h.call('api_list_todos', p.id, {});
  assert.equal(list.items.length, 0, '삭제한 할 일은 목록에서 빠진다');
  const e = await h.fails('api_update_todo', t.id, { title: 'x' });
  assert.equal(e.code, '55000');
  await h.call('api_restore_todo', t.id);
  assert.equal((await h.call('api_list_todos', p.id, {})).items.length, 1);
});

test('C18~C20 검색·필터·정렬(보조 정렬로 항상 같은 순서)', async () => {
  const p = await newPlan();
  await newTodo(p.id, { title: '트래킹 연습', due_date: '2026-12-03', priority: 1, tags: ['트래킹'] });
  await newTodo(p.id, { title: '플릭 연습', due_date: '2026-12-03', priority: 3, tags: ['플릭'] });
  await newTodo(p.id, { title: '데스매치 3판', due_date: '2026-12-01', priority: 2, tags: ['실전'] });
  await newTodo(p.id, { title: '리플레이 보기', due_date: '2026-12-09', priority: 1, tags: ['분석', '실전'] });

  const s1 = await h.call('api_list_todos', p.id, { q: '연습' });
  assert.deepEqual(s1.items.map((t) => t.title).sort(), ['트래킹 연습', '플릭 연습']);
  const s2 = await h.call('api_list_todos', p.id, { q: '실전' });
  assert.equal(s2.items.length, 2, '태그로도 찾는다');

  const f = await h.call('api_list_todos', p.id, { priority: 1 });
  assert.equal(f.items.length, 2);
  const ft = await h.call('api_list_todos', p.id, { tag: '실전', due_to: '2026-12-05' });
  assert.deepEqual(ft.items.map((t) => t.title), ['데스매치 3판']);

  const sorted = await h.call('api_list_todos', p.id, { sort: 'due_date', order: 'asc' });
  assert.deepEqual(sorted.items.map((t) => t.title), ['데스매치 3판', '트래킹 연습', '플릭 연습', '리플레이 보기']);
  assert.match(sorted.sort.label, /마감일 오름차순 → 만든 시각 오름차순 → ID/);
  for (let i = 0; i < 5; i++) {
    const again = await h.call('api_list_todos', p.id, { sort: 'due_date', order: 'asc' });
    assert.deepEqual(again.items.map((t) => t.id), sorted.items.map((t) => t.id));
  }
  const pri = await h.call('api_list_todos', p.id, { sort: 'priority', order: 'desc' });
  assert.deepEqual(pri.items.map((t) => t.priority), [3, 2, 1, 1]);

  await assert.rejects(h.call('api_list_todos', p.id, { sort: 'id; drop table todos' }), /정렬 기준/);
});

test('C21·C22 완료를 두 번 눌러도(같은 키·다른 키·동시) 완료 기록 1건, 완료 수 +1', async () => {
  const p = await newPlan();
  const t = await newTodo(p.id);
  const before = await h.call('api_metrics', p.id);

  const a = await h.call('api_complete_todo', t.id, 'double-click-1');
  const b = await h.call('api_complete_todo', t.id, 'double-click-1');
  const c = await h.call('api_complete_todo', t.id, 'another-key-2');
  assert.equal(a.duplicate, false);
  assert.equal(b.duplicate, true);
  assert.equal(c.duplicate, true);
  assert.equal(a.completion.id, b.completion.id);

  const n = await h.db.query('select count(*)::int n from todo_completions where todo_id = $1', [t.id]);
  assert.equal(n.rows[0].n, 1);
  const after = await h.call('api_metrics', p.id);
  assert.equal(after.done_count - before.done_count, 1);

  // 동시에 두 번
  const t2 = await newTodo(p.id);
  await Promise.all([
    h.call('api_complete_todo', t2.id, 'same-time-1'),
    h.call('api_complete_todo', t2.id, 'same-time-1'),
  ]);
  const n2 = await h.db.query('select count(*)::int n from todo_completions where todo_id = $1', [t2.id]);
  assert.equal(n2.rows[0].n, 1);

  // DB 제약: 살아 있는 완료 기록을 직접 두 번 넣으려 해도 막힌다
  await assert.rejects(h.db.query(
    `insert into todo_completions (todo_id, idempotency_key) values ($1, 'direct-insert-x')`, [t2.id]));
  // 응답에 식별 키는 나가지 않는다
  assert.equal(a.completion.idempotency_key, undefined);
});

test('완료 취소 뒤 다시 완료하면 새 기록이 생기고 살아 있는 기록은 1건', async () => {
  const p = await newPlan();
  const t = await newTodo(p.id);
  await h.call('api_complete_todo', t.id, 'cycle-key-1');
  await h.call('api_uncomplete_todo', t.id);
  await h.call('api_complete_todo', t.id, 'cycle-key-2');
  const detail = await h.call('api_get_todo', t.id);
  assert.equal(detail.completions.length, 2);
  assert.equal(detail.completions.filter((c) => c.undone_at === null).length, 1);
});

test('C23~C27 실행 기록은 시각·소요 시간·막힘 사유를 저장하고 계획 값을 덮어쓰지 않는다', async () => {
  const p = await newPlan();
  const t = await newTodo(p.id, { estimated_minutes: 30 });
  const planBefore = (await h.call('api_get_plan', p.id)).plan;

  const log = await h.call('api_create_log', t.id, {
    started_at: '2026-12-05T21:00', ended_at: '2026-12-05T21:50', actual_minutes: 45,
    blocker: '마우스 감도가 바뀌어 적응에 시간 걸림',
  });
  assert.equal(new Date(log.started_at).toISOString(), '2026-12-05T12:00:00.000Z', '시간대 없는 입력은 서울 시각');
  assert.equal(new Date(log.ended_at).toISOString(), '2026-12-05T12:50:00.000Z');
  assert.equal(log.actual_minutes, 45);
  assert.equal(log.blocker, '마우스 감도가 바뀌어 적응에 시간 걸림');

  const auto = await h.call('api_create_log', t.id, { started_at: '2026-12-06T12:00:00Z', ended_at: '2026-12-06T12:20:00Z' });
  assert.equal(auto.actual_minutes, 20, '소요 시간을 비우면 시작~종료로 계산');
  assert.equal(auto.blocker, null);

  const planAfter = (await h.call('api_get_plan', p.id)).plan;
  assert.deepEqual(planAfter, planBefore);
  const todoAfter = (await h.call('api_get_todo', t.id)).todo;
  assert.equal(todoAfter.estimated_minutes, 30);
  assert.equal(todoAfter.actual_minutes, 65);

  let e = await h.fails('api_create_log', t.id, { started_at: '2026-12-05T21:00', ended_at: '2026-12-05T20:00' });
  assert.match(e.message, /종료 시각/);
  e = await h.fails('api_create_log', t.id, { started_at: '2026-12-05T21:00', ended_at: '2026-12-05T21:10', actual_minutes: 30 });
  assert.match(e.message, /길 수 없습니다/);
});

test('C28~C32 회고 집계가 규칙대로 계산되고, C83 근거 목록이 값과 일치한다', async () => {
  const p = await newPlan();
  const today = '2026-12-10';
  const a = await newTodo(p.id, { title: 'A 완료', due_date: '2026-12-01', estimated_minutes: 30 });
  const b = await newTodo(p.id, { title: 'B 지연', due_date: '2026-12-09', estimated_minutes: 60 });
  const c = await newTodo(p.id, { title: 'C 오늘 마감', due_date: '2026-12-10', estimated_minutes: 20 });
  const d = await newTodo(p.id, { title: 'D 삭제', due_date: '2026-12-01', estimated_minutes: 999 });
  await h.call('api_complete_todo', a.id, 'metric-key-a');
  await h.call('api_delete_todo', d.id);
  await h.call('api_create_log', a.id, { started_at: '2026-12-01T20:00', ended_at: '2026-12-01T20:40', blocker: '집중 안 됨' });
  await h.call('api_create_log', b.id, { started_at: '2026-12-08T20:00', ended_at: '2026-12-08T20:15' });
  await h.call('api_create_log', b.id, { started_at: '2026-12-09T20:00', ended_at: '2026-12-09T20:10', blocker: '서버 점검' });
  await h.call('api_create_log', d.id, { started_at: '2026-12-01T10:00', ended_at: '2026-12-01T11:00' }).catch(() => {});

  const q = await h.db.query('select pds_metrics($1, $2::date) as m', [p.id, today]);
  const m = q.rows[0].m;
  assert.equal(m.plan_count, 3, '삭제한 D는 빠진다');
  assert.equal(m.done_count, 1);
  assert.equal(m.delayed_count, 1, 'B만 지연(A는 완료, C는 오늘 마감)');
  assert.equal(m.blocked_count, 2, '막힘 사유가 있는 할 일 A, B');
  assert.equal(m.estimated_minutes, 110);
  assert.equal(m.actual_minutes, 65);
  assert.equal(m.diff_minutes, -45);

  for (const metric of ['plan_count', 'done_count', 'delayed_count', 'blocked_count']) {
    const ev = (await h.db.query('select pds_evidence($1, $2, $3::date) as e', [p.id, metric, today])).rows[0].e;
    assert.equal(ev.todos.length, m[metric], `${metric} 근거 수 = 값`);
    assert.equal(ev.value, m[metric]);
  }
  const evA = (await h.db.query('select pds_evidence($1, $2, $3::date) as e', [p.id, 'actual_minutes', today])).rows[0].e;
  assert.equal(evA.logs.reduce((s, l) => s + l.actual_minutes, 0), m.actual_minutes);
  const evE = (await h.db.query('select pds_evidence($1, $2, $3::date) as e', [p.id, 'estimated_minutes', today])).rows[0].e;
  assert.equal(evE.todos.reduce((s, t) => s + t.estimated_minutes, 0), m.estimated_minutes);
  await assert.rejects(h.call('api_metric_evidence', p.id, 'nope'));
});

test('C32 대상 데이터가 없으면 시간 값은 0', async () => {
  const p = await newPlan();
  const m = await h.call('api_metrics', p.id);
  assert.equal(m.plan_count, 0);
  assert.equal(m.estimated_minutes, 0);
  assert.equal(m.actual_minutes, 0);
  assert.equal(m.diff_minutes, 0);
});

test('C33 회고 개선점이 다음 계획에 반영되고 양쪽에서 연결이 보인다', async () => {
  const p = await newPlan();
  await newTodo(p.id);
  const r = await h.call('api_create_retro', p.id, { note: '평일 저녁엔 연습 시간이 계획보다 짧았다', improvement: '평일 연습은 20분 단위로 쪼갠다' });
  assert.equal(r.metrics_snapshot.plan_count, 1);
  const next = await h.call('api_create_plan', { ...PLAN, title: '에임 연습 2주차', applied_retro_id: r.id });
  assert.equal(next.applied_improvement, '평일 연습은 20분 단위로 쪼갠다');
  const nextFull = await h.call('api_get_plan', next.id);
  assert.equal(nextFull.applied_from.from_plan_id, p.id);
  const prevFull = await h.call('api_get_plan', p.id);
  assert.equal(prevFull.next_plans[0].id, next.id);
  assert.equal(nextFull.revisions[0].applied_improvement, '평일 연습은 20분 단위로 쪼갠다');
});

test('C57 스크립트 모양의 글도 글자 그대로 저장된다', async () => {
  const p = await newPlan();
  const evil = '<img src=x onerror=alert(1)><script>alert(2)</script>';
  const t = await newTodo(p.id, { title: evil });
  assert.equal((await h.call('api_get_todo', t.id)).todo.title, evil);
});

test('C36 내보내기에 모든 표가 들어 있고 식별 키는 빠진다', async () => {
  const ex = await h.call('api_export');
  for (const k of ['plans', 'plan_revisions', 'todos', 'todo_completions', 'work_logs', 'retrospectives']) {
    assert.ok(Array.isArray(ex[k]) && ex[k].length > 0, k);
  }
  assert.equal(ex.schema, 'pds-schema-v2');
  assert.ok(ex.todo_completions.every((c) => !('idempotency_key' in c)));
});
