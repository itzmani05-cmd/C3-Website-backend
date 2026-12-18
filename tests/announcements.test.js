process.env.JWT_SECRET = 'test-secret';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const Announcement = require('../models/Announcement');
const Exam = require('../models/Exam');
const User = require('../models/User');
const appServer = require('../utils/appServer');

// Stand-ins for the collections and the app-server call, so the routes run without a database.
const accounts = {
  'admin@example.com': { email: 'admin@example.com', role: 'Admin', status: 'active' },
  'student@example.com': { email: 'student@example.com', role: 'student', status: 'active' },
};
User.findOne = (filter) => ({ select: () => ({ lean: async () => accounts[filter.email] || null }) });

const examId = String(new mongoose.Types.ObjectId());
Exam.exists = async (f) => (String(f._id) === examId ? { _id: f._id } : null);
Exam.find = () => ({ select: () => ({ lean: async () => [{ _id: examId, name: 'GATE Civil' }] }) });

let store = [];
Announcement.create = async (data) => {
  const doc = { _id: new mongoose.Types.ObjectId(), publishedAt: new Date(), stats: {}, ...data };
  store.push(doc);
  return doc;
};
Announcement.findByIdAndUpdate = (id, update) => ({
  lean: async () => {
    const doc = store.find((d) => String(d._id) === String(id));
    if (doc) Object.assign(doc, update.$set);
    return doc ? { ...doc } : null;
  },
});
Announcement.find = () => ({ sort: () => ({ limit: () => ({ lean: async () => store.map((d) => ({ ...d })) }) }) });

let appCalls = [];
let appResponse;
require.cache[require.resolve('../utils/appServer')].exports.callAppServer = async (path, opts) => {
  appCalls.push({ path, ...opts });
  return appResponse;
};

const router = require('../routes/announcements');
const app = express();
app.use(express.json());
app.use('/api/announcements', router);

let server;
let base;
const adminToken = jwt.sign({ email: 'admin@example.com', role: 'Admin' }, process.env.JWT_SECRET);
const studentToken = jwt.sign({ email: 'student@example.com', role: 'student' }, process.env.JWT_SECRET);

const call = async (path, { method = 'GET', token = adminToken, body } = {}) => {
  const response = await fetch(`${base}/api/announcements${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
};

test.before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
test.beforeEach(() => {
  store = [];
  appCalls = [];
  appResponse = { ok: true, status: 200, data: { students: 3, created: 3, duplicates: 0 } };
});

test('unauthorized access is rejected for every endpoint', async () => {
  for (const [method, path] of [['GET', ''], ['POST', ''], ['GET', '/audience-count'], ['POST', `/${examId}/resend`], ['PATCH', `/${examId}/deactivate`], ['DELETE', `/${examId}`]]) {
    assert.equal((await call(path, { method, token: null })).status, 401, `${method} ${path} without token`);
    assert.equal((await call(path, { method, token: studentToken })).status, 403, `${method} ${path} as student`);
  }
  assert.equal(appCalls.length, 0);
});

test('empty or oversized announcements are rejected and nothing is sent', async () => {
  const good = { title: 'Hello', message: 'World', audience: { type: 'all' } };
  const bad = [
    {},
    { ...good, title: '   ' },
    { ...good, message: '' },
    { ...good, title: 'x'.repeat(101) },
    { ...good, message: 'x'.repeat(1001) },
    { ...good, audience: undefined },
    { ...good, audience: { type: 'everyone' } },
    { ...good, audience: { type: 'exam' } },
    { ...good, audience: { type: 'exam', examId: 'nope' } },
    { ...good, title: 123 },
  ];
  for (const body of bad) assert.equal((await call('', { method: 'POST', body })).status, 400, JSON.stringify(body).slice(0, 60));
  assert.equal((await call('', { method: 'POST', body: { ...good, audience: { type: 'exam', examId: String(new mongoose.Types.ObjectId()) } } })).status, 400);
  assert.equal(store.length, 0);
  assert.equal(appCalls.length, 0);
});

test('publishing to all students saves it and asks the app server to notify', async () => {
  const res = await call('', { method: 'POST', body: { title: ' Hi ', message: ' Everyone ', audience: { type: 'all' } } });
  assert.equal(res.status, 201);
  assert.equal(res.body.title, 'Hi');
  assert.equal(res.body.notifyStatus, 'sent');
  assert.equal(res.body.stats.created, 3);
  assert.equal(store[0].audience.examId, undefined);
  assert.equal(appCalls.length, 1);
  assert.match(appCalls[0].path, /^\/api\/internal\/announcements\/[a-f0-9]{24}\/notify$/);
});

test('publishing to an exam keeps the exam as the audience', async () => {
  const res = await call('', { method: 'POST', body: { title: 'T', message: 'M', audience: { type: 'exam', examId } } });
  assert.equal(res.status, 201);
  assert.equal(res.body.audience.examName, 'GATE Civil');
  assert.equal(String(store[0].audience.examId), examId);
});

test('a failed send is kept and marked so the admin can resend', async () => {
  appResponse = { ok: false, status: 0, data: null };
  const res = await call('', { method: 'POST', body: { title: 'T', message: 'M', audience: { type: 'all' } } });
  assert.equal(res.status, 201);
  assert.equal(res.body.notifyStatus, 'failed');
});
