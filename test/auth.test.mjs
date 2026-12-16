// 가입·로그인·세션·접근 제어 시험: 실제 SQL(PGlite) 위에서 서버 주소를 그대로 부른다. (과제 7)
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { handle, PUBLIC_HOSTS } from '../lib/router.mjs';
import { freshDb } from './helpers/db.mjs';

const HOST = 'diary.example.test';
const PUBLIC = [...PUBLIC_HOSTS][0];
const PLAN = { title: '계획', period_start: '2026-12-16', period_end: '2026-12-20', priority: 2, success_criteria: '기준', estimated_minutes: 60 };

let db;
before(async () => { db = await freshDb(); });

async function send(method, path, { cookie, body, host = HOST, headers = {} } = {}) {
  const out = await handle({ method, path, body, headers: { host, ...(cookie ? { cookie } : {}), ...headers } }, db.rpc);
  const set = out.headers['Set-Cookie'];
  return { status: out.status, body: out.body, set, cookie: set ? set.split(';')[0] : null };
}

// 계정 하나와 그 계정의 계획·할 일·실행 기록·회고
async function account(login_id) {
  const s = await send('POST', '/api/auth/signup', { body: { login_id, password: 'same-password-1' } });
  assert.equal(s.status, 201);
  const cookie = s.cookie;
  const plan = (await send('POST', '/api/plans', { cookie, body: { ...PLAN, title: `${login_id}의 계획` } })).body;
  const todo = (await send('POST', `/api/plans/${plan.id}/todos`, { cookie, body: { title: `${login_id}의 할 일`, due_date: '2026-12-17', priority: 2, estimated_minutes: 30 } })).body;
  const log = (await send('POST', `/api/todos/${todo.id}/logs`, { cookie, body: { started_at: '2026-12-16T09:00', ended_at: '2026-12-16T09:30' } })).body;
  const retro = (await send('POST', `/api/plans/${plan.id}/retros`, { cookie, body: { note: '메모', improvement: '개선' } })).body;
  return { cookie, plan, todo, log, retro };
}

let A, B;

test('C94~C96·C98 가입·로그인·로그아웃, 같은 아이디는 두 번 가입되지 않는다', async () => {
  A = await account('alice');
  B = await account('bob');
  const dup = await send('POST', '/api/auth/signup', { body: { login_id: 'ALICE', password: 'another-pass-1' } });
  assert.equal(dup.status, 409);
  const login = await send('POST', '/api/auth/login', { body: { login_id: 'alice', password: 'same-password-1' } });
  assert.equal(login.status, 200);
  assert.match(login.set, /HttpOnly; SameSite=Lax; Path=\/; Max-Age=604800; Secure$/);
  assert.ok(!JSON.stringify(login.body).includes('password'));
});

test('C99 비밀번호만 틀린 경우와 없는 아이디의 안내가 같다', async () => {
  const wrong = await send('POST', '/api/auth/login', { body: { login_id: 'alice', password: 'wrong-password' } });
  const none = await send('POST', '/api/auth/login', { body: { login_id: 'nobody', password: 'wrong-password' } });
  assert.equal(wrong.status, 401);
  assert.deepEqual([none.status, none.body], [wrong.status, wrong.body]);
});

test('C103·C104 저장값은 bcrypt 해시이고 같은 비밀번호라도 서로 다르다. 세션 값 원문은 저장하지 않는다', async () => {
  const users = (await db.db.query('select password_hash from users order by login_id')).rows;
  for (const u of users) {
    assert.match(u.password_hash, /^\$2[aby]\$12\$/);
    assert.ok(!u.password_hash.includes('same-password-1'));
  }
  assert.notEqual(users[0].password_hash, users[1].password_hash);
  const token = A.cookie.slice('sid='.length);
  const sessions = (await db.db.query('select token_hash from sessions')).rows.map((r) => r.token_hash);
  assert.ok(!sessions.includes(token));
});

