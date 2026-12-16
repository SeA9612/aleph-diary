// 가입·로그인·로그아웃·계정. 비밀번호는 bcrypt(bcryptjs)로만 저장하고,
// 로그인 상태는 서버 DB의 세션으로 관리한다(브라우저에는 임의의 값, DB에는 그 SHA-256).
import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';

export const SESSION_SECONDS = 7 * 24 * 60 * 60; // 7일 뒤 만료
export const COOKIE = 'sid';
const COST = 12;
// 없는 아이디일 때도 같은 시간이 걸리게 비교하는 가짜 해시
const DUMMY_HASH = bcrypt.hashSync(randomBytes(16).toString('hex'), COST);
export const BAD_LOGIN = '아이디 또는 비밀번호가 올바르지 않습니다.';

export const sha256 = (v) => createHash('sha256').update(v).digest('hex');

export function readToken(cookieHeader) {
  const m = /(?:^|;\s*)sid=([A-Za-z0-9_-]{20,100})(?:;|$)/.exec(String(cookieHeader || ''));
  return m ? m[1] : null;
}

export function sessionCookie(token, { secure, maxAge = SESSION_SECONDS }) {
  return `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

export class AuthError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function loginId(body) {
  const v = typeof body.login_id === 'string' ? body.login_id.trim().toLowerCase() : '';
  if (!/^[a-z0-9_.@-]{3,64}$/.test(v)) throw new AuthError(400, '아이디는 영문·숫자·_ . @ - 로 3~64자여야 합니다.');
  return v;
}

function newPassword(v) {
  if (typeof v !== 'string' || v.length < 8) throw new AuthError(400, '비밀번호는 8자 이상이어야 합니다.');
  if (Buffer.byteLength(v, 'utf8') > 72) throw new AuthError(400, '비밀번호가 너무 깁니다(영문 72자까지).');
  return v;
}

const text = (v) => (typeof v === 'string' ? v : '');

/** 세션 값으로 지금 로그인한 사람을 찾는다. 없거나 만료되면 null. */
export async function currentUser(token, call) {
  if (!token) return null;
  return call('auth_session_user', { p_token_hash: sha256(token) });
}

async function startSession(userId, call) {
  const token = randomBytes(32).toString('base64url');
  await call('auth_create_session', { p_user: userId, p_token_hash: sha256(token), p_seconds: SESSION_SECONDS });
  return token;
}

/**
 * /api/auth/* 처리.
 * @returns {Promise<{status:number, body:object, cookie?:string}|null>} 없는 주소면 null
 */
export async function authRoute({ action, method, body, token, secure }, call) {
  const clear = sessionCookie('', { secure, maxAge: 0 });

  if (action === 'me' && method === 'GET') {
    const u = await currentUser(token, call);
    return { status: 200, body: { mode: 'auth', user: u ? { login_id: u.login_id, expires_at: u.expires_at } : null } };
  }

  if (action === 'signup' && method === 'POST') {
    const id = loginId(body);
    const hash = await bcrypt.hash(newPassword(body.password), COST);
    const user = await call('auth_create_user', { p_login: id, p_hash: hash });
    const t = await startSession(user.id, call);
    return { status: 201, body: { user: { login_id: user.login_id } }, cookie: sessionCookie(t, { secure }) };
  }

  if (action === 'login' && method === 'POST') {
    const id = text(body.login_id).trim().toLowerCase().slice(0, 64);
    const password = text(body.password).slice(0, 200);
    const user = await call('auth_find_user', { p_login: id });
    const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
    // 아이디가 없을 때와 비밀번호만 틀렸을 때의 안내를 같게 한다.
    if (!user || !ok) throw new AuthError(401, BAD_LOGIN);
    if (token) await call('auth_delete_session', { p_token_hash: sha256(token) });
    const t = await startSession(user.id, call);
    return { status: 200, body: { user: { login_id: user.login_id } }, cookie: sessionCookie(t, { secure }) };
  }

  if (action === 'logout' && method === 'POST') {
    if (token) await call('auth_delete_session', { p_token_hash: sha256(token) });
    return { status: 200, body: { ok: true }, cookie: clear };
  }

  if ((action === 'password' && method === 'POST') || (action === 'account' && method === 'DELETE')) {
    const u = await currentUser(token, call);
    if (!u) throw new AuthError(401, '로그인이 필요합니다.');
    if (!(await bcrypt.compare(text(body.current_password).slice(0, 200), u.password_hash))) {
      throw new AuthError(403, '지금 비밀번호가 올바르지 않습니다.');
    }
    if (action === 'account') {
      await call('auth_delete_account', { p_user: u.id });
      return { status: 200, body: { ok: true }, cookie: clear };
    }
    const hash = await bcrypt.hash(newPassword(body.new_password), COST);
    await call('auth_set_password', { p_user: u.id, p_hash: hash });
    return { status: 200, body: { ok: true }, cookie: clear };
  }

  return null;
}
