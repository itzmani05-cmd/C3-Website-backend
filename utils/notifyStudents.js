// Tells the student-app server to push "new Daily Challenge" notifications right now.
// Never throws: a failure here must not break publishing. The app server's 15-minute sweep is the fallback.
const RETRY_DELAYS_MS = [0, 2000, 10000];

async function notifyStudentsOfChallenge(challengeId) {
  const baseUrl = (process.env.APP_SERVER_URL || '').replace(/\/+$/, '');
  const key = process.env.INTERNAL_API_KEY;
  if (!baseUrl || !key) {
    console.warn('[notifyStudents] APP_SERVER_URL / INTERNAL_API_KEY not set; students will be notified by the 15-minute sweep instead.');
    return false;
  }

  for (const delay of RETRY_DELAYS_MS) {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    try {
      const res = await fetch(`${baseUrl}/api/internal/daily-challenges/${challengeId}/notify`, {
        method: 'POST',
        headers: { 'x-internal-key': key },
        signal: AbortSignal.timeout(60000),
      });
      if (res.ok) return true;
      if (res.status >= 400 && res.status < 500) {
        console.error(`[notifyStudents] app server rejected request (${res.status}) for challenge ${challengeId}`);
        return false;
      }
    } catch (err) {
      console.error('[notifyStudents] request failed:', err.message);
    }
  }
  return false;
}

module.exports = { notifyStudentsOfChallenge };
