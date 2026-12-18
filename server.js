const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const compression = require('compression');
const dotenv = require('dotenv');
const path = require('path');
const rateLimit = require('express-rate-limit');
const { buildCorsOptions, parseOrigins } = require('./utils/cors');
const requestId = require('./utils/requestId');

dotenv.config();

if (!process.env.JWT_SECRET) {
  console.error('FATAL: JWT_SECRET is not set. Add it to the environment (Render → Environment) before starting.');
  process.exit(1);
}

const app = express();
const PORT = process.env.PORT || 5000;

app.set('trust proxy', 1);

if (parseOrigins(process.env.CORS_ORIGINS).length === 0) {
  console.warn('WARNING: CORS_ORIGINS is not set. Only localhost and local-network pages can call this API from a browser. Set it to the deployed website URL(s).');
}

app.use(requestId);
app.use(compression());
app.use(cors(buildCorsOptions()));

// Questions carry their images as small base64 strings (150KB each), so a few MB covers even a large bulk import.
const BODY_LIMIT = process.env.JSON_BODY_LIMIT || '10mb';
app.use(express.json({ limit: BODY_LIMIT }));
app.use(express.urlencoded({ extended: true, limit: BODY_LIMIT }));

// Per-IP ceiling for the whole API. Generous, because a classroom shares one IP, but it stops runaway clients.
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 3000,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.path === '/health',
  message: { message: 'Too many requests. Please try again in a few minutes.' }
});
app.use('/api', apiLimiter);

// The AI routes call a paid third-party API, so they get a much tighter cap.
const aiLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'AI request limit reached. Please try again later.' }
});
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI || 'mongodb://localhost:27017/admin_panel_db')
  .then(() => {
    console.log('MongoDB Connected');
    require('./jobs/dailyChallengeScheduler').startDailyChallengeScheduler();
  })
  .catch(err => console.error('MongoDB Connection Error:', err));

const { router: authRouter } = require('./routes/auth');
app.use('/api/auth', authRouter);
app.use('/api/questions', require('./routes/questions'));
app.use('/api/ai', aiLimiter, require('./routes/ai'));
app.use('/api/exam', require('./routes/exam'));
app.use('/api/daily-challenges', require('./routes/dailyChallenges'));
app.use('/api/question-bank', require('./routes/questionBank'));
app.use('/api/practice-questions', require('./routes/practiceQuestions'));
app.use('/api/feedback', require('./routes/feedback'));
app.use('/api/announcements', require('./routes/announcements'));

// Reports whether the database is reachable (503 if not), so an uptime monitor can both detect an outage and keep
// the free-tier host awake by pinging this URL every few minutes.
app.get('/api/health', (req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  res.status(dbReady ? 200 : 503).json({
    status: dbReady ? 'OK' : 'DEGRADED',
    database: dbReady ? 'connected' : 'disconnected',
    uptimeSeconds: Math.round(process.uptime())
  });
});

// Anything that slips past a route's own try/catch ends here instead of leaking a stack trace.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.type === 'entity.too.large') return res.status(413).json({ message: 'Request is too large.' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ message: 'Invalid JSON in request body.' });
  console.error(`[${req.id}] Unhandled error:`, err);
  res.status(500).json({ message: 'Server error' });
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
