// Creates the topic "Pavement Design" in Unit 9 of "TNPSC AE - Civil Engineering" (right after Highway Engineering)
// and moves the 36 SSC JE "Pavement Design" chapter questions (ids ...6433a3 to ...6433c6) out of Highway Engineering into it.
//   node scripts/split-pavement-design-topic.js            dry run
//   node scripts/split-pavement-design-topic.js --commit   create the topic and move the questions
//   node scripts/split-pavement-design-topic.js --undo     move them back, delete the topic, restore topic order
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const mongoose = require('mongoose');
const Exam = require('../models/Exam');
const Unit = require('../models/Unit');
const Topic = require('../models/Topic');
const QB = require('../models/QuestionBankQuestion');

const NAME = 'Design of Flexible and Rigid Pavement';
const FIRST = '6433a3', LAST = '6433c6';
const oid = (suffix) => new mongoose.Types.ObjectId('6' + '70000000000000000000000'.slice(0, 0) + '' + suffix.padStart(24, '0'));

const main = async () => {
  const commit = process.argv.includes('--commit');
  const undo = process.argv.includes('--undo');
  await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
  try {
    const exam = await Exam.findOne({ name: 'TNPSC AE - Civil Engineering' }).lean();
    const unit = await Unit.findOne({ examId: exam._id, order: 9 }).lean();
    const highway = await Topic.findOne({ unitId: unit._id, name: 'Highway Engineering' });
    if (!highway) throw new Error('Highway Engineering topic not found.');
    const existing = await Topic.findOne({ unitId: unit._id, name: NAME });

    // All questions of Highway Engineering whose id sits in the imported chapter's id range.
    const all = await QB.find({ examId: exam._id }).select('_id topicId').lean();
    const inRange = all.filter((q) => { const s = String(q._id); return s >= s.slice(0, 18) + FIRST.padStart(6, '0') && s.slice(-6) >= FIRST && s.slice(-6) <= LAST && s.slice(0, 18) === String(highway._id).slice(0, 0) + s.slice(0, 18); });
    const ids = inRange.filter((q) => String(q.topicId) === String(highway._id) || (existing && String(q.topicId) === String(existing._id))).map((q) => q._id);
    console.log(`Unit: ${unit.name} | candidate questions in id range ${FIRST}..${LAST}: ${ids.length} | topic exists: ${!!existing}`);
    if (!undo && ids.length !== 36) throw new Error(`Expected 36 questions, found ${ids.length}. Nothing changed.`);
    if (!commit && !undo) return console.log('Dry run only. Add --commit.');

    if (undo) {
      if (!existing) throw new Error('Topic does not exist; nothing to undo.');
      await QB.updateMany({ _id: { $in: ids } }, { $set: { topicId: highway._id } });
      await Topic.deleteOne({ _id: existing._id });
      await Topic.updateMany({ unitId: unit._id, order: { $gt: highway.order + 1 } }, { $inc: { order: -1 } });
      return console.log('Undone.');
    }
    if (existing) throw new Error(`Topic "${NAME}" already exists; aborting.`);
    await Topic.updateMany({ unitId: unit._id, order: { $gt: highway.order } }, { $inc: { order: 1 } });
    const topic = await Topic.create({ name: NAME, unitId: unit._id, order: highway.order + 1 });
    const res = await QB.updateMany({ _id: { $in: ids } }, { $set: { topicId: topic._id } });
    console.log(`Created topic ${topic._id}; moved ${res.modifiedCount} questions.`);
  } finally {
    await mongoose.disconnect();
  }
};
main().catch((e) => { console.error(e.message || e); process.exit(1); });
