// Plan-Do-See 다이어리 화면.
// 안전 규칙: 사용자가 쓴 글은 textContent로만 넣는다(HTML 문자열로 그리지 않음). 서버 비밀값은 이 파일에 없다.

import { OBSERVATION, observe } from './observe.js';

const app = document.getElementById('app');
const flashBox = document.getElementById('flash');
const nav = document.getElementById('nav');
const logoutButton = document.getElementById('logout');
const accountLink = document.getElementById('account-link');
const observeLink = document.getElementById('observe-link');

// 'public' = 과제 6 공개 주소(로그인 없음), 'auth' = 로그인해야 쓰는 주소. 서버가 알려 준다.
const session = { mode: null, user: null };

// ───────────── 도우미 ─────────────

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

async function api(method, path, body, headers = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* 본문 없음 */ }
  // 로그인이 끝난 상태면(만료·로그아웃) 로그인 화면으로 바꾼다.
  if (res.status === 401 && !path.startsWith('/auth/') && session.user) { session.user = null; setTimeout(render, 0); }
  if (!res.ok) throw new Error(data?.error || `요청 실패 (${res.status})`);
  return data;
}

let flashTimer;
function flash(msg, kind = 'ok') {
  flashBox.hidden = false;
  flashBox.className = `flash ${kind}`;
  flashBox.textContent = msg;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { flashBox.hidden = true; }, kind === 'error' ? 8000 : 3500);
}

const PRI = { 1: '높음', 2: '보통', 3: '낮음' };

function minutes(m) {
  const n = Number(m) || 0;
  const sign = n < 0 ? '−' : n > 0 ? '' : '';
  const a = Math.abs(n);
  const hh = Math.floor(a / 60);
  const mm = a % 60;
  const txt = hh && mm ? `${hh}시간 ${mm}분` : hh ? `${hh}시간` : `${mm}분`;
  return `${sign}${txt}`;
}
function signedMinutes(m) {
  const n = Number(m) || 0;
  return n > 0 ? `+${minutes(n)}` : minutes(n);
}

const seoulFmt = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hour12: false,
});
function when(ts) { return ts ? seoulFmt.format(new Date(ts)) : '—'; }

