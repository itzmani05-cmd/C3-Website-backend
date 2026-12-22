// Moves the practice questions of Units 11-15 (GS: Geography, History & Culture, Indian National Movement, Polity, Economy)
// of "TNPSC AE - Civil Engineering" into that exam's question bank. Other units are not touched.
//   node scripts/move-gs-practice-to-bank.js            dry run: counts per unit, writes nothing
//   node scripts/move-gs-practice-to-bank.js --commit   copies into the bank, checks the copy, then removes the practice originals
//   node scripts/move-gs-practice-to-bank.js --undo --commit   moves back exactly what the last --commit moved
// Question ids are kept. A question whose id is already in the bank is skipped.
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const mongoose = require('mongoose');
const Exam = require('../models/Exam');
const Unit = require('../models/Unit');
const PracticeQuestion = require('../models/PracticeQuestion');
const QuestionBankQuestion = require('../models/QuestionBankQuestion');

const EXAM_NAME = 'TNPSC AE - Civil Engineering';
const UNIT_ORDERS = [11, 12, 13, 14, 15];
const LOG_FILE = path.join(__dirname, 'move-gs-practice-to-bank.moved.json');
const COMMIT = process.argv.includes('--commit');
const UNDO = process.argv.includes('--undo');

const main = async () => {
  await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
  try {
    const exam = await Exam.findOne({ name: EXAM_NAME }).lean();
    if (!exam) throw new Error(`Exam "${EXAM_NAME}" not found.`);
    const units = await Unit.find({ examId: exam._id, order: { $in: UNIT_ORDERS } }).sort({ order: 1 }).lean();
    if (units.length !== UNIT_ORDERS.length) throw new Error(`Expected ${UNIT_ORDERS.length} units, found ${units.length}.`);

    const [from, to, label] = UNDO
      ? [QuestionBankQuestion, PracticeQuestion, 'question bank -> practice']
      : [PracticeQuestion, QuestionBankQuestion, 'practice -> question bank'];

    let filter = { examId: exam._id, unitId: { $in: units.map((u) => u._id) } };
    if (UNDO) {
      if (!fs.existsSync(LOG_FILE)) throw new Error('No move log found; nothing to undo.');
      filter = { _id: { $in: JSON.parse(fs.readFileSync(LOG_FILE, 'utf8')).map((id) => new mongoose.Types.ObjectId(id)) } };
    }

    const docs = await from.find(filter).lean();
    const alreadyThere = new Set((await to.find({ _id: { $in: docs.map((d) => d._id) } }).select('_id').lean()).map((d) => String(d._id)));
    const toMove = docs.filter((d) => !alreadyThere.has(String(d._id)));

    console.log(`Exam: ${EXAM_NAME} | Direction: ${label}`);
    for (const u of units) {
      const n = docs.filter((d) => String(d.unitId) === String(u._id)).length;
      console.log(`  Unit ${u.order}: ${u.name} -> ${n}`);
    }
    console.log(`Found ${docs.length}; ${toMove.length} to move, ${alreadyThere.size} already at the destination.`);

    if (!COMMIT) return console.log('\nDry run only. Add --commit to move them.');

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
