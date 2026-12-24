// Imports data/yct_ae/*.txt (YCT Book, AE Civil) into the question bank of the "TNPSC AE - Civil Engineering" exam.
// Run from the server folder:
//   node scripts/import-yct-ae.js            dry run: parses and reports, writes nothing
//   node scripts/import-yct-ae.js --commit   inserts the questions
//   --only=<chapter>                         limits a run or an undo to one chapter, e.g. --only=airport
//   node scripts/import-yct-ae.js --undo     deletes what this script inserted, unless verified since
// Safe to run again: a question already in the unit with the same text and options is skipped.
//
// File format, one block per question:
//   @<book number> <answer letter(s)> <exam year> [!]     "!" = printed answer looks doubtful
//   question text (may span lines)
//   a) option   (b, c, d and sometimes e)
//   = explanation
// A "%T <topic name>" line sets the topic for the blocks after it (default comes from the file name).
// A "& <file>" line attaches figures/<file> as the question image.
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const mongoose = require('mongoose');
const Exam = require('../models/Exam');
const Unit = require('../models/Unit');
const Topic = require('../models/Topic');
const QuestionBankQuestion = require('../models/QuestionBankQuestion');

const EXAM_NAME = 'TNPSC AE - Civil Engineering';
const SOURCE = 'YCT Book';
const TAG = 'import:yct-ae:';
const DATA_DIR = path.join(__dirname, '..', '..', 'data', 'yct_ae');
const DEFAULT_TOPIC = { highway: 'Highway Engineering', railway: 'Railway Engineering' };

const parse = (file) => {
  const chapter = file.split('_')[0];
  let topic = DEFAULT_TOPIC[chapter];
  const out = [];
  let q = null;
  for (const line of fs.readFileSync(path.join(DATA_DIR, file), 'utf8').split(/\r?\n/)) {
    const head = line.match(/^@(\d+) ([a-e]+) (\d{4}|-)( !)?\s*$/);
    const option = line.match(/^([a-e])\) (.*)$/);
    if (line.startsWith('%T ')) topic = line.slice(3).trim();
    else if (head) {
      q = { ref: `${chapter} #${head[1]}`, chapter, topic, answer: head[2], year: head[3] === '-' ? null : Number(head[3]), doubtful: !!head[4], text: [], options: {}, explanation: '' };
      out.push(q);
    } else if (!q || !line.trim()) continue;
    else if (line.startsWith('& ')) q.image = line.slice(2).trim();
    else if (line.startsWith('= ')) q.explanation = line.slice(2).replace('!! ', '');
    else if (option) q.options[option[1]] = option[2].trim();
    else q.text.push(line.trim());
  }
  return out;
};

// The bank holds four options. When a question has a fifth and it is the answer, it takes the place of (d);
// otherwise the fifth (a distractor) is left out.
const fourOptions = (q) => {
  const options = { ...q.options };
  let answer = q.answer;
  if (options.e !== undefined) {
    if (answer.includes('e')) {
      options.d = options.e;
      answer = answer.replace('e', 'd');
    }
    delete options.e;
  }
  return { options, answer };
};

const clean = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase();
const identity = (question, options) => [question, options.a, options.b, options.c, options.d].map(clean).join('|');

const main = async () => {
  const commit = process.argv.includes('--commit');
  const only = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7);
  await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
  const exam = await Exam.findOne({ name: EXAM_NAME });
  if (!exam) throw new Error(`Exam "${EXAM_NAME}" was not found.`);

  if (process.argv.includes('--undo')) {
    const { deletedCount } = await QuestionBankQuestion.deleteMany({ examId: exam._id, updatedBy: { $regex: `^${TAG}${only}` }, verified: false });
    console.log(`Deleted ${deletedCount} imported question(s).`);
    return;
  }

  const units = await Unit.find({ examId: exam._id }).lean();
  const topics = new Map((await Topic.find({ unitId: { $in: units.map((u) => u._id) } }).lean()).map((t) => [clean(t.name), t]));
  const existing = await QuestionBankQuestion.find({ examId: exam._id }).select('question options').lean();
  const seen = new Set(existing.map((q) => identity(q.question, q.options)));

  const docs = [];
  const perTopic = new Map();
  const problems = [];
  const doubtful = [];
  let skipped = 0;

  for (const file of fs.readdirSync(DATA_DIR).filter((f) => f.endsWith('.txt') && f.startsWith(only)).sort()) {
    for (const q of parse(file)) {
      const topic = topics.get(clean(q.topic));
      const question = q.text.join('\n');
      const { options, answer } = fourOptions(q);
      if (!topic) { problems.push(`${q.ref}: unknown topic "${q.topic}"`); continue; }
      if (!question || ['a', 'b', 'c', 'd'].some((k) => !options[k])) { problems.push(`${q.ref}: missing text or option`); continue; }
      const key = identity(question, options);
      if (seen.has(key)) { skipped += 1; continue; }
      seen.add(key);

      const doc = new QuestionBankQuestion({
        examId: exam._id,
        unitId: topic.unitId,
        topicId: topic._id,
        answerType: answer.length > 1 ? 'multiple' : 'single',
        question,
        questionImage: q.image ? `data:image/png;base64,${fs.readFileSync(path.join(DATA_DIR, 'figures', q.image)).toString('base64')}` : null,
        options,
        correct_answer: answer.length > 1 ? [...answer] : answer,
        explanation: q.explanation,
        year: q.year,
        source: SOURCE,
        marks: 1,
        verified: false,
        updatedBy: `${TAG}${q.chapter}`
      });
      const invalid = doc.validateSync();
      if (invalid) { problems.push(`${q.ref}: ${invalid.message}`); continue; }
      docs.push(doc);
      if (q.doubtful) doubtful.push(q.ref);
      perTopic.set(q.topic, (perTopic.get(q.topic) || 0) + 1);
    }
  }

  perTopic.forEach((n, name) => console.log(String(n).padStart(5), name));
  console.log(`\nTo insert: ${docs.length} | skipped as duplicates: ${skipped} | problems: ${problems.length}`);
  problems.forEach((p) => console.log('  ', p));
  if (doubtful.length) console.log(`Doubtful printed answers: ${doubtful.join(', ')}`);

  if (!commit) {
    console.log('Dry run: nothing was written. Add --commit to insert.');
  } else if (problems.length) {
    throw new Error('Fix the problems above first. Nothing was written.');
  } else if (docs.length) {
    await QuestionBankQuestion.insertMany(docs);
    console.log(`Inserted ${docs.length} question(s).`);
  }
};

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