// 지금 서울 시각을 datetime-local 입력값 형식으로
function seoulNowInput(offsetMin = 0) {
  const d = new Date(Date.now() + offsetMin * 60000);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}`;
}
function seoulToday() { return seoulNowInput().slice(0, 10); }

function field(label, input, hint) {
  return h('label', { class: 'field' }, h('span', { class: 'label', text: label }), input, hint ? h('small', { class: 'hint', text: hint }) : null);
}
function input(name, props = {}) { return h('input', { name, ...props }); }
function prioritySelect(name, value) {
  return h('select', { name }, [1, 2, 3].map((p) => h('option', { value: String(p), selected: Number(value) === p, text: `${p} · ${PRI[p]}` })));
}
function formData(form) {
  const out = {};
  for (const [k, v] of new FormData(form).entries()) out[k] = typeof v === 'string' ? v.trim() : v;
  return out;
}
function numberOrNull(v) { return v === '' || v === undefined ? null : Number(v); }

function onSubmit(handler) {
  return async (ev) => {
    ev.preventDefault();
    const form = ev.currentTarget;
    const btn = form.querySelector('button[type=submit]');
    if (btn) btn.disabled = true;
    try {
      await handler(form);
    } catch (e) {
      flash(e.message, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  };
}

function badge(text, kind = '') { return h('span', { class: `badge ${kind}`, text }); }

// ───────────── 라우팅 (#/주소?조건) ─────────────

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, qs = ''] = raw.split('?');
  return { segs: path.split('/').filter(Boolean), query: new URLSearchParams(qs) };
}

// 화면 위쪽(안내문·메뉴)을 지금 상태에 맞춘다.
function chrome() {
  const signedIn = session.mode === 'auth' && Boolean(session.user);
  document.getElementById('public-notice').hidden = session.mode === 'auth';
  nav.hidden = session.mode === 'auth' && !signedIn;
  accountLink.hidden = !signedIn;
  observeLink.hidden = !signedIn;
  logoutButton.hidden = !signedIn;
}

let renderCount = 0;
async function render() {
  const turn = ++renderCount; // 늦게 끝난 옛 화면이 새 화면을 덮지 않게 한다
  const { segs, query } = parseHash();
  try {
    if (!session.mode) Object.assign(session, await api('GET', '/auth/me'));
    chrome();
    let view;
    // 로그인하지 않았으면 어떤 주소를 열어도 로그인 화면만 보인다.
    if (session.mode === 'auth' && !session.user) view = loginView();
    else if (segs[0] === 'account' && session.mode === 'auth') view = accountView();
    else if (segs[0] === 'observe' && session.mode === 'auth') view = await observeView();
    else if (segs.length === 0) view = await homeView();
    else if (segs[0] === 'plans' && segs.length === 2) view = await planView(segs[1], query);
    else if (segs[0] === 'plans' && segs[2] === 'evidence' && segs.length === 4) view = await evidenceView(segs[1], segs[3]);
    else if (segs[0] === 'todos' && segs.length === 2) view = await todoView(segs[1]);
    else if (segs[0] === 'new-plan') view = await newPlanView(query);
    else view = h('section', {}, h('h1', { text: '없는 화면입니다' }), h('a', { href: '#/', text: '계획 목록으로' }));
    if (turn === renderCount) app.replaceChildren(view);
  } catch (e) {
    if (turn !== renderCount) return;
    app.replaceChildren(h('section', { class: 'card' },
      h('h1', { text: '화면을 불러오지 못했습니다' }),
      h('p', { class: 'error', text: e.message }),
      h('a', { href: '#/', text: '계획 목록으로' })));
  }
}
window.addEventListener('hashchange', () => { render().then(() => window.scrollTo(0, 0)); });

// ───────────── 로그인·계정 ─────────────

// 로그인 상태가 바뀐 뒤 화면을 다시 그린다.
async function refreshSession() {
  Object.assign(session, await api('GET', '/auth/me'));
  await render();
}

const loginIdField = () => field('아이디', input('login_id', { required: true, minlength: 3, maxlength: 64, autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false' }), '영문·숫자·_ . @ - 로 3~64자');
const passwordField = (name, label, autocomplete, hint) => field(label, input(name, { type: 'password', required: true, maxlength: 72, autocomplete }), hint);

function newPasswordFields(label) {
  return [
    passwordField('new_password', label, 'new-password', '8자 이상'),
    passwordField('new_password_again', `${label} 확인`, 'new-password'),
  ];
}
function readNewPassword(form) {
  const d = new FormData(form);
  if (d.get('new_password') !== d.get('new_password_again')) throw new Error('새 비밀번호 두 칸이 서로 다릅니다.');
  return d.get('new_password');
}

function loginView() {
  return h('section', { class: 'auth' },
    h('h1', { text: '로그인' }),
    h('p', { class: 'lead', text: '내 기록은 로그인한 뒤에만 보입니다.' }),
    h('form', { class: 'form card', method: 'post', onsubmit: onSubmit(async (form) => {
      const d = new FormData(form); // 비밀번호는 앞뒤 공백도 그대로 보낸다
      await api('POST', '/auth/login', { login_id: d.get('login_id'), password: d.get('password') });
      await refreshSession();
    }) },
      loginIdField(),
      passwordField('password', '비밀번호', 'current-password'),
      h('button', { type: 'submit', class: 'primary', text: '로그인' })),
    h('details', { class: 'card' },
      h('summary', { text: '처음이면 가입하기' }),
      h('form', { class: 'form', method: 'post', onsubmit: onSubmit(async (form) => {
        const password = readNewPassword(form);
        await api('POST', '/auth/signup', { login_id: new FormData(form).get('login_id'), password });
        flash('가입했습니다.');
        await refreshSession();
      }) },
        loginIdField(),
        newPasswordFields('비밀번호'),
        h('button', { type: 'submit', class: 'primary', text: '가입하기' }))));
}

function accountView() {
  return h('section', { class: 'auth' },
    h('p', {}, h('a', { href: '#/', text: '← 계획 목록' })),
    h('h1', { text: '내 계정' }),
    h('p', { class: 'muted', text: `아이디 ${session.user.login_id} · 이 로그인은 ${when(session.user.expires_at)}에 만료됩니다.` }),
    h('p', {}, h('a', { class: 'button-link', href: '/api/export', download: true, text: '내 자료 전체 내보내기(JSON)' })),
    h('form', { class: 'form card', method: 'post', onsubmit: onSubmit(async (form) => {
      const next = readNewPassword(form);
      await api('POST', '/auth/password', { current_password: new FormData(form).get('current_password'), new_password: next });
      flash('비밀번호를 바꿨습니다. 모든 기기에서 로그아웃되었으니 새 비밀번호로 로그인하세요.');
      session.user = null;
      location.hash = '#/';
      await refreshSession();
    }) },
      h('h2', { text: '비밀번호 바꾸기' }),
      passwordField('current_password', '지금 비밀번호', 'current-password'),
      newPasswordFields('새 비밀번호'),
      h('button', { type: 'submit', class: 'primary', text: '비밀번호 바꾸기' })),
    h('form', { class: 'form card', method: 'post', onsubmit: onSubmit(async (form) => {
      if (!confirm('계정과 내 자료를 모두 지웁니다. 되돌릴 수 없습니다. 계속할까요?')) return;
      await api('DELETE', '/auth/account', { current_password: new FormData(form).get('current_password') });
      flash('계정과 자료를 지웠습니다.');
      session.user = null;
      location.hash = '#/';
      await refreshSession();
    }) },
      h('h2', { text: '계정 삭제' }),
      h('p', { class: 'small', text: '계정을 삭제하면 계획·할 일·실행 기록·회고·수정 이력이 모두 함께 지워지고 되돌릴 수 없습니다. 먼저 내보내기를 해 두세요.' }),
      passwordField('current_password', '지금 비밀번호', 'current-password'),
      h('button', { type: 'submit', class: 'danger', text: '계정과 자료 삭제' })));
}

logoutButton.addEventListener('click', async () => {
  try {
    await api('POST', '/auth/logout');
    session.user = null;
    location.hash = '#/';
    await refreshSession();
  } catch (e) { flash(e.message, 'error'); }
});

// ───────────── 5일 관찰 ─────────────

async function observeView() {
  const o = observe(await api('GET', '/export'));
  const rule = OBSERVATION;
  const table = (heads, rows) => h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, heads.map((x) => h('th', { text: x })))), h('tbody', {}, rows)));

  return h('section', {},
    h('p', {}, h('a', { href: '#/', text: '← 계획 목록' })),
    h('h1', { text: '5일 관찰' }),
    h('div', { class: 'callout' },
      h('p', {}, h('strong', { text: '질문: ' }), rule.question),
      h('p', {}, h('strong', { text: '지표·단위: ' }), `${rule.metric} (${rule.unit}) · ${rule.start}부터 기록이 있는 ${rule.days}일`)),
    h('div', { class: 'card' },
      h('h2', { text: `날짜별 값 (${o.days.length}/${rule.days}일)` }),
      o.days.length === 0 ? h('p', { class: 'muted', text: '아직 관찰 기간의 실행 기록이 없습니다. 할 일에 「실행 기록」을 남기면 여기에 더해집니다.' })
        : table(['일차', '날짜', '기록 수', '합계'], o.days.map((d) => h('tr', {},
          h('td', { text: `${d.n}일차` }), h('td', { text: `${d.date} (${d.weekday})` }),
          h('td', { class: 'num', text: `${d.logs.length}건` }), h('td', { class: 'num', text: `${d.minutes}분` })))),
      h('p', {}, h('strong', { text: `합계 ${o.total}분 · 하루 평균 ${o.average}분` }), ` (${o.total} ÷ ${o.days.length || 0}일)`),
      o.weeks.map((w) => h('p', { class: 'small muted', text: `${w.start}(월) 시작 주: ${w.minutes}분` })),
      o.duplicates ? h('p', { class: 'small', text: `중복이라 한 번만 더한 기록 ${o.duplicates}건` }) : null),
    o.days.map((d) => h('div', { class: 'card' },
      h('h2', { text: `${d.n}일차 근거 기록` }),
      table(['할 일', '시작', '종료', '실제 소요'], d.logs.map((l) => h('tr', {},
        h('td', {}, h('a', { href: `#/todos/${l.todo_id}`, text: l.todo_title })),
        h('td', { text: when(l.started_at) }), h('td', { text: when(l.ended_at) }),
        h('td', { class: 'num' }, `${l.actual_minutes}분`, l.long ? badge('확인', 'warn') : null)))))),
    h('div', { class: 'card' },
      h('h2', { text: '계산 규칙' }),
      h('dl', { class: 'facts' }, rule.rules.map(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })]))));
}

