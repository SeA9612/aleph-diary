// 서버 주소 연결 시험: 실제 Supabase에 요청하지 않도록 rpc를 가짜로 바꿔 끼운다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle as route } from '../lib/router.mjs';
import handler, { pathOf } from '../api/index.js';

// 이 파일은 주소 연결만 본다. 과제 6 공개 주소로 부르면 로그인 없이 지나간다(로그인 시험은 auth.test.mjs).
const PUBLIC = 'aleph-diary-ten.vercel.app';
const handle = (req, rpc) => route({ ...req, headers: { host: PUBLIC, ...req.headers } }, rpc);

function fakeRpc(result = { data: { ok: true }, error: null }) {
  const calls = [];
  const rpc = async (name, params) => {
    // 모든 자료 요청은 api_run(주인, 함수, 인자) 한 곳을 지난다.
    assert.equal(name, 'api_run');
    assert.equal(params.p_owner, null);
    const { p_fn: fn, p_args: args } = params;
    calls.push({ fn, args });
    return typeof result === 'function' ? result(fn, args) : result;
  };
  return { rpc, calls };
}
const ID = '0705fa4c-1c24-4d0b-ac51-ec6927a4be32';

test('주소마다 맞는 DB 함수와 인자로 연결된다', async () => {
  const cases = [
    ['GET', '/api/plans', undefined, 'api_list_plans', {}],
    ['POST', '/api/plans', { title: 'a' }, 'api_create_plan', { p: { title: 'a' } }],
    ['GET', `/api/plans/${ID}`, undefined, 'api_get_plan', { p_id: ID }],
    ['PATCH', `/api/plans/${ID}`, { title: 'b' }, 'api_update_plan', { p_id: ID, p: { title: 'b' } }],
    ['POST', `/api/plans/${ID}/todos`, { title: 'c' }, 'api_create_todo', { p_plan_id: ID, p: { title: 'c' } }],
    ['GET', `/api/plans/${ID}/metrics`, undefined, 'api_metrics', { p_plan_id: ID }],
    ['GET', `/api/plans/${ID}/evidence/delayed_count`, undefined, 'api_metric_evidence', { p_plan_id: ID, p_metric: 'delayed_count' }],
    ['POST', `/api/plans/${ID}/retros`, { note: 'n' }, 'api_create_retro', { p_plan_id: ID, p: { note: 'n' } }],
    ['GET', `/api/todos/${ID}`, undefined, 'api_get_todo', { p_id: ID }],
    ['PATCH', `/api/todos/${ID}`, { title: 'd' }, 'api_update_todo', { p_id: ID, p: { title: 'd' } }],
    ['DELETE', `/api/todos/${ID}`, undefined, 'api_delete_todo', { p_id: ID }],
    ['POST', `/api/todos/${ID}/restore`, undefined, 'api_restore_todo', { p_id: ID }],
    ['POST', `/api/todos/${ID}/uncomplete`, undefined, 'api_uncomplete_todo', { p_id: ID }],
    ['POST', `/api/todos/${ID}/logs`, { blocker: 'x' }, 'api_create_log', { p_todo_id: ID, p: { blocker: 'x' } }],
    ['DELETE', `/api/logs/${ID}`, undefined, 'api_delete_log', { p_id: ID }],
    ['GET', '/api/export', undefined, 'api_export', {}],
  ];
  for (const [method, path, body, fn, args] of cases) {
    const { rpc, calls } = fakeRpc();
    const out = await handle({ method, path, body }, rpc);
    assert.ok(out.status < 300, `${method} ${path} → ${out.status}`);
    assert.deepEqual(calls, [{ fn, args }], `${method} ${path}`);
  }
});

test('목록 조건은 정해진 키만 넘긴다', async () => {
  const { rpc, calls } = fakeRpc();
  await handle({ method: 'GET', path: `/api/plans/${ID}/todos`, query: { q: '에임', sort: 'priority', order: 'desc', evil: 'x', view: ['delayed', 'done'] } }, rpc);
  assert.deepEqual(calls[0].args, { p_plan_id: ID, p: { q: '에임', sort: 'priority', order: 'desc', view: 'delayed' } });
});

