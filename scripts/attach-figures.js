// Adds one subject's figures (data/ae_civil_<subject>_figures.json) to the practice questions.
// Run from the server folder:
//   node scripts/attach-figures.js <subject>            dry run: reads the database, writes nothing
//   node scripts/attach-figures.js <subject> --commit   attaches the images and adds the missing questions
//   node scripts/attach-figures.js <subject> --undo     removes what --commit added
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
const MAX_IMAGE_BYTES = 150 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 500 * 1024;
const OPTION_KEYS = ['a', 'b', 'c', 'd'];

const subject = process.argv[2];
const TAG = `import:tnpsc-ae:${subject}-figures`;

const clean = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase();
const identity = (q) => [q.question, q.options.a, q.options.b, q.options.c, q.options.d].map(clean).join('|');
const optionSet = (q) => [q.options.a, q.options.b, q.options.c, q.options.d].map(clean).sort().join('|');
const read = (file) => JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8'));
const readImage = (file) => fs.readFileSync(path.join(DATA_DIR, `ae_civil_${subject}_figures`, file));
const dataUrl = (file) => {
  const bytes = readImage(file);
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error(`${file} is over 150 KB.`);
  return `data:image/png;base64,${bytes.toString('base64')}`;
};
const imageFields = (item) => {
  const files = [item.image, ...Object.values(item.optionImages || {})].filter(Boolean);
  if (files.reduce((sum, f) => sum + readImage(f).length, 0) > MAX_TOTAL_IMAGE_BYTES) {
    throw new Error(`The images of ${item.page}#${item.bookNo} add up to more than 500 KB.`);
  }
  return {
    questionImage: item.image ? dataUrl(item.image) : null,
    optionImages: Object.fromEntries(OPTION_KEYS.map((k) => [k, item.optionImages ? dataUrl(item.optionImages[k]) : null]))
  };
};

const main = async () => {
  if (!subject || subject.startsWith('--')) throw new Error('Give the subject, for example: strength_of_materials');
  const commit = process.argv.includes('--commit');
  const manifest = read(`ae_civil_${subject}_figures.json`);
  const source = new Map(read(`ae_civil_${subject}.json`).questions.map((q) => [q.sNo, q]));

  await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
  const exam = await Exam.findOne({ name: EXAM_NAME });
  if (!exam) throw new Error(`Exam "${EXAM_NAME}" was not found.`);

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
  const topics = await Topic.find({ unitId: { $in: units.map((u) => u._id) } }).lean();
  for (const q of manifest.add) {
    const label = `  ${q.page}#${q.bookNo}`;
    const duplicate = existing.find((e) => identity(e) === identity(q));
    if (duplicate) {
      console.log(label, 'SKIP, already in the database', String(duplicate._id));
      continue;
    }
    const unit = units.find((u) => u.order === q.unitOrder);
    const topic = unit && topics.find((t) => String(t.unitId) === String(unit._id) && clean(t.name) === clean(q.topicName));
    if (!topic) {
      problems.push(`${label.trim()}: no topic "${q.topicName}" in unit ${q.unitOrder}`);
      continue;
    }
    const doc = new PracticeQuestion({
      examId: exam._id,
      unitId: unit._id,
      topicId: topic._id,
      type: q.type,
      answerType: q.answerType,
      question: q.question,
      ...imageFields(q),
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
    // Placeholder labels for picture options match each other, so they are not compared.
    if (!q.optionImages) {
      existing.filter((e) => optionSet(e) === optionSet(q))
        .forEach((e) => console.log('      same options as', String(e._id), '|', e.question.slice(0, 80)));
    }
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