// ───────────── 계획 목록 ─────────────

function planForm(values = {}, submitText = '계획 저장') {
  return [
    field('계획 이름', input('title', { required: true, maxlength: 100, value: values.title ?? '', placeholder: '예: 발로란트 에임 연습 2주' })),
    h('div', { class: 'row' },
      field('시작일', input('period_start', { type: 'date', required: true, value: values.period_start ?? seoulToday() })),
      field('종료일', input('period_end', { type: 'date', required: true, value: values.period_end ?? '' })),
      field('우선순위', prioritySelect('priority', values.priority ?? 2)),
      field('예상 시간(분)', input('estimated_minutes', { type: 'number', min: 1, max: 100000, step: 1, required: true, value: values.estimated_minutes ?? '' }), '정수 분'),
    ),
    field('성공 기준', h('textarea', { name: 'success_criteria', required: true, maxlength: 500, rows: 2, placeholder: '무엇이 되면 성공인지 숫자로', text: values.success_criteria ?? '' })),
    h('button', { type: 'submit', class: 'primary', text: submitText }),
  ];
}
function planPayload(form) {
  const d = formData(form);
  return { ...d, priority: Number(d.priority), estimated_minutes: numberOrNull(d.estimated_minutes) };
}

async function homeView() {
  const plans = await api('GET', '/plans');
  const list = plans.length === 0
    ? h('p', { class: 'muted', text: '아직 계획이 없습니다. 아래에서 지금 실제로 하고 있는 일 하나를 계획으로 등록하세요.' })
    : h('ul', { class: 'plan-list' }, plans.map((p) => h('li', {},
        h('a', { class: 'plan-item', href: `#/plans/${p.id}` },
          h('strong', { text: p.title }),
          h('span', { class: 'muted', text: `${p.period_start} ~ ${p.period_end}` }),
          h('span', {}, badge(`우선순위 ${PRI[p.priority]}`), ' ', badge(`할 일 ${p.done_count}/${p.todo_count} 완료`), ' ',
            p.version > 1 ? badge(`${p.version}판`, 'soft') : null, ' ',
            p.applied_retro_id ? badge('개선점 반영', 'good') : null)))));

  return h('section', {},
    h('h1', { text: '계획 목록' }),
    h('p', { class: 'lead', text: '계획(Plan) → 실행(Do) → 회고(See)를 이어서, 내 계획이 어느 쪽으로 반복해서 빗나가는지 확인합니다.' }),
    list,
    h('details', { class: 'card', open: plans.length === 0 },
      h('summary', { text: '새 계획 만들기' }),
      h('form', { class: 'form', onsubmit: onSubmit(async (form) => {
        const p = await api('POST', '/plans', planPayload(form));
        flash('계획을 저장했습니다.');
        location.hash = `#/plans/${p.id}`;
      }) }, planForm())),
    h('p', { class: 'muted small' },
      '데이터는 서버 데이터베이스에 저장됩니다. 상단의 ', h('a', { href: '/api/export', download: true, text: '전체 내보내기' }),
      '로 모든 기록을 JSON 파일 하나로 받을 수 있습니다.'));
}

