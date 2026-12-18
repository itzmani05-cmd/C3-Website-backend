// Adds the Surveying figures (data/ae_civil_surveying_figures.json) to the practice questions.
// Run from the server folder:
//   node scripts/attach-surveying-figures.js            dry run: reads the database, writes nothing
//   node scripts/attach-surveying-figures.js --commit   attaches the images and adds the missing questions
//   node scripts/attach-surveying-figures.js --undo     removes what --commit added
// Safe to run again: an image already set is never overwritten and an existing question is not added twice.
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const mongoose = require('mongoose');
const Exam = require('../models/Exam');
const Unit = require('../models/Unit');
const Topic = require('../models/Topic');
const PracticeQuestion = require('../models/PracticeQuestion');

const EXAM_NAME = 'TNPSC AE - Civil Engineering';
const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const TAG = 'import:tnpsc-ae:surveying-figures';
const MAX_IMAGE_BYTES = 150 * 1024;
const UNIT_ORDER = 2;
const TOPICS = {
  'Fundamentals of Surveying': 'Basics of Surveying',
  Levelling: 'Levelling',
  'Compass Surveying': 'Compass Surveying',
  'Measurement of Area and Volume': 'Computation of Area and Volume: L.S. and C.S.',
  Contouring: 'Contouring'
};

const clean = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase();
const identity = (q) => [q.question, q.options.a, q.options.b, q.options.c, q.options.d].map(clean).join('|');
const optionSet = (q) => [q.options.a, q.options.b, q.options.c, q.options.d].map(clean).sort().join('|');
const read = (file) => JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8'));
const dataUrl = (file) => {
  const bytes = fs.readFileSync(path.join(DATA_DIR, 'ae_civil_surveying_figures', file));
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error(`${file} is over 150 KB.`);
  return `data:image/png;base64,${bytes.toString('base64')}`;
};

const main = async () => {
  const commit = process.argv.includes('--commit');
  await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
  const exam = await Exam.findOne({ name: EXAM_NAME });
  if (!exam) throw new Error(`Exam "${EXAM_NAME}" was not found.`);

  const manifest = read('ae_civil_surveying_figures.json');
  const source = new Map(read('ae_civil_surveying.json').questions.map((q) => [q.sNo, q]));

  if (process.argv.includes('--undo')) {
    for (const item of manifest.attach) {
      await PracticeQuestion.updateOne({ examId: exam._id, questionImage: dataUrl(item.image) }, { $set: { questionImage: null } });
    }
    const { deletedCount } = await PracticeQuestion.deleteMany({ examId: exam._id, updatedBy: TAG, verified: false });
    console.log(`Removed the attached images and deleted ${deletedCount} added question(s).`);
    return;
  }

  const existing = await PracticeQuestion.find({ examId: exam._id }).select('question options questionImage').lean();
  const problems = [];
  const updates = [];
  const docs = [];

  console.log('Attach to an existing question:');
  for (const item of manifest.attach) {
    const label = `  ${item.page}#${item.bookNo}`;
    const matches = existing.filter((e) => identity(e) === identity(source.get(item.sNo)));
    if (!matches.length) problems.push(`${label.trim()}: not found in the database`);
    for (const match of matches) {
      const skip = Boolean(match.questionImage);
      console.log(label, String(match._id), skip ? 'SKIP, already has an image' : 'attach', '|', match.question.slice(0, 70));
      if (!skip) updates.push({ id: match._id, image: dataUrl(item.image) });
    }
  }

  console.log('\nAdd as a new question:');
  const units = await Unit.find({ examId: exam._id }).lean();
  const unit = units.find((u) => u.order === UNIT_ORDER);
  const topics = await Topic.find({ unitId: unit._id }).lean();
  for (const q of manifest.add) {
    const label = `  ${q.page}#${q.bookNo}`;
    const duplicate = existing.find((e) => identity(e) === identity(q));
    if (duplicate) {
      console.log(label, 'SKIP, already in the database', String(duplicate._id));
      continue;
    }
    const topic = topics.find((t) => clean(t.name) === clean(TOPICS[q.topicName]));
    if (!topic) {
      problems.push(`${label.trim()}: no topic "${TOPICS[q.topicName]}"`);
      continue;
    }
    const doc = new PracticeQuestion({
      examId: exam._id,
      unitId: unit._id,
      topicId: topic._id,
      type: q.type,
      answerType: q.answerType,
      question: q.question,
      questionImage: dataUrl(q.image),
      options: q.options,
      correct_answer: q.correct_answer,
      explanation: q.explanation,
      year: q.year,
      source: q.source,
      marks: q.marks,
      verified: false,
      updatedBy: TAG
    });
    const invalid = doc.validateSync();
    if (invalid) {
      problems.push(`${label.trim()}: ${invalid.message}`);
      continue;
    }
    docs.push(doc);
    console.log(label, 'add to', topic.name, '| answer', q.correct_answer, '|', q.question.slice(0, 60));
    // Same four options under different wording: worth a look before committing.
    existing.filter((e) => optionSet(e) === optionSet(q))
      .forEach((e) => console.log('      same options as', String(e._id), '|', e.question.slice(0, 80)));
  }

  console.log(`\nImages to attach: ${updates.length} | questions to add: ${docs.length} | problems: ${problems.length}`);
  problems.forEach((p) => console.log('  ', p));

  if (!commit) {
    console.log('Dry run: nothing was written. Add --commit to write.');
  } else if (problems.length) {
    throw new Error('Fix the problems above first. Nothing was written.');
  } else {
    for (const update of updates) {
      await PracticeQuestion.updateOne({ _id: update.id, questionImage: null }, { $set: { questionImage: update.image } });
    }
    if (docs.length) await PracticeQuestion.insertMany(docs);
    console.log(`Attached ${updates.length} image(s) and added ${docs.length} question(s).`);
  }
};

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