test('완료 요청은 Idempotency-Key 머리글을 그대로 넘기고, 중복이면 200·처음이면 201', async () => {
  const first = fakeRpc({ data: { duplicate: false }, error: null });
  const a = await handle({ method: 'POST', path: `/api/todos/${ID}/complete`, headers: { 'Idempotency-Key': 'key-12345678' } }, first.rpc);
  assert.equal(a.status, 201);
  assert.deepEqual(first.calls[0].args, { p_id: ID, p_key: 'key-12345678' });
  const second = fakeRpc({ data: { duplicate: true }, error: null });
  const b = await handle({ method: 'POST', path: `/api/todos/${ID}/complete`, headers: { 'idempotency-key': 'key-12345678' } }, second.rpc);
  assert.equal(b.status, 200);
});

test('DB 오류 코드는 알맞은 상태 코드로, 모르는 오류는 내용을 숨긴다', async () => {
  const map = [['22023', 400], ['P0002', 404], ['55000', 409], ['23505', 400], ['XX000', 500]];
  for (const [code, status] of map) {
    const { rpc } = fakeRpc({ data: null, error: { code, message: `비밀 내부 정보 ${code}` } });
    const out = await handle({ method: 'GET', path: '/api/plans' }, rpc);
    assert.equal(out.status, status, code);
    if (status === 500 || code === '23505') assert.doesNotMatch(out.body.error, /비밀 내부 정보/);
  }
  const out = await handle({ method: 'GET', path: '/api/plans' }, async () => { throw new Error('network'); });
  assert.equal(out.status, 502);
});

test('없는 주소 404, 안 되는 방식 405, 잘못된 본문 400, 큰 본문 413', async () => {
  const { rpc, calls } = fakeRpc();
  assert.equal((await handle({ method: 'GET', path: '/api/nope' }, rpc)).status, 404);
  assert.equal((await handle({ method: 'GET', path: '/api/plans/../export' }, rpc)).status, 404);
  const m = await handle({ method: 'PUT', path: '/api/plans' }, rpc);
  assert.equal(m.status, 405);
  assert.equal(m.headers.Allow, 'GET, POST');
  assert.equal((await handle({ method: 'POST', path: '/api/plans', body: '{bad' }, rpc)).status, 400);
  assert.equal((await handle({ method: 'POST', path: '/api/plans', body: [1, 2] }, rpc)).status, 400);
  assert.equal((await handle({ method: 'POST', path: '/api/plans', body: { t: 'x'.repeat(30000) } }, rpc)).status, 413);
  assert.equal(calls.length, 0, '거절한 요청은 DB까지 가지 않는다');
});

test('DB 설정이 없으면 500과 안내만, 비밀값은 응답에 없다', async () => {
  const out = await handle({ method: 'GET', path: '/api/plans' }, null);
  assert.equal(out.status, 500);
  assert.match(out.body.error, /설정/);
});

test('내보내기는 파일로 내려받게 한다', async () => {
  const { rpc } = fakeRpc({ data: { plans: [] }, error: null });
  const out = await handle({ method: 'GET', path: '/api/export' }, rpc);
  assert.match(out.headers['Content-Disposition'], /^attachment; filename="aleph-diary-export-\d{8}\.json"$/);
  assert.equal(out.headers['Cache-Control'], 'no-store');
});

test('Vercel 함수: 다시 쓴 주소(path 쿼리)와 원래 주소 둘 다 읽는다', async () => {
  assert.equal(pathOf({ query: { path: `plans/${ID}` }, url: '/api/index?path=x' }), `plans/${ID}`);
  assert.equal(pathOf({ query: {}, url: `/api/plans/${ID}?a=1` }), `/api/plans/${ID}`);

  const saved = { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SECRET_KEY };
  delete process.env.SUPABASE_URL; delete process.env.SUPABASE_SECRET_KEY;
  try {
    const res = { headers: {}, code: 0, body: '', setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, send(b) { this.body = b; } };
    await handler({ method: 'GET', query: { path: 'plans' }, url: '/api/index?path=plans', headers: { host: PUBLIC } }, res);
    assert.equal(res.code, 500);
    assert.match(JSON.parse(res.body).error, /설정/);
  } finally {
    if (saved.url) process.env.SUPABASE_URL = saved.url;
    if (saved.key) process.env.SUPABASE_SECRET_KEY = saved.key;
  }
});

test('서버 로그에 남기는 오류 메시지에서 키를 가린다', async () => {
  const { redact } = await import('../lib/router.mjs');
  const out = redact('TypeError: Headers.set: "sb_secret_AbC-123\n" is an invalid header value; eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoieCJ9.sig');
  assert.ok(!out.includes('AbC-123'));
  assert.ok(!out.includes('eyJhbGciOi'));
  assert.ok(out.includes('sb_secret_[가림]'));
});