// ───────────── 새 계획(회고 개선점 반영) ─────────────

async function newPlanView(query) {
  const fromPlan = query.get('from_plan');
  const fromRetro = query.get('from_retro');
  let prev = null; let retro = null;
  if (fromPlan && fromRetro) {
    prev = await api('GET', `/plans/${encodeURIComponent(fromPlan)}`);
    retro = prev.retros.find((r) => r.id === fromRetro) || null;
  }
  const base = prev?.plan;
  return h('section', {},
    h('p', {}, h('a', { href: base ? `#/plans/${base.id}` : '#/', text: '← 돌아가기' })),
    h('h1', { text: '다음 계획 만들기' }),
    retro ? h('div', { class: 'callout good' },
      h('strong', { text: '반영할 개선점' }), h('p', { text: retro.improvement }),
      h('small', { class: 'muted', text: `「${base.title}」 회고 (${when(retro.created_at)})에서 정함` })) : null,
    h('form', { class: 'form card', onsubmit: onSubmit(async (form) => {
      const body = planPayload(form);
      if (retro) { body.applied_retro_id = retro.id; body.applied_improvement = retro.improvement; }
      const p = await api('POST', '/plans', body);
      flash('다음 계획을 저장했습니다. 개선점이 연결되었습니다.');
      location.hash = `#/plans/${p.id}`;
    }) }, planForm(base ? {
      title: `${base.title} (다음)`, priority: base.priority, estimated_minutes: base.estimated_minutes,
      success_criteria: base.success_criteria, period_start: seoulToday(),
    } : {}, '다음 계획 저장')));
}

// ───────────── 계획 상세 ─────────────

const METRICS = [
  ['plan_count', '계획 수', (v) => `${v}개`],
  ['done_count', '완료 수', (v) => `${v}개`],
  ['delayed_count', '지연 수', (v) => `${v}개`],
  ['blocked_count', '막힘 수', (v) => `${v}개`],
  ['estimated_minutes', '예상 시간', minutes],
  ['actual_minutes', '실제 시간', minutes],
  ['diff_minutes', '차이(실제−예상)', signedMinutes],
];

const SORTS = [
  ['due_date', '마감일'], ['priority', '우선순위'], ['created_at', '만든 시각'],
  ['updated_at', '고친 시각'], ['title', '제목'], ['estimated_minutes', '예상 시간'],
];
const VIEWS = [
  ['all', '전체'], ['open', '진행 중'], ['done', '완료'], ['delayed', '지연'], ['blocked', '막힘'], ['logged', '실행 기록 있음'],
];

async function planView(id, query) {
  const filter = {};
  for (const k of ['q', 'view', 'priority', 'tag', 'due_from', 'due_to', 'sort', 'order']) {
    if (query.get(k)) filter[k] = query.get(k);
  }
  const qs = new URLSearchParams(filter).toString();
  const [full, metrics, todos] = await Promise.all([
    api('GET', `/plans/${encodeURIComponent(id)}`),
    api('GET', `/plans/${encodeURIComponent(id)}/metrics`),
    api('GET', `/plans/${encodeURIComponent(id)}/todos${qs ? `?${qs}` : ''}`),
  ]);
  const { plan } = full;

  return h('section', {},
    h('p', {}, h('a', { href: '#/', text: '← 계획 목록' })),
    h('h1', { text: plan.title }),
    full.applied_from ? h('div', { class: 'callout good' },
      h('strong', { text: '회고에서 가져온 개선점: ' }), full.applied_from.improvement, ' ',
      h('a', { href: `#/plans/${full.applied_from.from_plan_id}`, text: `(「${full.applied_from.from_plan_title}」 회고)` })) : null,
    planInfo(plan),
    revisionsBlock(plan, full.revisions),
    todosBlock(plan, todos, filter),
    metricsBlock(plan, metrics),
    retrosBlock(plan, full));
}

