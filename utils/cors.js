// Which websites may call the API from a browser. Set CORS_ORIGINS to a comma-separated list of allowed sites, for
// example "https://c3institute.in,https://www.c3institute.in". Pages served from the developer's own machine or local
// network (used by `vite` during development) are always allowed. Requests with no Origin header (curl, server to
// server) are not browser requests, so CORS does not apply to them.
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/;

const parseOrigins = (value) =>
  String(value || '')
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);

function isOriginAllowed(origin, allowedOrigins) {
  if (!origin) return true;
  return LOCAL_ORIGIN.test(origin) || allowedOrigins.includes(origin);
}

function buildCorsOptions(env = process.env) {
  const allowedOrigins = parseOrigins(env.CORS_ORIGINS);
  return {
    // A blocked origin simply gets no CORS headers, so the browser refuses to read the response.
    origin: (origin, callback) => callback(null, isOriginAllowed(origin, allowedOrigins)),
  };
}

module.exports = { parseOrigins, isOriginAllowed, buildCorsOptions };
