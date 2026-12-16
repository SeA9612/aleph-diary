// 접근 차단 확인 기록을 만든다 (과제 7 설명서 ④).
// 내 컴퓨터에서 실제 서버 코드와 sql/ 을 띄우고 HTTP 요청을 보내, 요청과 응답을 그대로 적는다.
// 실행: node scripts/evidence.mjs   (시험용 계정·메모리 DB만 쓰며, 끝나면 모두 사라진다)
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { handle } from '../lib/router.mjs';
import { freshDb } from '../test/helpers/db.mjs';

const db = await freshDb();
const server = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const url = new URL(req.url, 'http://localhost');
  const out = await handle({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body: raw }, db.rpc);
  res.writeHead(out.status, out.headers);
  res.end(JSON.stringify(out.body));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const PASSWORD = randomBytes(12).toString('base64url'); // 두 계정에 같은 값. 어디에도 적지 않는다.
const lines = [];
const say = (s = '') => lines.push(s);
const mask = (s) => String(s)
  .replaceAll(PASSWORD, '[가림]')
  .replace(/sid=([A-Za-z0-9_-]{4})[A-Za-z0-9_-]{16,}/g, 'sid=$1…생략');
const short = (v) => {
  const s = JSON.stringify(v);
  return s.length > 150 ? `${s.slice(0, 150)}…(줄임)` : s;
};

