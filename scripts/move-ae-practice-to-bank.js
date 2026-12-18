// Moves every practice question of the "TNPSC AE - Civil Engineering" exam into the question bank of the same exam.
// Run from the server folder:
//   node scripts/move-ae-practice-to-bank.js            dry run: shows what would move, writes nothing
//   node scripts/move-ae-practice-to-bank.js --commit   copies into the bank, checks the copy, then removes the practice originals
//   node scripts/move-ae-practice-to-bank.js --undo --commit   moves back exactly the questions the last --commit moved (ids are saved next to this script)
// Question ids are kept, so a question keeps its id after the move. A question whose id is already in the bank is skipped.
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const mongoose = require('mongoose');
const Exam = require('../models/Exam');
const PracticeQuestion = require('../models/PracticeQuestion');
const QuestionBankQuestion = require('../models/QuestionBankQuestion');

const EXAM_NAME = 'TNPSC AE - Civil Engineering';
const LOG_FILE = path.join(__dirname, 'move-ae-practice-to-bank.moved.json');
const COMMIT = process.argv.includes('--commit');
const UNDO = process.argv.includes('--undo');

const main = async () => {
  await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
  try {
    const exam = await Exam.findOne({ name: EXAM_NAME }).lean();
    if (!exam) throw new Error(`Exam "${EXAM_NAME}" not found.`);

    const [from, to, label] = UNDO
      ? [QuestionBankQuestion, PracticeQuestion, 'question bank -> practice']
      : [PracticeQuestion, QuestionBankQuestion, 'practice -> question bank'];

    let filter = { examId: exam._id };
    if (UNDO) {
      if (!fs.existsSync(LOG_FILE)) throw new Error('No move log found; nothing to undo.');
      filter = { _id: { $in: JSON.parse(fs.readFileSync(LOG_FILE, 'utf8')).map((id) => new mongoose.Types.ObjectId(id)) } };
    }

    const docs = await from.find(filter).lean();
    const alreadyThere = new Set((await to.find({ _id: { $in: docs.map((d) => d._id) } }).select('_id').lean()).map((d) => String(d._id)));
    const toMove = docs.filter((d) => !alreadyThere.has(String(d._id)));

    const perTopic = new Map();
    for (const d of docs) perTopic.set(String(d.topicId), (perTopic.get(String(d.topicId)) || 0) + 1);
    console.log(`Exam: ${EXAM_NAME}`);
    console.log(`Direction: ${label}`);
    console.log(`Found ${docs.length} questions across ${perTopic.size} topics; ${toMove.length} to move, ${alreadyThere.size} already present at the destination.`);
    console.log(`Question bank for this exam currently holds ${await QuestionBankQuestion.countDocuments({ examId: exam._id })}; practice holds ${await PracticeQuestion.countDocuments({ examId: exam._id })}.`);

    if (!COMMIT && !UNDO) return console.log('\nDry run only. Re-run with --commit to move them.');
    if (UNDO && !process.argv.includes('--commit')) return console.log('\nDry run only. Re-run with --undo --commit to move them back.');

    if (toMove.length) await to.insertMany(toMove, { ordered: false, timestamps: false });
    const check = await to.countDocuments({ _id: { $in: docs.map((d) => d._id) } });
    if (check !== docs.length) throw new Error(`Copy check failed: ${check} of ${docs.length} present. Originals were NOT removed.`);

    if (!UNDO) fs.writeFileSync(LOG_FILE, JSON.stringify(docs.map((d) => String(d._id))));
    const removed = await from.deleteMany({ _id: { $in: docs.map((d) => d._id) } });
    console.log(`\nDone: ${toMove.length} copied, ${removed.deletedCount} removed from the source.`);
  } finally {
    await mongoose.disconnect();
  }
};

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
