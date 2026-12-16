// 5일 관찰 계산 시험 (과제 7)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OBSERVATION, observe, weekStart } from '../public/observe.js';

const RULE = { ...OBSERVATION, start: '2026-12-16' };
const todos = [{ id: 'a', title: '기획' }, { id: 'x', title: '지운 일', deleted_at: '2026-12-16T00:00:00Z' }];
const log = (todo_id, start, minutes) => ({
  todo_id, started_at: start, actual_minutes: minutes,
  ended_at: new Date(new Date(start).getTime() + minutes * 60000).toISOString(),
});

test('서울 날짜로 묶고, 빈 날은 건너뛰며, 앞의 5일만 센다', () => {
  const out = observe({ todos, work_logs: [
    log('a', '2026-12-15T10:00:00+09:00', 99), // 시작일 전
    log('a', '2026-12-15T15:30:00Z', 30), // 서울로는 12-16 00:30
    log('a', '2026-12-16T23:50:00+09:00', 20), // 자정을 넘겨도 12-16
    log('a', '2026-12-18T10:00:00+09:00', 10), // 12-17 은 기록 없음
    log('a', '2026-12-19T10:00:00+09:00', 11),
    log('a', '2026-12-20T10:00:00+09:00', 12),
    log('a', '2026-12-21T10:00:00+09:00', 250),
    log('a', '2026-12-22T10:00:00+09:00', 77), // 6번째 날
  ] }, RULE);
  assert.deepEqual(out.days.map((d) => [d.n, d.date, d.minutes]), [
    [1, '2026-12-16', 50], [2, '2026-12-18', 10], [3, '2026-12-19', 11], [4, '2026-12-20', 12], [5, '2026-12-21', 250],
  ]);
  assert.equal(out.total, 333);
  assert.equal(out.average, 66.6);
  assert.equal(out.days[4].logs[0].long, true);
  assert.deepEqual(out.weeks, [{ start: '2026-12-14', minutes: 83 }, { start: '2026-12-21', minutes: 250 }]);
});

test('똑같은 기록은 한 번만, 삭제한 할 일의 기록은 빼고, 기록이 없으면 0', () => {
  const one = log('a', '2026-12-16T10:00:00+09:00', 40);
  const out = observe({ todos, work_logs: [one, { ...one }, log('x', '2026-12-16T11:00:00+09:00', 500)] }, RULE);
  assert.equal(out.total, 40);
  assert.equal(out.duplicates, 1);
  assert.deepEqual(observe({}), { days: [], total: 0, average: 0, weeks: [], duplicates: 0 });
  assert.equal(weekStart('2026-12-20'), '2026-12-14');
});
