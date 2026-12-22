const test = require('node:test');
const assert = require('node:assert/strict');
const { isClosed, areResultsPending, getRemainingTimeSec, getRanking } = require('../utils/testResults');

const at = (time) => new Date(`2026-01-01T${time}:00Z`);

test('results are hidden only for a closing-time test that is not released', () => {
  assert.equal(areResultsPending({}), false);
  assert.equal(areResultsPending({ availableUntil: at('10:00') }), true);
  assert.equal(areResultsPending({ availableUntil: at('10:00'), resultsReleasedAt: at('11:00') }), false);
});

test('an attempt ends at the closing time or after its duration, whichever is first', () => {
  const now = at('09:30').getTime();
  assert.equal(getRemainingTimeSec(at('09:30'), { durationMinutes: 60 }, now), 3600);
  assert.equal(getRemainingTimeSec(at('09:30'), { durationMinutes: 60, availableUntil: at('10:00') }, now), 1800);
  assert.equal(getRemainingTimeSec(at('08:00'), { durationMinutes: 60 }, now), 0);
  assert.equal(isClosed({ availableUntil: at('10:00') }, now), false);
  assert.equal(isClosed({ availableUntil: at('09:00') }, now), true);
});

test('equal scores share a rank', async () => {
  const scores = [90, 70, 70, 40];
  const StudentExam = {
    countDocuments: async (q) => scores.filter((s) => !q.score || s > q.score.$gt).length
  };
  assert.deepEqual(await getRanking(StudentExam, 't', 70), { rank: 2, totalRanked: 4 });
  assert.deepEqual(await getRanking(StudentExam, 't', 40), { rank: 4, totalRanked: 4 });
});