test('C97·C124 로그인하지 않으면 자료 주소는 모두 401', async () => {
  for (const [m, p] of [['GET', '/api/plans'], ['GET', `/api/plans/${A.plan.id}`], ['GET', `/api/todos/${A.todo.id}`], ['GET', '/api/export'], ['DELETE', `/api/todos/${A.todo.id}`]]) {
    assert.equal((await send(m, p)).status, 401, `${m} ${p}`);
  }
  assert.equal((await send('GET', '/api/plans', { cookie: `sid=${'x'.repeat(43)}` })).status, 401);
});

test('C117~C122 다른 계정 자료의 읽기·수정·삭제는 양방향 모두 404이고 건수가 그대로다', async () => {
  const count = async (who) => (await send('GET', '/api/export', { cookie: who.cookie })).body;
  for (const [me, other] of [[A, B], [B, A]]) {
    const before_ = await count(other);
    const attempts = [
      ['GET', `/api/plans/${other.plan.id}`],
      ['PATCH', `/api/plans/${other.plan.id}`, { title: '바꿈' }],
      ['GET', `/api/plans/${other.plan.id}/todos`],
      ['POST', `/api/plans/${other.plan.id}/todos`, { title: '끼워넣기', due_date: '2026-12-17', priority: 2, estimated_minutes: 1 }],
      ['GET', `/api/plans/${other.plan.id}/metrics`],
      ['GET', `/api/plans/${other.plan.id}/evidence/plan_count`],
      ['POST', `/api/plans/${other.plan.id}/retros`, { note: 'x', improvement: 'y' }],
      ['GET', `/api/todos/${other.todo.id}`],
      ['PATCH', `/api/todos/${other.todo.id}`, { title: '바꿈' }],
      ['DELETE', `/api/todos/${other.todo.id}`],
      ['POST', `/api/todos/${other.todo.id}/restore`],
      ['POST', `/api/todos/${other.todo.id}/complete`],
      ['POST', `/api/todos/${other.todo.id}/uncomplete`],
      ['POST', `/api/todos/${other.todo.id}/logs`, { started_at: '2026-12-16T10:00', ended_at: '2026-12-16T10:30' }],
      ['DELETE', `/api/logs/${other.log.id}`],
      ['POST', '/api/plans', { ...PLAN, applied_retro_id: other.retro.id }],
    ];
    for (const [m, p, body] of attempts) {
      const out = await send(m, p, { cookie: me.cookie, body, headers: { 'idempotency-key': 'key-12345678' } });
      assert.equal(out.status, 404, `${m} ${p} → ${out.status}`);
    }
    const after_ = await count(other);
    delete before_.exported_at; delete after_.exported_at;
    assert.deepEqual(after_, before_);
  }
});

test('C123·C125 다른 계정을 적어 보내도 목록·내보내기에는 내 자료만 있다', async () => {
  const bobId = (await db.db.query(`select id from users where login_id = 'bob'`)).rows[0].id;
  const list = await handle({ method: 'GET', path: '/api/plans', query: { owner_id: bobId, user: 'bob' }, headers: { host: HOST, cookie: A.cookie, 'x-user-id': bobId } }, db.rpc);
  assert.deepEqual(list.body.map((p) => p.title), ['alice의 계획']);
  const made = await send('POST', '/api/plans', { cookie: A.cookie, body: { ...PLAN, title: '주인 바꿔 보내기', owner_id: bobId } });
  assert.equal(made.status, 201);
  assert.ok(!(await send('GET', '/api/plans', { cookie: B.cookie })).body.some((p) => p.id === made.body.id));
  const dump = JSON.stringify((await send('GET', '/api/export', { cookie: A.cookie })).body);
  assert.ok(!dump.includes('bob의') && !dump.includes('owner_id'));
});

