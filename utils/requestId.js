const crypto = require('crypto');

// Gives every request an id (or reuses the caller's x-request-id), returns it in the response header and puts it in
// the log line for failed requests, so a user's "something went wrong" can be matched to a server log entry.
function requestId(req, res, next) {
  const incoming = req.headers['x-request-id'];
  req.id = typeof incoming === 'string' && /^[\w-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);
  res.on('finish', () => {
    if (res.statusCode >= 500) console.error(`[${req.id}] ${req.method} ${req.originalUrl} -> ${res.statusCode}`);
  });
  next();
}

module.exports = requestId;
