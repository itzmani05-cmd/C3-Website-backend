// Admin announcements, mounted under /api/announcements. Admin only.
// Publishing saves the announcement and asks the student-app server to notify the audience.
const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Announcement = require('../models/Announcement');
const Exam = require('../models/Exam');
const { verifyToken } = require('./auth');
const { callAppServer } = require('../utils/appServer');

const TITLE_MAX = 100;
const MESSAGE_MAX = 1000;
const HISTORY_LIMIT = 100;

const isAdmin = (req, res, next) => {
  if (req.user && req.user.role && req.user.role.toLowerCase() === 'admin') return next();
  res.status(403).json({ message: 'Access denied: Admin only' });
};

router.use(verifyToken, isAdmin);

const isId = (v) => typeof v === 'string' && mongoose.Types.ObjectId.isValid(v);

// Returns { value } or { error }.
function validateInput(body) {
  const b = body || {};
  const title = typeof b.title === 'string' ? b.title.trim() : '';
  const message = typeof b.message === 'string' ? b.message.trim() : '';
  if (!title) return { error: 'Title is required.' };
  if (!message) return { error: 'Message is required.' };
  if (title.length > TITLE_MAX) return { error: `Title must be at most ${TITLE_MAX} characters.` };
  if (message.length > MESSAGE_MAX) return { error: `Message must be at most ${MESSAGE_MAX} characters.` };

  const type = b.audience && b.audience.type;
  if (type !== 'all' && type !== 'exam') return { error: 'Audience must be "all" or "exam".' };
  if (type === 'exam' && !isId(b.audience.examId)) return { error: 'Select a valid exam.' };

  return { value: { title, message, audience: type === 'exam' ? { type, examId: b.audience.examId } : { type } } };
}

const serialize = (doc, examNames = {}) => ({
  _id: doc._id,
  title: doc.title,
  message: doc.message,
  audience: {
    type: doc.audience?.type || 'all',
    examId: doc.audience?.examId || null,
    examName: doc.audience?.examId ? examNames[String(doc.audience.examId)] || 'Deleted exam' : null,
    testName: doc.audience?.testName || null,
  },
  status: doc.status,
  notifyStatus: doc.notifyStatus,
  stats: doc.stats || { targeted: 0, created: 0, duplicates: 0 },
  createdBy: doc.createdBy || '',
  publishedAt: doc.publishedAt,
});

async function examNameMap(docs) {
  const ids = [...new Set(docs.map((d) => d.audience?.examId).filter(Boolean).map(String))];
  if (!ids.length) return {};
  const exams = await Exam.find({ _id: { $in: ids } }).select('name').lean();
  return Object.fromEntries(exams.map((e) => [String(e._id), e.name]));
}

// Asks the app server to notify; records the outcome on the announcement.
async function dispatch(announcement) {
  // A separate path for listed students: an app server that predates it answers 404 instead of sending to everyone.
  const action = announcement.audience?.type === 'students' ? 'notify-students' : 'notify';
  const result = await callAppServer(`/api/internal/announcements/${announcement._id}/${action}`);
  const update = result.ok
    ? { notifyStatus: 'sent', stats: { targeted: result.data?.students || 0, created: result.data?.created || 0, duplicates: result.data?.duplicates || 0 } }
    : { notifyStatus: 'failed' };
  return Announcement.findByIdAndUpdate(announcement._id, { $set: update }, { new: true }).lean();
}

// Tells the students who took a test that its results are out. Returns the saved announcement.
async function announceResults({ testId, testName, userIds, createdBy }) {
  const created = await Announcement.create({
    title: `Results released: ${testName}`.slice(0, TITLE_MAX),
    message: `Results for "${testName}" are out. Open Test Results in the app, or log in to the website, to see your marks, answers and rank.`.slice(0, MESSAGE_MAX),
    audience: { type: 'students', userIds, testId, testName },
    createdBy,
    status: 'published',
    notifyStatus: 'pending',
  });
  return dispatch(created);
}