function planInfo(plan) {
  return h('div', { class: 'card' },
    h('dl', { class: 'facts' },
      h('dt', { text: '기간' }), h('dd', { text: `${plan.period_start} ~ ${plan.period_end}` }),
      h('dt', { text: '우선순위' }), h('dd', { text: `${plan.priority} · ${PRI[plan.priority]}` }),
      h('dt', { text: '예상 시간' }), h('dd', { text: `${minutes(plan.estimated_minutes)} (${plan.estimated_minutes}분)` }),
      h('dt', { text: '성공 기준' }), h('dd', { text: plan.success_criteria }),
      h('dt', { text: '판' }), h('dd', { text: `${plan.version}판 · 마지막 수정 ${when(plan.updated_at)}` })),
    h('details', {},
      h('summary', { text: '계획 고치기 (고쳐도 이전 판은 이력에 남습니다)' }),
      h('form', { class: 'form', onsubmit: onSubmit(async (form) => {
        const r = await api('PATCH', `/plans/${plan.id}`, planPayload(form));
        flash(r.unchanged ? '바뀐 내용이 없어 새 판을 만들지 않았습니다.' : `${r.version}판으로 저장했습니다. 이전 판은 이력에 남았습니다.`);
        render();
      }) }, planForm(plan, '고친 내용 저장'))));
}

function revisionsBlock(plan, revisions) {
  const first = revisions[0];
  return h('details', { class: 'card', id: 'revisions' },
    h('summary', { text: `계획 수정 이력 (${revisions.length}판)` }),
    first && plan.version > 1 ? h('p', { class: 'small' },
      h('strong', { text: '처음 계획(1판)과 지금 비교: ' }),
      `예상 ${minutes(first.estimated_minutes)} → ${minutes(plan.estimated_minutes)}, `,
      `기간 ${first.period_start}~${first.period_end} → ${plan.period_start}~${plan.period_end}`) : null,
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['판', '저장 시각', '이름', '기간', '우선순위', '예상 시간', '성공 기준'].map((t) => h('th', { text: t })))),
      h('tbody', {}, revisions.map((r) => h('tr', { class: r.version === 1 ? 'first' : '' },
        h('td', { text: r.version === 1 ? '1판 (처음)' : `${r.version}판` }),
        h('td', { text: when(r.changed_at) }),
        h('td', { text: r.title }),
        h('td', { text: `${r.period_start} ~ ${r.period_end}` }),
        h('td', { text: PRI[r.priority] }),
        h('td', { text: `${r.estimated_minutes}분` }),
        h('td', { text: r.success_criteria })))))));
}

function metricsBlock(plan, m) {
  return h('div', { class: 'card', id: 'metrics' },
    h('h2', { text: '회고(See) · 집계' }),
    h('p', { class: 'muted small', text: `이 계획의 삭제하지 않은 할 일 기준 · 지연은 서울 기준 오늘(${m.today})보다 마감일이 앞선 미완료 할 일 · 값을 누르면 근거 기록으로 이동합니다.` }),
    h('div', { class: 'metrics' }, METRICS.map(([key, label, fmt]) =>
      h('a', { class: `metric ${key === 'diff_minutes' ? (m[key] > 0 ? 'over' : m[key] < 0 ? 'under' : '') : ''}`, href: `#/plans/${plan.id}/evidence/${key}` },
        h('span', { class: 'm-label', text: label }),
        h('span', { class: 'm-value', text: fmt(m[key]) }),
        h('span', { class: 'm-link', text: '근거 보기 →' })))));
}

function todosBlock(plan, data, filter) {
  const setFilter = (form) => {
    const d = formData(form);
    const qs = new URLSearchParams(Object.entries(d).filter(([, v]) => v && v !== 'all')).toString();
    location.hash = `#/plans/${plan.id}${qs ? `?${qs}` : ''}`;
  };
  const filterForm = h('form', { class: 'filters', onsubmit: (ev) => { ev.preventDefault(); setFilter(ev.currentTarget); } },
    field('검색 (제목·태그)', input('q', { type: 'search', value: filter.q ?? '', maxlength: 100 })),
    field('보기', h('select', { name: 'view' }, VIEWS.map(([v, t]) => h('option', { value: v, selected: (filter.view ?? 'all') === v, text: t })))),
    field('우선순위', h('select', { name: 'priority' }, h('option', { value: '', text: '전체' }),
      [1, 2, 3].map((p) => h('option', { value: String(p), selected: String(filter.priority ?? '') === String(p), text: PRI[p] })))),
    field('태그', input('tag', { value: filter.tag ?? '', maxlength: 20, placeholder: '정확히 일치' })),
    field('마감일 부터', input('due_from', { type: 'date', value: filter.due_from ?? '' })),
    field('마감일 까지', input('due_to', { type: 'date', value: filter.due_to ?? '' })),
    field('정렬 기준', h('select', { name: 'sort' }, SORTS.map(([v, t]) => h('option', { value: v, selected: (filter.sort ?? 'due_date') === v, text: t })))),
    field('방향', h('select', { name: 'order' },
      h('option', { value: 'asc', selected: (filter.order ?? 'asc') === 'asc', text: '오름차순' }),
      h('option', { value: 'desc', selected: filter.order === 'desc', text: '내림차순' }))),
    h('div', { class: 'filter-actions' },
      h('button', { type: 'submit', text: '적용' }),
      h('a', { class: 'button-link', href: `#/plans/${plan.id}`, text: '초기화' })));

  const rows = data.items.map((t) => todoRow(t));
  // 할 일이 하나도 없으면 검색 칸 대신 입력 칸을 펼쳐 둔다(처음 쓰는 사람이 입력 칸을 못 찾던 문제).
  const filtered = Object.keys(filter).length > 0;
  const empty = data.items.length === 0 && !filtered;
  const addForm = h('details', { class: 'sub add-todo', open: empty },
    h('summary', { text: '+ 할 일 추가' }),
    h('form', { class: 'form', onsubmit: onSubmit(async (form) => {
      await api('POST', `/plans/${plan.id}/todos`, todoPayload(form));
      flash('할 일을 추가했습니다. 한 다음에는 그 줄의 「실행 기록」을 눌러 적으세요.');
      render();
    }) }, todoForm({}, '할 일 추가')));
  return h('div', { class: 'card', id: 'todos' },
    h('h2', { text: `실행(Do) · 할 일 ${empty ? '' : `(${data.items.length}개 표시)`}`.trim() }),
    h('p', { class: 'muted small', text: '① 할 일을 추가하고 → ② 실제로 한 다음 그 줄의 「실행 기록」에 시작·끝 시각과 막힌 점을 적고 → ③ 끝나면 「완료」를 누릅니다.' }),
    addForm,
    empty ? null : filterForm,
    empty ? null : h('p', { class: 'sort-label' }, h('strong', { text: '정렬: ' }), data.sort.label),
    empty ? null : data.items.length === 0 ? h('p', { class: 'muted', text: '조건에 맞는 할 일이 없습니다.' }) :
      h('div', { class: 'table-wrap' }, h('table', { class: 'todos' },
        h('thead', {}, h('tr', {}, ['상태', '할 일', '마감일', '우선순위', '태그', '예상', '실제', ''].map((x) => h('th', { text: x })))),
        h('tbody', {}, rows))));
}

