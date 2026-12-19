// Imports the hand-extracted TNPSC GS previous-year questions (Units 11-15 of "TNPSC AE - Civil Engineering").
// Source: data/AESubject/GS/extracted/{geo,hist,inm,pol,eco}/*.json (built by build.py).
// Run from the server folder:
//   node scripts/import-gs-pyq.js            dry run: shows where every question would go, writes nothing
//   node scripts/import-gs-pyq.js --commit   inserts the questions (verified:false)
//   node scripts/import-gs-pyq.js --undo     deletes what this script inserted, unless edited since
// Safe to run again: a question already in the exam with the same text and options is skipped.
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const mongoose = require('mongoose');
const Exam = require('../models/Exam');
const Unit = require('../models/Unit');
const Topic = require('../models/Topic');
const PracticeQuestion = require('../models/PracticeQuestion');

const EXAM_NAME = 'TNPSC AE - Civil Engineering';
const DATA_DIR = path.join(__dirname, '..', '..', '..', 'data', 'AESubject', 'GS', 'extracted');
const SUBJECTS = ['geo', 'hist', 'inm', 'pol', 'eco'];
const TAG = 'import:gs-pyq:';

const clean = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase();
const identity = (q) => [q.question, q.options.a, q.options.b, q.options.c, q.options.d].map(clean).join('|');

const loadTopics = async (examId) => {
  const units = await Unit.find({ examId }).lean();
  const topics = await Topic.find({ unitId: { $in: units.map((u) => u._id) } }).lean();
  const unitById = new Map(units.map((u) => [String(u._id), u]));
  return new Map(topics.map((t) => {
    const unit = unitById.get(String(t.unitId));
    return [`${unit.order}|${clean(t.name)}`, { topicId: t._id, unitId: unit._id }];
  }));
};

const main = async () => {
  const commit = process.argv.includes('--commit');
  await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
  const exam = await Exam.findOne({ name: EXAM_NAME });
  if (!exam) throw new Error(`Exam "${EXAM_NAME}" was not found.`);

  if (process.argv.includes('--undo')) {
    const filter = { examId: exam._id, updatedBy: { $regex: `^${TAG}` }, verified: false };
    const { deletedCount } = await PracticeQuestion.deleteMany(filter);
    console.log(`Deleted ${deletedCount} imported question(s).`);
    return;
  }

  const topics = await loadTopics(exam._id);
  const existing = await PracticeQuestion.find({ examId: exam._id }).select('question options').lean();
  const seen = new Set(existing.map(identity));

  const docs = [];
  const perTopic = new Map();
  const problems = [];
  let skipped = 0;
  let read = 0;

  for (const subject of SUBJECTS) {
    const dir = path.join(DATA_DIR, subject);
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
      const questions = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      for (const [i, q] of questions.entries()) {
        read += 1;
        const where = `${subject}/${file} #${i + 1} (pdf p${q.pdfPage})`;
        const target = topics.get(`${q.unit}|${clean(q.topic)}`);
        if (!target) {
          problems.push(`${where}: unit ${q.unit} has no topic "${q.topic}"`);
          continue;
        }
        const key = identity(q);
        if (seen.has(key)) {
          skipped += 1;
          continue;
        }
        seen.add(key);

        const doc = new PracticeQuestion({
          examId: exam._id,
          unitId: target.unitId,
          topicId: target.topicId,
          answerType: q.answerType || 'single',
          question: q.question,
          options: q.options,
          correct_answer: q.correct_answer,
          explanation: q.explanation || '',
          year: q.year || null,
          source: q.source,
          marks: q.marks,
          verified: false,
          updatedBy: `${TAG}${subject}`
        });
        const invalid = doc.validateSync();
        if (invalid) {
          problems.push(`${where}: ${invalid.message}`);
          continue;
        }
        docs.push(doc);
        const label = `Unit ${q.unit} | ${q.topic}`;
        perTopic.set(label, (perTopic.get(label) || 0) + 1);
      }
    }
  }

  [...perTopic].sort().forEach(([label, n]) => console.log(String(n).padStart(5), label));
  console.log(`\nRead: ${read} | to insert: ${docs.length} | skipped as duplicates: ${skipped} | problems: ${problems.length}`);
  problems.slice(0, 20).forEach((p) => console.log('  ', p));

  if (!commit) {
    console.log('Dry run: nothing was written. Add --commit to insert.');
  } else if (problems.length) {
    throw new Error('Fix the problems above first. Nothing was written.');
  } else if (docs.length) {
    await PracticeQuestion.insertMany(docs);
    console.log(`Inserted ${docs.length} question(s).`);
  }
};

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
