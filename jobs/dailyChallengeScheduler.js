const DailyChallenge = require('../models/DailyChallenge');
const { notifyStudentsOfChallenge } = require('../utils/notifyStudents');

const SWEEP_INTERVAL_MS = 60 * 1000;

async function sweepOnce() {
  const now = new Date();

  const due = await DailyChallenge.find({ status: 'scheduled', startAt: { $lte: now } }).select('_id');
  for (const { _id } of due) {
    // The status filter makes the flip atomic, so only the sweep that wins it sends the notification.
    const flipped = await DailyChallenge.updateOne(
      { _id, status: 'scheduled' },
      { $set: { status: 'published', publishedAt: now, notifiedAt: now } }
    );
    if (flipped.modifiedCount === 1) notifyStudentsOfChallenge(_id);
  }

  await DailyChallenge.updateMany(
    { status: 'published', expiresAt: { $lte: now } },
    { $set: { status: 'expired' } }
  );
}

function startDailyChallengeScheduler() {
  sweepOnce().catch((err) => console.error('DailyChallenge scheduler error:', err));
  setInterval(() => {
    sweepOnce().catch((err) => console.error('DailyChallenge scheduler error:', err));
  }, SWEEP_INTERVAL_MS);
  console.log('Daily Challenge scheduler started (60s sweep)');
}

module.exports = { startDailyChallengeScheduler };