test('과제 6 공개 주소는 계정 자료를 보지 못하고, 계정 주소는 공개 자료를 보지 못한다', async () => {
  const pub = await send('POST', '/api/plans', { host: PUBLIC, body: { ...PLAN, title: '공개 계획' } });
  assert.equal(pub.status, 201);
  assert.deepEqual((await send('GET', '/api/plans', { host: PUBLIC })).body.map((p) => p.title), ['공개 계획']);
  assert.equal((await send('GET', `/api/plans/${A.plan.id}`, { host: PUBLIC })).status, 404);
  assert.equal((await send('GET', `/api/plans/${pub.body.id}`, { cookie: A.cookie })).status, 404);
  assert.equal((await send('GET', '/api/auth/me', { host: PUBLIC })).body.mode, 'public');
  assert.equal((await send('POST', '/api/auth/signup', { host: PUBLIC, body: { login_id: 'eve', password: 'password-123' } })).status, 404);
});

test('공개 자료를 내 계정으로 복사하면 내용이 같고, 서버 역할로는 실행할 수 없다', async () => {
  const c = await send('POST', '/api/auth/signup', { body: { login_id: 'carol', password: 'password-123' } });
  const counts = await db.call('auth_copy_public_data', 'carol');
  assert.equal(counts.plans, 1);
  assert.deepEqual((await send('GET', '/api/plans', { cookie: c.cookie })).body.map((p) => p.title), ['공개 계획']);
  await db.db.exec('set role service_role');
  try { await assert.rejects(db.db.query(`select auth_copy_public_data('alice')`), /permission denied/); }
  finally { await db.db.exec('reset role'); }
});

test('서버 역할(service_role)로도 로그인·자료 흐름이 돌아간다', async () => {
  await db.db.exec('set role service_role');
  try {
    const d = await account('dave');
    assert.equal((await send('GET', `/api/plans/${d.plan.id}`, { cookie: d.cookie })).status, 200);
    assert.equal((await send('DELETE', '/api/auth/account', { cookie: d.cookie, body: { current_password: 'same-password-1' } })).status, 200);
  } finally { await db.db.exec('reset role'); }
});

test('C109·C110·C114 로그아웃하면 같은 값으로 보낸 같은 요청이 거절된다. 비밀번호를 바꾸면 모든 세션이 끝난다', async () => {
  const one = (await send('POST', '/api/auth/login', { body: { login_id: 'alice', password: 'same-password-1' } })).cookie;
  assert.equal((await send('GET', '/api/plans', { cookie: one })).status, 200);
  await send('POST', '/api/auth/logout', { cookie: one });
  assert.equal((await send('GET', '/api/plans', { cookie: one })).status, 401);

  const two = (await send('POST', '/api/auth/login', { body: { login_id: 'alice', password: 'same-password-1' } })).cookie;
  const changed = await send('POST', '/api/auth/password', { cookie: A.cookie, body: { current_password: 'same-password-1', new_password: 'changed-pass-9' } });
  assert.equal(changed.status, 200);
  for (const c of [A.cookie, two]) assert.equal((await send('GET', '/api/plans', { cookie: c })).status, 401);
});

test('C111 만료 시각이 지난 세션은 거절된다', async () => {
  assert.equal((await send('GET', '/api/plans', { cookie: B.cookie })).status, 200);
  await db.db.query(`update sessions set expires_at = now() - interval '1 second'`);
  assert.equal((await send('GET', '/api/plans', { cookie: B.cookie })).status, 401);
});

test('C134 계정을 지우면 그 계정의 자료도 지워지고 다른 계정 자료는 남는다', async () => {
  const bob = (await send('POST', '/api/auth/login', { body: { login_id: 'bob', password: 'same-password-1' } })).cookie;
  assert.equal((await send('DELETE', '/api/auth/account', { cookie: bob, body: { current_password: 'nope-nope' } })).status, 403);
  assert.equal((await send('DELETE', '/api/auth/account', { cookie: bob, body: { current_password: 'same-password-1' } })).status, 200);
  const left = (await db.db.query('select title from plans order by title')).rows.map((r) => r.title);
  assert.ok(!left.includes('bob의 계획') && left.includes('alice의 계획'));
});

test('다른 사이트에서 보낸 변경 요청은 403', async () => {
  const out = await send('POST', '/api/auth/login', { body: { login_id: 'alice', password: 'changed-pass-9' }, headers: { origin: 'https://evil.example' } });
  assert.equal(out.status, 403);
});
