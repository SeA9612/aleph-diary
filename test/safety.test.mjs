// 공개 파일 점검: 화면 코드에 innerHTML류·비밀값이 없고, 첫 화면에 공개 범위 안내가 있다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const pub = join(root, 'public');
const files = readdirSync(pub).map((f) => [f, readFileSync(join(pub, f), 'utf8')]);
const NOTICE = '지금은 로그인이 없어 링크를 아는 사람은 누구나 볼 수 있습니다. 남이 봐도 괜찮은 내용만 넣으세요';

test('C82 첫 화면(index.html)에 공개 범위 안내 문구가 그대로 있다', () => {
  const html = readFileSync(join(pub, 'index.html'), 'utf8');
  assert.ok(html.includes(NOTICE));
});

test('C57 화면 코드는 HTML 문자열로 그리지 않는다', () => {
  for (const [name, src] of files.filter(([f]) => f.endsWith('.js') || f.endsWith('.html'))) {
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/, name);
  }
});

test('C58 공개 파일에 비밀값·DB 주소가 없다', () => {
  for (const [name, src] of files) {
    assert.doesNotMatch(src, /sb_secret_|sb_publishable_|service_role|SUPABASE_|supabase\.co|eyJhbGciOi/, name);
  }
});

test('CSP가 외부 스크립트와 인라인 스크립트를 막는다', () => {
  const v = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
  const csp = v.headers[0].headers.find((x) => x.key === 'Content-Security-Policy').value;
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  const html = readFileSync(join(pub, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)/, '인라인 스크립트 없음');
  assert.doesNotMatch(html, /\son[a-z]+=/i, '인라인 이벤트 없음');
});
