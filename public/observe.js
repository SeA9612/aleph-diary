// 5일 관찰 계산 (과제 7). 화면과 시험이 같은 코드를 쓴다.
// 내 계정의 내보내기 자료만으로 계산하며, 규칙은 아래 OBSERVATION 에 글로 적어 둔다.

export const OBSERVATION = {
  question: '나는 하루에 계획한 일을 실제로 몇 분 하는가?',
  metric: '하루 실제 실행 시간',
  unit: '분',
  start: '2026-12-16',
  days: 5,
  longLog: 240,
  rules: [
    ['날짜', '실행 기록의 시작 시각을 서울(Asia/Seoul) 날짜로 바꿔 그날에 넣습니다. 자정을 넘겨도 시작한 날입니다.'],
    ['대상', '내 계정의 실행 기록 전부. 삭제한 할 일의 기록은 뺍니다.'],
    ['누락', '기록이 없는 날은 0분으로 채우지 않고 관찰일로 세지 않습니다. 다음에 기록한 날이 다음 일차입니다.'],
    ['중복', '같은 할 일에 시작·끝 시각이 똑같은 기록은 한 번만 더합니다.'],
    ['이상치', '기록 하나가 240분을 넘으면 「확인」 표시를 하되, 지우지 않고 그대로 더합니다.'],
    ['반올림', '시간은 1분 단위 정수입니다. 평균만 소수 첫째 자리까지 반올림합니다.'],
    ['주 시작', '한 주는 월요일에 시작합니다.'],
  ],
};

const seoulDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
export const toSeoulDate = (ts) => seoulDate.format(new Date(ts));

const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];
export const weekday = (date) => WEEKDAY[new Date(`${date}T00:00:00Z`).getUTCDay()];

/** 그 날짜가 속한 주의 월요일 */
export function weekStart(date) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export function observe({ todos = [], work_logs = [] }, rule = OBSERVATION) {
  const titles = new Map(todos.filter((t) => !t.deleted_at).map((t) => [t.id, t.title]));
  const seen = new Set();
  const byDate = new Map();
  let duplicates = 0;

  const logs = [...work_logs].sort((a, b) => new Date(a.started_at) - new Date(b.started_at));
  for (const l of logs) {
    if (!titles.has(l.todo_id)) continue;
    const date = toSeoulDate(l.started_at);
    if (date < rule.start) continue;
    const key = `${l.todo_id}|${new Date(l.started_at).getTime()}|${new Date(l.ended_at).getTime()}`;
    if (seen.has(key)) { duplicates += 1; continue; }
    seen.add(key);
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push({ ...l, todo_title: titles.get(l.todo_id), long: l.actual_minutes > rule.longLog });
  }

  const days = [...byDate.keys()].sort().slice(0, rule.days).map((date, i) => ({
    n: i + 1,
    date,
    weekday: weekday(date),
    logs: byDate.get(date),
    minutes: byDate.get(date).reduce((s, l) => s + l.actual_minutes, 0),
  }));
  const total = days.reduce((s, d) => s + d.minutes, 0);
  const average = days.length ? Math.round((total / days.length) * 10) / 10 : 0;

  const weeks = [];
  for (const d of days) {
    const start = weekStart(d.date);
    const last = weeks[weeks.length - 1];
    if (last && last.start === start) last.minutes += d.minutes;
    else weeks.push({ start, minutes: d.minutes });
  }
  return { days, total, average, weeks, duplicates };
}