function todoForm(v = {}, submitText) {
  return [
    field('할 일', input('title', { required: true, maxlength: 200, value: v.title ?? '', placeholder: '예: 에임 연습장 그리드샷 30분' })),
    h('div', { class: 'row' },
      field('마감일', input('due_date', { type: 'date', required: true, value: v.due_date ?? seoulToday() })),
      field('우선순위', prioritySelect('priority', v.priority ?? 2)),
      field('예상 시간(분)', input('estimated_minutes', { type: 'number', min: 0, max: 100000, step: 1, required: true, value: v.estimated_minutes ?? '' })),
      field('태그', input('tags', { value: (v.tags ?? []).join(', '), placeholder: '쉼표로 구분, 최대 10개' }))),
    h('button', { type: 'submit', class: 'primary', text: submitText }),
  ];
}
function todoPayload(form) {
  const d = formData(form);
  return { ...d, priority: Number(d.priority), estimated_minutes: numberOrNull(d.estimated_minutes) };
}

// 완료 버튼: 화면을 그릴 때 만든 식별 키 하나를 계속 쓴다 → 두 번 눌러도 서버에서 한 건만 남는다.
function completeButton(todo, small = false) {
  if (todo.status === 'done') {
    return h('button', { type: 'button', class: small ? 'small' : '', text: '완료 취소', onclick: async (ev) => {
      ev.currentTarget.disabled = true;
      try { await api('POST', `/todos/${todo.id}/uncomplete`); flash('진행 중으로 되돌렸습니다.'); render(); } catch (e) { flash(e.message, 'error'); }
    } });
  }
  const key = crypto.randomUUID();
  return h('button', { type: 'button', class: `primary ${small ? 'small' : ''}`, text: '완료', onclick: async () => {
    try {
      const r = await api('POST', `/todos/${todo.id}/complete`, null, { 'Idempotency-Key': key });
      flash(r.duplicate ? '이미 완료로 기록되어 있어 새 기록을 만들지 않았습니다.' : '완료로 기록했습니다.');
      render();
    } catch (e) { flash(e.message, 'error'); }
  } });
}

function todoRow(t) {
  return h('tr', { class: t.status === 'done' ? 'done' : '' },
    h('td', {}, t.status === 'done' ? badge('완료', 'good') : badge('진행 중'),
      t.delayed ? badge('지연', 'warn') : null, t.blocked ? badge('막힘', 'bad') : null),
    h('td', {}, h('a', { href: `#/todos/${t.id}`, text: t.title })),
    h('td', { text: t.due_date }),
    h('td', { text: PRI[t.priority] }),
    h('td', {}, t.tags.map((tag) => h('span', { class: 'tag', text: tag }))),
    h('td', { class: 'num', text: minutes(t.estimated_minutes) }),
    h('td', { class: 'num', text: `${minutes(t.actual_minutes)} (${t.log_count}건)` }),
    h('td', { class: 'row-actions' },
      h('a', { class: 'button-link small', href: `#/todos/${t.id}`, text: '실행 기록' }),
      completeButton(t, true)));
}