router.get('/', async (req, res) => {
  try {
    const docs = await Announcement.find({}).sort({ publishedAt: -1 }).limit(HISTORY_LIMIT).lean();
    const names = await examNameMap(docs);
    res.json(docs.map((d) => serialize(d, names)));
  } catch (err) {
    console.error('LIST ANNOUNCEMENTS ERROR:', err);
    res.status(500).json({ message: 'Error fetching announcements' });
  }
});

// Preview helper: how many students would receive it.
router.get('/audience-count', async (req, res) => {
  try {
    const examId = Array.isArray(req.query.examId) ? req.query.examId[0] : req.query.examId;
    if (examId && !isId(examId)) return res.status(400).json({ message: 'Invalid exam id' });
    const path = `/api/internal/announcements/audience-count${examId ? `?examId=${examId}` : ''}`;
    const result = await callAppServer(path, { method: 'GET', retries: [0] });
    if (!result.ok) return res.status(502).json({ message: 'Could not reach the student app server.' });
    res.json({ count: result.data?.count ?? 0 });
  } catch (err) {
    console.error('AUDIENCE COUNT ERROR:', err);
    res.status(500).json({ message: 'Error counting recipients' });
  }
});

router.post('/', async (req, res) => {
  try {
    const { value, error } = validateInput(req.body);
    if (error) return res.status(400).json({ message: error });

    if (value.audience.type === 'exam' && !(await Exam.exists({ _id: value.audience.examId }))) {
      return res.status(400).json({ message: 'Selected exam does not exist.' });
    }

    const created = await Announcement.create({ ...value, createdBy: req.user.email || '', status: 'published', notifyStatus: 'pending' });
    const final = await dispatch(created);
    const names = await examNameMap([final]);
    res.status(201).json(serialize(final, names));
  } catch (err) {
    console.error('CREATE ANNOUNCEMENT ERROR:', err);
    res.status(500).json({ message: 'Error publishing announcement' });
  }
});

// Retry a send that failed. Students who already have it are skipped, so this cannot create duplicates.
router.post('/:id/resend', async (req, res) => {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ message: 'Invalid announcement id' });
    const doc = await Announcement.findById(req.params.id).lean();
    if (!doc) return res.status(404).json({ message: 'Announcement not found' });
    if (doc.status !== 'published') return res.status(409).json({ message: 'Only active announcements can be sent.' });
    const final = await dispatch(doc);
    res.json(serialize(final, await examNameMap([final])));
  } catch (err) {
    console.error('RESEND ANNOUNCEMENT ERROR:', err);
    res.status(500).json({ message: 'Error sending announcement' });
  }
});

// Deactivate: students no longer see it in their notifications.
router.patch('/:id/deactivate', async (req, res) => {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ message: 'Invalid announcement id' });
    const doc = await Announcement.findByIdAndUpdate(req.params.id, { $set: { status: 'inactive' } }, { new: true }).lean();
    if (!doc) return res.status(404).json({ message: 'Announcement not found' });
    const retract = await callAppServer(`/api/internal/announcements/${doc._id}/retract`);
    res.json({ ...serialize(doc, await examNameMap([doc])), retracted: retract.ok });
  } catch (err) {
    console.error('DEACTIVATE ANNOUNCEMENT ERROR:', err);
    res.status(500).json({ message: 'Error deactivating announcement' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ message: 'Invalid announcement id' });
    const doc = await Announcement.findByIdAndDelete(req.params.id).lean();
    if (!doc) return res.status(404).json({ message: 'Announcement not found' });
    const retract = await callAppServer(`/api/internal/announcements/${doc._id}/retract`);
    res.json({ message: 'Announcement deleted', retracted: retract.ok });
  } catch (err) {
    console.error('DELETE ANNOUNCEMENT ERROR:', err);
    res.status(500).json({ message: 'Error deleting announcement' });
  }
});

module.exports = router;
module.exports.validateInput = validateInput;
module.exports.announceResults = announceResults;
