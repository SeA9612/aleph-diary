// 주소(메서드 + 경로)를 DB 함수 하나로 연결한다. 규칙 검사와 계산은 DB 함수가 맡는다.
// rpc(fnName, args) → { data, error } 형태(supabase-js와 같음)를 받아 쓰므로 시험에서는 가짜로 바꿀 수 있다.

import { AuthError, authRoute, currentUser, readToken } from './auth.mjs';

// 과제 6 제출 주소. 여기로 들어온 요청만 로그인 없이 "주인 없는(공개)" 자료를 본다.
// 그 밖의 모든 주소는 로그인이 있어야 하고 자기 자료만 본다.
export const PUBLIC_HOSTS = new Set(['aleph-diary-ten.vercel.app']);

const BODY_MAX = 20_000;
const LIST_KEYS = ['q', 'status', 'view', 'priority', 'tag', 'due_from', 'due_to', 'sort', 'order'];
const SEG = /^[A-Za-z0-9_-]{1,64}$/;

const routes = [
  ['GET',    ['plans'],                       ()         => ['api_list_plans', {}]],
  ['POST',   ['plans'],                       (_, b)     => ['api_create_plan', { p: b }]],
  ['GET',    ['plans', ':id'],                (m)        => ['api_get_plan', { p_id: m.id }]],
  ['PATCH',  ['plans', ':id'],                (m, b)     => ['api_update_plan', { p_id: m.id, p: b }]],
  ['GET',    ['plans', ':id', 'todos'],       (m, _, q)  => ['api_list_todos', { p_plan_id: m.id, p: listFilter(q) }]],
  ['POST',   ['plans', ':id', 'todos'],       (m, b)     => ['api_create_todo', { p_plan_id: m.id, p: b }]],
  ['GET',    ['plans', ':id', 'metrics'],     (m)        => ['api_metrics', { p_plan_id: m.id }]],
  ['GET',    ['plans', ':id', 'evidence', ':metric'], (m) => ['api_metric_evidence', { p_plan_id: m.id, p_metric: m.metric }]],
  ['POST',   ['plans', ':id', 'retros'],      (m, b)     => ['api_create_retro', { p_plan_id: m.id, p: b }]],
  ['GET',    ['todos', ':id'],                (m)        => ['api_get_todo', { p_id: m.id }]],
  ['PATCH',  ['todos', ':id'],                (m, b)     => ['api_update_todo', { p_id: m.id, p: b }]],
  ['DELETE', ['todos', ':id'],                (m)        => ['api_delete_todo', { p_id: m.id }]],
  ['POST',   ['todos', ':id', 'restore'],     (m)        => ['api_restore_todo', { p_id: m.id }]],
  ['POST',   ['todos', ':id', 'complete'],    (m, _, __, h) => ['api_complete_todo', { p_id: m.id, p_key: h['idempotency-key'] ?? '' }]],
  ['POST',   ['todos', ':id', 'uncomplete'],  (m)        => ['api_uncomplete_todo', { p_id: m.id }]],
  ['POST',   ['todos', ':id', 'logs'],        (m, b)     => ['api_create_log', { p_todo_id: m.id, p: b }]],
  ['DELETE', ['logs', ':id'],                 (m)        => ['api_delete_log', { p_id: m.id }]],
  ['GET',    ['export'],                      ()         => ['api_export', {}]],
];

function listFilter(query) {
  const out = {};
  for (const k of LIST_KEYS) {
    let v = query?.[k];
    if (Array.isArray(v)) v = v[0];
    if (typeof v === 'string' && v !== '') out[k] = v.slice(0, 200);
  }
  return out;
}

function match(pattern, segs) {
  if (pattern.length !== segs.length) return null;
  const params = {};
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i].startsWith(':')) params[pattern[i].slice(1)] = segs[i];
    else if (pattern[i] !== segs[i]) return null;
  }
  return params;
}

function json(status, body, extra = {}) {
  return { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra }, body };
}

