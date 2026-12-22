// Rules for tests with a closing time: results stay hidden until the admin releases them.
// A test without `availableUntil` shows each result as soon as the student submits.
const DEFAULT_EXAM_DURATION_MIN = 180;

const isClosed = (test, now = Date.now()) => !!test?.availableUntil && new Date(test.availableUntil).getTime() <= now;

const areResultsPending = (test) => !!test?.availableUntil && !test.resultsReleasedAt;

// An attempt ends when its duration runs out or the test closes, whichever comes first.
const attemptDeadline = (startedAt, test) => {
  const byDuration = new Date(startedAt).getTime() + (test?.durationMinutes || DEFAULT_EXAM_DURATION_MIN) * 60000;
  const closesAt = test?.availableUntil ? new Date(test.availableUntil).getTime() : Infinity;
  return new Date(Math.min(byDuration, closesAt));
};

const getRemainingTimeSec = (startedAt, test, now = Date.now()) =>
  Math.max(0, Math.ceil((attemptDeadline(startedAt, test).getTime() - now) / 1000));

// Equal scores share a rank: 1, 2, 2, 4.
const getRanking = async (StudentExam, testId, score) => {
  const [totalRanked, ahead] = await Promise.all([
    StudentExam.countDocuments({ testId, submitted: true }),
    StudentExam.countDocuments({ testId, submitted: true, score: { $gt: score } })
  ]);
  return { rank: ahead + 1, totalRanked };
};

module.exports = { DEFAULT_EXAM_DURATION_MIN, isClosed, areResultsPending, attemptDeadline, getRemainingTimeSec, getRanking };
