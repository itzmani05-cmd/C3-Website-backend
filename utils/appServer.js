// Server-to-server calls to the student-app server, authenticated with the shared INTERNAL_API_KEY.
// Never throws: callers decide what a failure means (announcements can be retried by the admin).
async function callAppServer(path, { method = 'POST', retries = [0, 2000, 10000] } = {}) {
  const baseUrl = (process.env.APP_SERVER_URL || '').replace(/\/+$/, '');
  const key = process.env.INTERNAL_API_KEY;
  if (!baseUrl || !key) {
    console.warn('[appServer] APP_SERVER_URL / INTERNAL_API_KEY not set.');
    return { ok: false, status: 0, data: null };
  }

  for (const delay of retries) {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    try {
      const res = await fetch(`${baseUrl}${path}`, { method, headers: { 'x-internal-key': key }, signal: AbortSignal.timeout(60000) });
      const data = await res.json().catch(() => null);
      if (res.ok) return { ok: true, status: res.status, data };
      if (res.status >= 400 && res.status < 500) return { ok: false, status: res.status, data };
    } catch (err) {
      console.error('[appServer] request failed:', err.message);
    }
  }
  return { ok: false, status: 0, data: null };
}

module.exports = { callAppServer };