function retrosBlock(plan, full) {
  return h('div', { class: 'card', id: 'retros' },
    h('h2', { text: '회고(See) · 다음 계획' }),
    full.next_plans.length ? h('div', { class: 'callout good' },
      h('strong', { text: '이 계획의 회고를 반영한 다음 계획: ' }),
      full.next_plans.map((n, i) => [i ? ', ' : '', h('a', { href: `#/plans/${n.id}`, text: n.title }), ` — 「${n.applied_improvement ?? ''}」`])) : null,
    full.retros.length === 0 ? h('p', { class: 'muted', text: '아직 회고가 없습니다. 집계를 보고 계획이 어디서 빗나갔는지 적어 보세요.' }) :
      h('ul', { class: 'retros' }, full.retros.map((r) => h('li', {},
        h('div', { class: 'muted small', text: `${when(r.created_at)} · 그때 집계: 할 일 ${r.metrics_snapshot.plan_count}, 완료 ${r.metrics_snapshot.done_count}, 지연 ${r.metrics_snapshot.delayed_count}, 막힘 ${r.metrics_snapshot.blocked_count}, 차이 ${signedMinutes(r.metrics_snapshot.diff_minutes)}` }),
        h('p', { class: 'pre', text: r.note }),
        h('p', {}, h('strong', { text: '개선점: ' }), r.improvement),
        h('a', { class: 'button-link', href: `#/new-plan?from_plan=${plan.id}&from_retro=${r.id}`, text: '이 개선점으로 다음 계획 만들기 →' })))),
    h('details', { class: 'sub' },
      h('summary', { text: '회고 쓰기' }),
      h('form', { class: 'form', onsubmit: onSubmit(async (form) => {
        await api('POST', `/plans/${plan.id}/retros`, formData(form));
        flash('회고를 저장했습니다. 지금 집계 값도 함께 남겼습니다.');
        render();
      }) },
        field('회고 (무엇이 계획과 달랐나)', h('textarea', { name: 'note', required: true, maxlength: 2000, rows: 4 })),
        field('다음 계획에 반영할 개선점 한 줄', input('improvement', { required: true, maxlength: 200 })),
        h('button', { type: 'submit', class: 'primary', text: '회고 저장' }))));
}

// ───────────── 근거 기록 ─────────────

async function evidenceView(planId, metric) {
  const ev = await api('GET', `/plans/${encodeURIComponent(planId)}/evidence/${encodeURIComponent(metric)}`);
  const fmt = (METRICS.find(([k]) => k === metric) || [null, null, (v) => v])[2];
  const showDiff = metric === 'diff_minutes' || metric === 'estimated_minutes';
  const actualByTodo = {};
  for (const l of ev.logs) actualByTodo[l.todo_id] = (actualByTodo[l.todo_id] || 0) + l.actual_minutes;

  return h('section', {},
    h('p', {}, h('a', { href: `#/plans/${ev.plan.id}`, text: `← 「${ev.plan.title}」로 돌아가기` })),
    h('h1', {}, `근거 기록: ${ev.label} = `, h('span', { class: 'hl', text: fmt(ev.value) })),
    h('p', { class: 'callout' }, h('strong', { text: '계산 규칙: ' }), ev.rule),
    ev.todos.length ? h('div', { class: 'card' },
      h('h2', { text: `할 일 ${ev.todos.length}개` }),
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['할 일', '상태', '마감일', '예상', '실제', showDiff ? '차이' : null].filter(Boolean).map((x) => h('th', { text: x })))),
        h('tbody', {}, ev.todos.map((t) => h('tr', {},
          h('td', {}, h('a', { href: `#/todos/${t.id}`, text: t.title })),
          h('td', {}, t.status === 'done' ? badge('완료', 'good') : badge('진행 중'), t.delayed ? badge('지연', 'warn') : null, t.blocked ? badge('막힘', 'bad') : null),
          h('td', { text: t.due_date }),
          h('td', { class: 'num', text: minutes(t.estimated_minutes) }),
          h('td', { class: 'num', text: minutes(t.actual_minutes) }),
          showDiff ? h('td', { class: 'num', text: signedMinutes(t.actual_minutes - t.estimated_minutes) }) : null)))))) : null,
    ev.logs.length ? h('div', { class: 'card' },
      h('h2', { text: `실행 기록 ${ev.logs.length}건` }),
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['할 일', '시작', '종료', '실제 소요', '막힘 사유'].map((x) => h('th', { text: x })))),
        h('tbody', {}, ev.logs.map((l) => h('tr', {},
          h('td', {}, h('a', { href: `#/todos/${l.todo_id}`, text: l.todo_title })),
          h('td', { text: when(l.started_at) }),
          h('td', { text: when(l.ended_at) }),
          h('td', { class: 'num', text: minutes(l.actual_minutes) }),
          h('td', { text: l.blocker ?? '—' }))))))) : null,
    !ev.todos.length && !ev.logs.length ? h('p', { class: 'muted', text: '이 값에 해당하는 기록이 없습니다(값 0).' }) : null);
}

// ───────────── 할 일 상세 ─────────────

