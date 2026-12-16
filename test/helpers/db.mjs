// 시험용 Postgres(PGlite, 메모리 안에서 돌아감)에 sql/ 파일을 그대로 올린다.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const SQL_FILES = ['01_schema.sql', '02_functions.sql', '03_grants.sql', '04_auth.sql'];

export async function freshDb() {
  const db = new PGlite();
  await db.exec('create role anon; create role authenticated; create role service_role bypassrls;');
  for (const f of SQL_FILES) {
    await db.exec(readFileSync(new URL(`../../sql/${f}`, import.meta.url), 'utf8'));
  }
  // 함수 이름과 인자로 부르는 도우미. 반환값은 jsonb를 풀어 둔 객체.
  async function call(fn, ...args) {
    const params = args.map((_, i) => `$${i + 1}`).join(', ');
    const res = await db.query(`select ${fn}(${params}) as r`, args.map((a) =>
      a !== null && typeof a === 'object' ? JSON.stringify(a) : a));
    return res.rows[0].r;
  }
  async function fails(fn, ...args) {
    try {
      await call(fn, ...args);
    } catch (e) {
      return e;
    }
    throw new Error(`${fn} 이(가) 실패해야 하는데 성공했습니다`);
  }
  // supabase-js의 rpc와 같은 모양(이름 있는 인자 → { data, error }).
  async function rpc(fn, args) {
    const names = Object.keys(args);
    const sql = `select ${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`;
    try {
      const res = await db.query(sql, names.map((n) => (args[n] !== null && typeof args[n] === 'object' ? JSON.stringify(args[n]) : args[n])));
      return { data: res.rows[0].r, error: null };
    } catch (e) {
      return { data: null, error: { code: e.code, message: e.message } };
    }
  }
  return { db, call, fails, rpc };
}
