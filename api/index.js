// Vercel 서버 함수: /api/* 요청을 모두 받아 lib/router.mjs로 넘긴다.
// Supabase 주소와 비밀키는 Vercel 환경변수에만 있고, 브라우저에는 절대 보내지 않는다.
import { createClient } from '@supabase/supabase-js';
import { handle } from '../lib/router.mjs';

let client = null;

function getRpc() {
  // 붙여 넣을 때 딸려 온 앞뒤 공백·줄바꿈은 지운다(남아 있으면 요청 머리글에 넣지 못한다).
  const url = (process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SECRET_KEY || '').replace(/\s+/g, '');
  if (!url || !key) return null;
  if (!client) {
    client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return (fn, args) => client.rpc(fn, args);
}

export function pathOf(request) {
  const fromQuery = request.query?.path;
  if (typeof fromQuery === 'string' && fromQuery !== '') return fromQuery;
  if (Array.isArray(fromQuery)) return fromQuery.join('/');
  try {
    return new URL(request.url || '/', 'http://localhost').pathname;
  } catch {
    return '';
  }
}

export default async function handler(request, response) {
  let body;
  try { body = request.body; } catch { body = '\u0000invalid'; }
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  const query = { ...(request.query || {}) };
  delete query.path;

  const out = await handle({ method: request.method, path: pathOf(request), query, headers: request.headers, body }, getRpc());
  for (const [k, v] of Object.entries(out.headers)) response.setHeader(k, v);
  response.status(out.status).send(JSON.stringify(out.body));
}
