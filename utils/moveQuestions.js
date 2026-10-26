const mongoose = require('mongoose');
const Topic = require('../models/Topic');
const Unit = require('../models/Unit');

class MoveError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MoveError';
  }
}

const isValidId = (id) => mongoose.Types.ObjectId.isValid(id);
const sameId = (a, b) => String(a) === String(b);
const normName = (s) => String(s || '').trim().toLowerCase();
const FALLBACK_TOPIC_NAME = 'Moved questions';

// Exactly one of unitId / topicId must be given for each end of the move.
const readEnd = (end, label) => {
  const { unitId, topicId } = end || {};
  if (!!unitId === !!topicId) throw new MoveError(`${label}: pick either a unit or a topic`);
  const id = unitId || topicId;
  if (!isValidId(id)) throw new MoveError(`${label}: invalid id`);
  return unitId ? { kind: 'unit', id } : { kind: 'topic', id };
};

/**
 * Moves questions of `Model` (PracticeQuestion or QuestionBankQuestion) between units and topics.
 *   from: { unitId } | { topicId }   every question in that unit / topic
 *   to:   { topicId }                all of them go into that topic
 *         { unitId }                 each goes into the topic of that unit with the same name as its current topic
 *                                    (the topic is created in the target unit when it does not exist yet)
 * unitId and examId follow the destination, so a move can also cross exams.
 * Returns { movedCount, createdTopics }. Throws MoveError for anything the caller should fix.
 */
async function moveQuestions(Model, { from, to, user }) {
  const src = readEnd(from, 'From');
  const dest = readEnd(to, 'To');

  let sourceMatch;
  let sourceUnitId;
  if (src.kind === 'topic') {
    const topic = await Topic.findById(src.id);
    if (!topic) throw new MoveError('Source topic not found');
    sourceMatch = { topicId: topic._id };
    sourceUnitId = topic.unitId;
  } else {
    const unit = await Unit.findById(src.id);
    if (!unit) throw new MoveError('Source unit not found');
    sourceMatch = { unitId: unit._id };
    sourceUnitId = unit._id;
  }

  const placeIn = async (topicDoc, extraMatch) => {
    const unit = await Unit.findById(topicDoc.unitId);
    const result = await Model.updateMany(extraMatch, {
      $set: { topicId: topicDoc._id, unitId: topicDoc.unitId, examId: unit ? unit.examId : null, updatedBy: user }
    });
    return result.modifiedCount;
  };

  if (dest.kind === 'topic') {
    const topic = await Topic.findById(dest.id);
    if (!topic) throw new MoveError('Destination topic not found');
    if (src.kind === 'topic' && sameId(topic._id, src.id)) throw new MoveError('The source and destination topic are the same');
    // $and, not a spread: for a topic source sourceMatch already has a topicId that a second key would overwrite.
    const movedCount = await placeIn(topic, { $and: [sourceMatch, { topicId: { $ne: topic._id } }] });
    return { movedCount, createdTopics: 0 };
  }

  const targetUnit = await Unit.findById(dest.id);
  if (!targetUnit) throw new MoveError('Destination unit not found');
  if (sameId(targetUnit._id, sourceUnitId)) throw new MoveError('Pick a different unit to move into');

  const sourceTopicIds = await Model.distinct('topicId', sourceMatch);
  const sourceTopics = await Topic.find({ _id: { $in: sourceTopicIds } });
  const nameOf = new Map(sourceTopics.map((t) => [String(t._id), t.name]));

  const targetTopics = await Topic.find({ unitId: targetUnit._id });
  const byName = new Map(targetTopics.map((t) => [normName(t.name), t]));
  let nextOrder = targetTopics.reduce((max, t) => Math.max(max, t.order || 0), 0) + 1;

  let movedCount = 0;
  let createdTopics = 0;
  for (const sourceTopicId of sourceTopicIds) {
    const name = nameOf.get(String(sourceTopicId)) || FALLBACK_TOPIC_NAME;
    let target = byName.get(normName(name));
    if (!target) {
      target = await Topic.create({ name, unitId: targetUnit._id, order: nextOrder++ });
      byName.set(normName(name), target);
      createdTopics += 1;
    }
    movedCount += await placeIn(target, { ...sourceMatch, topicId: sourceTopicId });
  }
  return { movedCount, createdTopics };
}

module.exports = { moveQuestions, MoveError };