async function send(method, path, { cookie, body, headers = {} } = {}, note = '') {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  const set = res.headers.get('set-cookie');
  if (note !== null) {
    const extra = [cookie && `Cookie: ${cookie}`, ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`)].filter(Boolean);
    say(mask(`${method} ${path}${extra.length ? `   [${extra.join(' · ')}]` : ''}${body ? `  본문 ${short(body.password ? { ...body, password: '[가림]' } : body)}` : ''}`));
    say(mask(`→ ${res.status} ${short(data)}${set ? `   Set-Cookie: ${set}` : ''}${note ? `   # ${note}` : ''}`));
  }
  return { status: res.status, body: data, cookie: set ? set.split(';')[0] : null };
}

const block = async (title, fn) => {
  say(`### ${title}`);
  say();
  say('```');
  await fn();
  say('```');
  say();
};

const PLAN = { title: '계획', period_start: '2026-12-16', period_end: '2026-12-20', priority: 2, success_criteria: '기준', estimated_minutes: 60 };
async function fill(name, cookie) {
  const q = { cookie };
  const plan = (await send('POST', '/api/plans', { ...q, body: { ...PLAN, title: `${name}의 계획` } }, null)).body;
  const todo = (await send('POST', `/api/plans/${plan.id}/todos`, { ...q, body: { title: `${name}의 할 일`, due_date: '2026-12-17', priority: 2, estimated_minutes: 30 } }, null)).body;
  const log = (await send('POST', `/api/todos/${todo.id}/logs`, { ...q, body: { started_at: '2026-12-16T09:00', ended_at: '2026-12-16T09:30' } }, null)).body;
  const retro = (await send('POST', `/api/plans/${plan.id}/retros`, { ...q, body: { note: '메모', improvement: '개선' } }, null)).body;
  return { name, cookie, plan, todo, log, retro };
}
const counts = async (who) => {
  const d = (await send('GET', '/api/export', { cookie: who.cookie }, null)).body;
  return ['plans', 'todos', 'work_logs', 'retrospectives', 'plan_revisions'].map((k) => `${k} ${d[k].length}`).join(' · ');
};

let A, B;

await block('확인 1. 가입·로그인·로그아웃, 로그인 없이는 자료가 안 열린다', async () => {
  const a = await send('POST', '/api/auth/signup', { body: { login_id: 'test-a', password: PASSWORD } }, '가입 성공');
  const b = await send('POST', '/api/auth/signup', { body: { login_id: 'test-b', password: PASSWORD } }, '두 번째 계정, 같은 비밀번호');
  await send('POST', '/api/auth/signup', { body: { login_id: 'TEST-A', password: PASSWORD } }, '같은 아이디(대문자) 재가입 거절');
  A = await fill('test-a', a.cookie);
  B = await fill('test-b', b.cookie);
  await send('GET', '/api/plans', { cookie: A.cookie }, '로그인 상태: 성공');
  await send('GET', '/api/plans', {}, '로그인 없음: 거절');
  await send('GET', '/api/export', {}, '로그인 없음: 거절');
  await send('DELETE', `/api/todos/${A.todo.id}`, {}, '로그인 없이 삭제 시도: 거절');
  await send('POST', '/api/auth/login', { body: { login_id: 'test-a', password: `${PASSWORD}x` } }, '비밀번호만 틀림');
  await send('POST', '/api/auth/login', { body: { login_id: 'nobody', password: PASSWORD } }, '없는 아이디: 문구가 위와 같음');
});

await block('확인 2. 저장된 값에 비밀번호 평문이 없다', async () => {
  const users = (await db.db.query('select login_id, password_hash from users order by login_id')).rows;
  say('select login_id, password_hash from users;');
  for (const u of users) say(`→ ${u.login_id} | ${u.password_hash.slice(0, 18)}…생략 (전체 ${u.password_hash.length}자)`);
  say(`# 두 계정의 비밀번호는 같지만 저장값은 ${users[0].password_hash === users[1].password_hash ? '같다' : '다르다'}. 저장값에 평문 포함: ${users.some((u) => u.password_hash.includes(PASSWORD)) ? '있음' : '없음'}`);
  const s = (await db.db.query('select token_hash from sessions limit 1')).rows[0];
  say(`select token_hash from sessions;  → ${s.token_hash.slice(0, 8)}…생략 (세션 값의 SHA-256, 원래 값은 저장하지 않음)`);
});

await block('확인 3. 로그아웃하면 같은 값으로 보낸 같은 요청이 거절된다', async () => {
  const l = await send('POST', '/api/auth/login', { body: { login_id: 'test-a', password: PASSWORD } }, '로그인(7일 만료)');
  await send('GET', '/api/plans', { cookie: l.cookie }, '로그아웃 전');
  await send('POST', '/api/auth/logout', { cookie: l.cookie }, '로그아웃');
  await send('GET', '/api/plans', { cookie: l.cookie }, '로그아웃 뒤, 같은 주소·같은 값');
  const e = await send('POST', '/api/auth/login', { body: { login_id: 'test-b', password: PASSWORD } }, null);
  await send('GET', '/api/plans', { cookie: e.cookie }, '만료 전');
  await db.db.query('update sessions set expires_at = now() - interval \'1 second\' where user_id = (select id from users where login_id = \'test-b\') and created_at = (select max(created_at) from sessions)');
  say('(시험을 위해 방금 만든 세션의 만료 시각을 과거로 바꿈)');
  await send('GET', '/api/plans', { cookie: e.cookie }, '만료 뒤');
});

await block('확인 4. 다른 계정 자료의 읽기·수정·삭제는 양방향 모두 거절되고 건수가 그대로다', async () => {
  for (const [me, other] of [[A, B], [B, A]]) {
    say(`## ${me.name} 로 로그인해 ${other.name} 의 자료를 요청`);
    const before = await counts(other);
    await send('GET', `/api/plans/${me.plan.id}`, { cookie: me.cookie }, '내 계획: 성공');
    await send('GET', `/api/plans/${other.plan.id}`, { cookie: me.cookie }, '남의 계획 읽기');
    await send('PATCH', `/api/plans/${other.plan.id}`, { cookie: me.cookie, body: { title: '바꿈' } }, '남의 계획 수정');
    await send('GET', `/api/todos/${other.todo.id}`, { cookie: me.cookie }, '남의 할 일 읽기');
    await send('PATCH', `/api/todos/${other.todo.id}`, { cookie: me.cookie, body: { title: '바꿈' } }, '남의 할 일 수정');
    await send('DELETE', `/api/todos/${other.todo.id}`, { cookie: me.cookie }, '남의 할 일 삭제');
    await send('DELETE', `/api/logs/${other.log.id}`, { cookie: me.cookie }, '남의 실행 기록 삭제');
    await send('POST', `/api/todos/${other.todo.id}/logs`, { cookie: me.cookie, body: { started_at: '2026-12-16T10:00', ended_at: '2026-12-16T10:30' } }, '남의 할 일에 기록 끼워 넣기');
    say(`# ${other.name} 건수 (요청 전) ${before}`);
    say(`# ${other.name} 건수 (요청 후) ${await counts(other)}`);
    say();
  }
});

await block('확인 5. 목록에 남의 자료가 없고, 다른 계정을 적어 보내도 내 것만 나온다', async () => {
  const bId = (await db.db.query('select id from users where login_id = \'test-b\'')).rows[0].id;
  const masked = `${bId.slice(0, 8)}…`;
  const titles = async (label, path, headers) => {
    const r = await send('GET', path, { cookie: A.cookie, headers }, null);
    say(mask(`GET ${path.replace(bId, masked)}${headers ? `   [x-user-id: ${masked}]` : ''}   # ${label}`));
    say(`→ ${r.status} 계획 이름 ${JSON.stringify((r.body.plans ?? r.body).map((p) => p.title))}`);
  };
  await titles('test-a 의 목록', '/api/plans');
  await titles('주소에 test-b 번호를 넣음', `/api/plans?owner_id=${bId}&user=test-b`);
  await titles('머리글에 test-b 번호를 넣음', '/api/plans', { 'x-user-id': bId });
  await titles('내보내기', '/api/export');
  const made = await send('POST', '/api/plans', { cookie: A.cookie, body: { ...PLAN, title: '본문에 남의 번호', owner_id: bId } }, null);
  say(`POST /api/plans  본문 {"title":"본문에 남의 번호","owner_id":"${masked}", …}`);
  say(`→ ${made.status} (test-b 목록에 생겼는가: ${(await send('GET', '/api/plans', { cookie: B.cookie }, null)).body.some((p) => p.id === made.body.id) ? '예' : '아니오'})`);
});

server.close();
process.stdout.write(lines.join('\n') + '\n');
