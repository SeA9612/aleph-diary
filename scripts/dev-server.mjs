// 내 컴퓨터에서 확인용 서버: public/ 화면 + /api (Supabase 대신 PGlite, .devdb/ 폴더에 저장).
// 배포에는 쓰이지 않는다. 실행: npm run dev  → http://localhost:5173
// DEV_DB=memory 로 실행하면 저장하지 않는다.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { handle } from '../lib/router.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const pub = join(root, 'public');
const PORT = Number(process.env.PORT || 5173);
const dataDir = process.env.DEV_DB === 'memory' ? undefined : join(root, '.devdb');
const fresh = !dataDir || !existsSync(dataDir);

const db = new PGlite(dataDir);
if (fresh) {
  await db.exec('create role anon; create role authenticated; create role service_role bypassrls;');
}
// 함수는 매번 다시 올려 최신 SQL을 반영한다(표는 if not exists).
for (const f of ['01_schema.sql', '02_functions.sql', '03_grants.sql', '04_auth.sql']) {
  await db.exec(readFileSync(join(root, 'sql', f), 'utf8'));
}

async function rpc(fn, args) {
  const names = Object.keys(args);
  const sql = `select ${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`;
  const values = names.map((n) => (args[n] !== null && typeof args[n] === 'object' ? JSON.stringify(args[n]) : args[n]));
  try {
    const res = await db.query(sql, values);
    return { data: res.rows[0].r, error: null };
  } catch (e) {
    return { data: null, error: { code: e.code, message: e.message } };
  }
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json',
};
const vercel = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
const securityHeaders = Object.fromEntries(vercel.headers[0].headers.map((h) => [h.key, h.value]));

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  for (const [k, v] of Object.entries(securityHeaders)) res.setHeader(k, v);
  if (url.pathname.startsWith('/api/')) {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const query = Object.fromEntries(url.searchParams);
    const out = await handle({ method: req.method, path: url.pathname, query, headers: req.headers, body: raw }, rpc);
    res.writeHead(out.status, out.headers);
    res.end(JSON.stringify(out.body));
    return;
  }
  let p = normalize(decodeURIComponent(url.pathname)).replace(/^[/\\]+/, '');
  if (p === '' || p === '.' || !extname(p)) p = 'index.html';
  const file = join(pub, p);
  if (!file.startsWith(pub)) { res.writeHead(403).end(); return; }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('없는 파일');
  }
}).listen(PORT, () => console.log(`확인용 서버: http://localhost:${PORT}  (DB: ${dataDir ?? '메모리'})`));