async function todoView(id) {
  const d = await api('GET', `/todos/${encodeURIComponent(id)}`);
  const t = d.todo;
  const deleted = Boolean(t.deleted_at);
  return h('section', {},
    h('p', {}, h('a', { href: `#/plans/${d.plan.id}`, text: `← 「${d.plan.title}」` })),
    h('h1', { text: t.title }),
    deleted ? h('div', { class: 'callout bad' }, `삭제한 할 일입니다(${when(t.deleted_at)}). 목록과 집계에서 빠져 있습니다. `,
      h('button', { type: 'button', text: '되살리기', onclick: async () => {
        try { await api('POST', `/todos/${t.id}/restore`); flash('되살렸습니다.'); render(); } catch (e) { flash(e.message, 'error'); }
      } })) : null,
    h('div', { class: 'card' },
      h('dl', { class: 'facts' },
        h('dt', { text: '상태' }), h('dd', {}, t.status === 'done' ? badge('완료', 'good') : badge('진행 중'), t.delayed ? badge('지연', 'warn') : null, t.blocked ? badge('막힘', 'bad') : null),
        h('dt', { text: '마감일' }), h('dd', { text: t.due_date }),
        h('dt', { text: '우선순위' }), h('dd', { text: PRI[t.priority] }),
        h('dt', { text: '태그' }), h('dd', {}, t.tags.length ? t.tags.map((x) => h('span', { class: 'tag', text: x })) : '—'),
        h('dt', { text: '예상 시간' }), h('dd', { text: `${minutes(t.estimated_minutes)} (${t.estimated_minutes}분)` }),
        h('dt', { text: '실제 시간' }), h('dd', { text: `${minutes(t.actual_minutes)} (실행 기록 ${t.log_count}건 합계)` })),
      deleted ? null : h('div', { class: 'actions' },
        completeButton(t),
        h('button', { type: 'button', class: 'danger', text: '삭제', onclick: async () => {
          if (!confirm('이 할 일을 삭제할까요? 목록과 집계에서 빠지고, 나중에 되살릴 수 있습니다.')) return;
          try { await api('DELETE', `/todos/${t.id}`); flash('삭제했습니다. 되살릴 수 있습니다.'); render(); } catch (e) { flash(e.message, 'error'); }
        } })),
      deleted ? null : h('details', {},
        h('summary', { text: '할 일 고치기' }),
        h('form', { class: 'form', onsubmit: onSubmit(async (form) => {
          await api('PATCH', `/todos/${t.id}`, todoPayload(form));
          flash('고친 내용을 저장했습니다.');
          render();
        }) }, todoForm(t, '저장')))),
    logsBlock(t, d.logs, deleted),
    d.completions.length ? h('details', { class: 'card' },
      h('summary', { text: `완료 기록 (${d.completions.length}건)` }),
      h('ul', {}, d.completions.map((c) => h('li', { text: `${when(c.completed_at)} 완료${c.undone_at ? ` → ${when(c.undone_at)} 완료 취소` : ' (현재 유효)'}` })))) : null);
}

function logsBlock(t, logs, deleted) {
  return h('div', { class: 'card', id: 'logs' },
    h('h2', { text: `실행 기록 (${logs.length}건)` }),
    h('p', { class: 'muted small', text: '실행 기록은 계획·할 일의 예상 값과 따로 저장됩니다. 시각은 서울 시간입니다.' }),
    logs.length === 0 ? h('p', { class: 'muted', text: '아직 실행 기록이 없습니다.' }) :
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['시작', '종료', '실제 소요', '막힘 사유', ''].map((x) => h('th', { text: x })))),
        h('tbody', {}, logs.map((l) => h('tr', {},
          h('td', { text: when(l.started_at) }),
          h('td', { text: when(l.ended_at) }),
          h('td', { class: 'num', text: minutes(l.actual_minutes) }),
          h('td', { text: l.blocker ?? '—' }),
          h('td', {}, h('button', { type: 'button', class: 'small danger', text: '지우기', onclick: async () => {
            if (!confirm('이 실행 기록을 지울까요? 되돌릴 수 없습니다.')) return;
            try { await api('DELETE', `/logs/${l.id}`); flash('실행 기록을 지웠습니다.'); render(); } catch (e) { flash(e.message, 'error'); }
          } }))))))),
    deleted ? null : h('details', { class: 'sub', open: logs.length === 0 },
      h('summary', { text: '실행 기록 남기기' }),
      h('form', { class: 'form', onsubmit: onSubmit(async (form) => {
        const v = formData(form);
        await api('POST', `/todos/${t.id}/logs`, {
          started_at: v.started_at, ended_at: v.ended_at,
          actual_minutes: numberOrNull(v.actual_minutes), blocker: v.blocker || null,
        });
        flash('실행 기록을 저장했습니다.');
        render();
      }) },
        h('div', { class: 'row' },
          field('시작 시각', input('started_at', { type: 'datetime-local', required: true, value: seoulNowInput(-30) })),
          field('종료 시각', input('ended_at', { type: 'datetime-local', required: true, value: seoulNowInput() })),
          field('실제 소요(분)', input('actual_minutes', { type: 'number', min: 1, max: 1440, step: 1 }), '비우면 시작~종료로 계산')),
        field('막힘 사유 (없으면 비움)', input('blocker', { maxlength: 500, placeholder: '예: 서버 점검으로 랭크 대기열이 막힘' })),
        h('button', { type: 'submit', class: 'primary', text: '기록 저장' }))));
}

render();