export function redact(text) {
  return String(text)
    .replace(/sb_(secret|publishable)_[^"']*/g, 'sb_$1_[가림]')
    .replace(/eyJ[A-Za-z0-9_-]{10,}(\.[A-Za-z0-9_-]*){0,2}/g, '[가림]');
}

// DB 오류 코드 → 사용자에게 보여 줄 상태 코드. 알 수 없는 오류는 내용을 숨긴다.
function fromDbError(error) {
  const code = String(error?.code ?? '');
  const msg = typeof error?.message === 'string' ? error.message.slice(0, 300) : '';
  if (code === '22023') return json(400, { error: msg || '입력값이 올바르지 않습니다.' });
  if (code === 'P0002') return json(404, { error: msg || '찾을 수 없습니다.' });
  if (code === '55000') return json(409, { error: msg || '지금 상태에서는 할 수 없습니다.' });
  if (code.startsWith('23') || code.startsWith('22')) return json(400, { error: '입력값이 규칙에 맞지 않습니다.' });
  // 화면에는 숨기되, 원인을 찾을 수 있게 서버 로그에만 남긴다.
  // 메시지에 키가 섞여 나올 수 있어(예: 머리글 오류) 키처럼 보이는 부분은 가린다.
  console.error('[db-error]', code || '(no code)', redact(msg));
  return json(500, { error: '서버에서 문제가 생겼습니다. 잠시 뒤 다시 시도하세요.' });
}

// JSON 본문 읽기. 본문이 있는 방식만 읽는다.
function parseBody(req, method) {
  if (!['POST', 'PATCH', 'DELETE'].includes(method)) return { body: {} };
  let body = req.body ?? {};
  if (typeof body === 'string') {
    if (body.length > BODY_MAX) return { error: json(413, { error: '보낸 내용이 너무 큽니다.' }) };
    try { body = body === '' ? {} : JSON.parse(body); } catch { return { error: json(400, { error: 'JSON 형식이 아닙니다.' }) }; }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: json(400, { error: 'JSON 객체를 보내야 합니다.' }) };
  if (JSON.stringify(body).length > BODY_MAX) return { error: json(413, { error: '보낸 내용이 너무 큽니다.' }) };
  return { body };
}

// DB 함수를 부르고 값만 돌려준다. 오류는 던진다.
function caller(rpc) {
  return async (fn, args) => {
    const r = await rpc(fn, args);
    if (r?.error) throw Object.assign(new Error('db'), { db: r.error });
    return r?.data ?? null;
  };
}

function fromError(e) {
  if (e instanceof AuthError) return json(e.status, { error: e.message });
  if (e?.db) return fromDbError(e.db);
  return json(502, { error: '데이터베이스에 연결하지 못했습니다.' });
}

/**
 * @param {{method:string, path:string, query?:object, headers?:object, body?:unknown}} req
 * @param {((fn:string, args:object) => Promise<{data:unknown, error:unknown}>) | null} rpc
 */
export async function handle(req, rpc) {
  const method = String(req.method || 'GET').toUpperCase();
  const segs = String(req.path || '').split('/').filter(Boolean);
  if (segs[0] === 'api') segs.shift();
  if (segs.length === 0 || segs.some((s) => !SEG.test(s))) return json(404, { error: '없는 주소입니다.' });

  const headers = {};
  for (const [k, v] of Object.entries(req.headers || {})) headers[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
  const host = String(headers.host || '').toLowerCase();
  const isPublic = PUBLIC_HOSTS.has(host);
  const isAuth = segs[0] === 'auth' && segs.length === 2;

  // 다른 사이트의 화면에서 보낸 변경 요청은 받지 않는다.
  if (method !== 'GET' && headers.origin) {
    let from = '';
    try { from = new URL(headers.origin).host.toLowerCase(); } catch { /* 잘못된 Origin */ }
    if (from !== host) return json(403, { error: '다른 곳에서 보낸 요청은 받지 않습니다.' });
  }

  if (isAuth) {
    if (isPublic) {
      if (segs[1] === 'me' && method === 'GET') return json(200, { mode: 'public', user: null });
      return json(404, { error: '없는 주소입니다.' });
    }
    const parsed = parseBody(req, method);
    if (parsed.error) return parsed.error;
    if (!rpc) return json(500, { error: '서버 설정(데이터베이스 연결)이 아직 끝나지 않았습니다.' });
    try {
      const out = await authRoute({
        action: segs[1], method, body: parsed.body, token: readToken(headers.cookie),
        secure: !/^(localhost|127\.0\.0\.1)(:|$)/.test(host),
      }, caller(rpc));
      if (!out) return json(404, { error: '없는 주소입니다.' });
      return json(out.status, out.body, out.cookie ? { 'Set-Cookie': out.cookie } : {});
    } catch (e) {
      return fromError(e);
    }
  }

  const candidates = routes.filter(([, pattern]) => match(pattern, segs));
  if (candidates.length === 0) return json(404, { error: '없는 주소입니다.' });
  const route = candidates.find(([m]) => m === method);
  if (!route) {
    return json(405, { error: '허용하지 않는 요청 방식입니다.' }, { Allow: candidates.map(([m]) => m).join(', ') });
  }

  const parsed = parseBody(req, method);
  if (parsed.error) return parsed.error;
  const body = parsed.body;

  if (!rpc) return json(500, { error: '서버 설정(데이터베이스 연결)이 아직 끝나지 않았습니다.' });

  const [fn, args] = route[2](match(route[1], segs), body, req.query || {}, headers);
  let result;
  try {
    // 누구의 요청인지는 세션으로만 정한다. 주소·머리글·본문에 적힌 계정은 쓰지 않는다.
    let owner = null;
    if (!isPublic) {
      const user = await currentUser(readToken(headers.cookie), caller(rpc));
      if (!user) return json(401, { error: '로그인이 필요합니다.' });
      owner = user.id;
    }
    result = await rpc('api_run', { p_owner: owner, p_fn: fn, p_args: args });
  } catch (e) {
    return fromError(e);
  }
  if (result?.error) return fromDbError(result.error);

  const data = result?.data ?? null;
  if (fn === 'api_complete_todo') return json(data?.duplicate ? 200 : 201, data);
  if (fn === 'api_create_plan' || fn === 'api_create_todo' || fn === 'api_create_log' || fn === 'api_create_retro') {
    return json(201, data);
  }
  if (fn === 'api_export') {
    const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }).replaceAll('-', '');
    return json(200, data, { 'Content-Disposition': `attachment; filename="aleph-diary-export-${day}.json"` });
  }
  return json(200, data);
}
