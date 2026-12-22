const express = require('express');
const router = express.Router();
const StudentExam = require('../models/StudentExam');
const ExamQuestion = require('../models/ExamQuestion');
const Test = require('../models/Test');
const User = require('../models/User');
const { verifyToken } = require('./auth');
const { announceResults } = require('./announcements');
const { buildNegativeFractionLookup, sortQuestionsByPattern, annotateNegativeMarks } = require('../utils/testPattern');
const {
  DEFAULT_EXAM_DURATION_MIN,
  isClosed,
  areResultsPending,
  attemptDeadline,
  getRemainingTimeSec,
  getRanking
} = require('../utils/testResults');

const attachStudentNames = async (studentExams) => {
  const emails = [...new Set(studentExams.map((r) => r.studentEmail))];
  const users = await User.find({ email: { $in: emails } }).select('email name');
  const nameByEmail = new Map(users.map((u) => [u.email, u.name]));
  return studentExams.map((r) => {
    const obj = r.toObject ? r.toObject() : r;
    return { ...obj, studentName: nameByEmail.get(obj.studentEmail) || '' };
  });
};

const correctAnswerAsString = (value) => (typeof value === 'string' ? value : '');

const toOptionKeys = (value) => {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(',');
  return [...new Set(raw.map((v) => String(v).trim().toLowerCase()).filter(Boolean))].sort();
};

const isMultipleAnswerCorrect = (studentAns, correctAnswer) => {
  const student = toOptionKeys(studentAns);
  const correct = toOptionKeys(correctAnswer);
  return correct.length > 0 && student.length === correct.length && student.every((k, i) => k === correct[i]);
};

const isAnswerCorrect = (q, studentAns) => {
  if (q.answerType === 'numerical') return isNumericalAnswerCorrect(studentAns, q.correct_answer, q.answerMin, q.answerMax);
  if (q.answerType === 'multiple') return isMultipleAnswerCorrect(studentAns, q.correct_answer);
  return studentAns.trim().toLowerCase() === correctAnswerAsString(q.correct_answer).trim().toLowerCase();
};

const isNumericalAnswerCorrect = (studentAns, correctAnswer, answerMin, answerMax) => {
  const studentNum = parseFloat(studentAns);
  const correctNum = parseFloat(correctAnswer);
  if (!Number.isNaN(studentNum) && typeof answerMin === 'number' && typeof answerMax === 'number' && answerMin <= answerMax) {
    return studentNum >= answerMin && studentNum <= answerMax;
  }
  if (!Number.isNaN(studentNum) && !Number.isNaN(correctNum)) {
    return Math.abs(studentNum - correctNum) < 0.01;
  }
  return studentAns.trim().toLowerCase() === String(correctAnswer).trim().toLowerCase();
};

const isAdmin = (req, res, next) => {
  if (req.user && req.user.role && req.user.role.toLowerCase() === 'admin') {
    next();
  } else {
    res.status(403).json({ message: 'Access denied: Admin only' });
  }
};

const calculateAndSaveResult = async (studentExam) => {
  try {
    const questions = await ExamQuestion.find({
      $or: [
        { testId: studentExam.testId },
        { testName: studentExam.testName }
      ]
    });

    const testDoc = studentExam.testId ? await Test.findById(studentExam.testId).select('pattern') : null;
    const negativeFractionFor = buildNegativeFractionLookup(testDoc?.pattern);

    let correctCount = 0;
    let wrongCount = 0;
    let unansweredCount = 0;
    let score = 0;
    let maxScore = 0;

    questions.forEach((q) => {
      const marks = typeof q.marks === 'number' && q.marks > 0 ? q.marks : 1;
      maxScore += marks;

      const qId = q._id.toString();
      const studentAns = studentExam.answers.get(qId);
      if (!studentAns) {
        unansweredCount++;
        return;
      }

      const isCorrect = isAnswerCorrect(q, studentAns);
      if (isCorrect) {
        correctCount++;
        score += marks;
      } else {
        wrongCount++;
        if (q.answerType === 'single') {
          score -= marks * negativeFractionFor(q);
        }
      }
    });

    studentExam.totalQuestions = questions.length;
    studentExam.correctCount = correctCount;
    studentExam.wrongCount = wrongCount;
    studentExam.unansweredCount = unansweredCount;
    studentExam.score = parseFloat(score.toFixed(2));
    studentExam.maxScore = maxScore;
    studentExam.percentage = maxScore > 0 ? parseFloat(((score / maxScore) * 100).toFixed(2)) : 0;
    studentExam.submitted = true;
    if (!studentExam.submittedAt) {
      studentExam.submittedAt = new Date();
    }

    await studentExam.save();
    return studentExam;
  } catch (error) {
    console.error('Error calculating exam results:', error);
    throw error;
  }
};

router.get('/list', verifyToken, async (req, res) => {
  try {
    const studentEmail = req.user.email;
    const student = await User.findOne({ email: studentEmail }).select('examIds');
    const examIds = student?.examIds || [];

    const testQuery = { publishToStudent: true, examId: { $in: examIds } };
    const tests = await Test.find(testQuery)
      .select('_id name createdAt durationMinutes pattern availableUntil resultsReleasedAt')
      .sort({ createdAt: 1 });

    const [attempts, questionTotals] = await Promise.all([
      StudentExam.find({ studentEmail, testId: { $in: tests.map((t) => t._id) } })
        .select('testId submitted score maxScore percentage totalQuestions')
        .lean(),
      ExamQuestion.aggregate([
        { $match: { $or: [{ testId: { $in: tests.map((t) => t._id) } }, { testName: { $in: tests.map((t) => t.name) } }] } },
        {
          $group: {
            _id: { $ifNull: ['$testId', '$testName'] },
            count: { $sum: 1 },
            marks: { $sum: { $cond: [{ $gt: ['$marks', 0] }, '$marks', 1] } }
          }
        }
      ])
    ]);
    const attemptByTestId = new Map(attempts.map((a) => [a.testId.toString(), a]));
    const totalsByKey = new Map(questionTotals.map((row) => [String(row._id), row]));

    const negativeFractionsOf = (pattern) =>
      [...new Set((pattern || []).flatMap((part) => (part.sections || []).map((s) => s.negativeMarkFraction || 0)))].filter((f) => f > 0);

    const testsWithStatus = await Promise.all(tests.map(async (test) => {
      const attempt = attemptByTestId.get(test._id.toString());
      const byId = totalsByKey.get(test._id.toString());
      const byName = totalsByKey.get(test.name);
      const resultsPending = areResultsPending(test);
      const showResult = !!attempt?.submitted && !resultsPending;
      // Rank is shown only once released; before that it would keep changing as others submit.
      const ranking = showResult && test.resultsReleasedAt ? await getRanking(StudentExam, test._id, attempt.score) : null;
      return {
        _id: test._id,
        name: test.name,
        createdAt: test.createdAt,
        durationMinutes: test.durationMinutes || DEFAULT_EXAM_DURATION_MIN,
        questionCount: (byId?.count || 0) + (byName?.count || 0),
        totalMarks: (byId?.marks || 0) + (byName?.marks || 0),
        negativeMarkFractions: negativeFractionsOf(test.pattern),
        inProgress: !!attempt && !attempt.submitted,
        submitted: attempt ? attempt.submitted : false,
        availableUntil: test.availableUntil || null,
        closed: isClosed(test),
        resultsPending,
        score: showResult ? attempt.score : null,
        maxScore: showResult ? attempt.maxScore : null,
        percentage: showResult ? attempt.percentage : null,
        totalQuestions: showResult ? attempt.totalQuestions : null,
        rank: ranking?.rank ?? null,
        totalRanked: ranking?.totalRanked ?? null,
      };
    }));

    res.json(testsWithStatus);
  } catch (error) {
    console.error('Server error retrieving tests', error);
    res.status(500).json({ message: 'Server error retrieving tests' });
  }
});

router.post('/start', verifyToken, async (req, res) => {
  try {
    const studentEmail = req.user.email;
    const { testId } = req.body;

    if (!testId) {
      return res.status(400).json({ message: 'testId is required' });
    }

    const testDoc = await Test.findById(testId);
    if (!testDoc) {
      return res.status(404).json({ message: 'Test not found' });
    }
    if (!testDoc.publishToStudent) {
      return res.status(403).json({ message: 'This test is not available to students' });
    }

    const student = await User.findOne({ email: studentEmail }).select('examIds');
    const isEnrolled = (student?.examIds || []).some((id) => id.toString() === testDoc.examId.toString());
    if (!isEnrolled) {
      return res.status(403).json({ message: 'This test is not available for your enrolled exam' });
    }

    const testName = testDoc.name;

    let studentExam = await StudentExam.findOne({ studentEmail, testId });

    if (!studentExam) {
      if (isClosed(testDoc)) {
        return res.status(403).json({ message: 'This test has closed' });
      }
      try {
        studentExam = await new StudentExam({
          studentEmail,
          testId,
          testName,
          startedAt: new Date(),
          answers: {},
          submitted: false
        }).save();
      } catch (err) {
        if (err?.code !== 11000) throw err;
        studentExam = await StudentExam.findOne({ studentEmail, testId });
        if (!studentExam) throw err;
      }
    }

    let remainingTime = getRemainingTimeSec(studentExam.startedAt, testDoc);

    if (remainingTime <= 0 && !studentExam.submitted) {
      await calculateAndSaveResult(studentExam);
      remainingTime = 0;
    } else if (studentExam.submitted && (!studentExam.totalQuestions || studentExam.totalQuestions === 0)) {
      await calculateAndSaveResult(studentExam);
    }

    const resultsPending = areResultsPending(testDoc);
    if (studentExam.submitted && resultsPending) {
      return res.json({
        testId: testDoc._id,
        testName: studentExam.testName,
        startedAt: studentExam.startedAt,
        remainingTime: 0,
        answers: {},
        submitted: true,
        submittedAt: studentExam.submittedAt,
        resultsPending: true,
        availableUntil: testDoc.availableUntil,
        questions: []
      });
    }

    let questions;
    if (studentExam.submitted) {
      questions = await ExamQuestion.find({
        $or: [{ testId: testDoc._id }, { testName: studentExam.testName }]
      });
    } else {
      questions = await ExamQuestion.find({
        $or: [{ testId: testDoc._id }, { testName: studentExam.testName }]
      }).select('-correct_answer -answerMin -answerMax -explanation -explanationImage');
    }
    questions = annotateNegativeMarks(sortQuestionsByPattern(questions, testDoc.pattern), testDoc.pattern);

    res.json({
      testId: testDoc._id,
      testName: studentExam.testName,
      startedAt: studentExam.startedAt,
      remainingTime: studentExam.submitted ? 0 : remainingTime,
      answers: studentExam.answers || {},
      submitted: studentExam.submitted,
      submittedAt: studentExam.submittedAt,
      score: studentExam.score,
      maxScore: studentExam.maxScore,
      totalQuestions: studentExam.totalQuestions,
      correctCount: studentExam.correctCount,
      wrongCount: studentExam.wrongCount,
      unansweredCount: studentExam.unansweredCount,
      percentage: studentExam.percentage,
      availableUntil: testDoc.availableUntil || null,
      ...(studentExam.submitted && testDoc.resultsReleasedAt
        ? await getRanking(StudentExam, testDoc._id, studentExam.score)
        : {}),
      questions
    });

  } catch (error) {
    console.error('Error starting student exam:', error);
    res.status(500).json({ message: 'Server error starting exam' });
  }
});

router.get('/status', verifyToken, async (req, res) => {
  try {
    const studentEmail = req.user.email;
    const { testId } = req.query;
    if (!testId) {
      return res.status(400).json({ message: 'testId is required' });
    }

    const studentExam = await StudentExam.findOne({ studentEmail, testId });
    if (!studentExam) {
      return res.status(404).json({ message: 'Exam session not found' });
    }

    let remainingTime = 0;
    if (!studentExam.submitted) {
      const testDoc = await Test.findById(testId).select('durationMinutes availableUntil');
      remainingTime = getRemainingTimeSec(studentExam.startedAt, testDoc);
      if (remainingTime <= 0) {
        await calculateAndSaveResult(studentExam);
      }
    }

    res.json({
      submitted: studentExam.submitted,
      remainingTime: studentExam.submitted ? 0 : remainingTime,
      answers: studentExam.answers || {}
    });
  } catch (error) {
    console.error('Error fetching exam status:', error);
    res.status(500).json({ message: 'Server error fetching exam status' });
  }
});

router.post('/sync', verifyToken, async (req, res) => {
  try {
    const studentEmail = req.user.email;
    const { testId, answers } = req.body;

    if (!testId) {
      return res.status(400).json({ message: 'testId is required' });
    }

    const studentExam = await StudentExam.findOne({ studentEmail, testId });
    if (!studentExam) {
      return res.status(404).json({ message: 'Exam session not found' });
    }

    if (studentExam.submitted) {
      return res.status(400).json({
        message: 'Exam already submitted',
        submitted: true,
        remainingTime: 0
      });
    }

    const testDoc = await Test.findById(testId).select('durationMinutes availableUntil');
    const remainingTime = getRemainingTimeSec(studentExam.startedAt, testDoc);
    if (remainingTime <= 0) {
      await calculateAndSaveResult(studentExam);
      return res.status(400).json({
        message: 'Exam time expired, responses auto-submitted',
        submitted: true,
        remainingTime: 0
      });
    }

    if (answers && typeof answers === 'object') {
      for (const [qId, option] of Object.entries(answers)) {
        if (option === null || option === '') {
          studentExam.answers.delete(qId);
        } else {
          studentExam.answers.set(qId, option);
        }
      }
    }

    studentExam.markModified('answers');
    await studentExam.save();

    res.json({
      message: 'Progress synchronized',
      remainingTime,
      submitted: false
    });

  } catch (error) {
    console.error('Error syncing exam:', error);
    res.status(500).json({ message: 'Server error syncing progress' });
  }
});

router.post('/submit', verifyToken, async (req, res) => {
  try {
    const studentEmail = req.user.email;
    const { testId } = req.body;

    if (!testId) {
      return res.status(400).json({ message: 'testId is required' });
    }

    const studentExam = await StudentExam.findOne({ studentEmail, testId });

    if (!studentExam) {
      return res.status(404).json({ message: 'Exam session not found' });
    }

    if (studentExam.submitted) {
      return res.status(400).json({ message: 'Exam has already been submitted' });
    }

    studentExam.submittedAt = new Date();
    await calculateAndSaveResult(studentExam);

    const [questionsRaw, testDoc] = await Promise.all([
      ExamQuestion.find({ $or: [{ testId: studentExam.testId }, { testName: studentExam.testName }] }),
      studentExam.testId ? Test.findById(studentExam.testId).select('pattern availableUntil resultsReleasedAt') : null
    ]);
    if (areResultsPending(testDoc)) {
      return res.json({ message: 'Exam submitted successfully', submittedAt: studentExam.submittedAt, resultsPending: true });
    }
    const questions = annotateNegativeMarks(sortQuestionsByPattern(questionsRaw, testDoc?.pattern), testDoc?.pattern);

    res.json({
      message: 'Exam submitted successfully',
      submittedAt: studentExam.submittedAt,
      score: studentExam.score,
      maxScore: studentExam.maxScore,
      totalQuestions: studentExam.totalQuestions,
      correctCount: studentExam.correctCount,
      wrongCount: studentExam.wrongCount,
      unansweredCount: studentExam.unansweredCount,
      percentage: studentExam.percentage,
      questions
    });

  } catch (error) {
    console.error('Error submitting exam:', error);
    res.status(500).json({ message: 'Server error submitting exam' });
  }
});

router.post('/admin/tests/:id/release', verifyToken, isAdmin, async (req, res) => {
  try {
    const testDoc = await Test.findById(req.params.id);
    if (!testDoc) {
      return res.status(404).json({ message: 'Test not found' });
    }
    if (!testDoc.availableUntil) {
      return res.status(400).json({ message: 'This test has no closing time, so students already see their results' });
    }
    if (!isClosed(testDoc)) {
      return res.status(400).json({ message: 'Results can be released only after the test closes' });
    }

    // Students who closed the browser still have open attempts; grade them so they are ranked too.
    const openAttempts = await StudentExam.find({ testId: testDoc._id, submitted: false });
    for (const attempt of openAttempts) {
      attempt.submittedAt = attemptDeadline(attempt.startedAt, testDoc);
      await calculateAndSaveResult(attempt);
    }

    // Only the request that actually releases sends the announcement, so a double click cannot send two.
    let firstRelease = false;
    if (!testDoc.resultsReleasedAt) {
      testDoc.resultsReleasedAt = new Date();
      const { modifiedCount } = await Test.updateOne(
        { _id: testDoc._id, resultsReleasedAt: null },
        { resultsReleasedAt: testDoc.resultsReleasedAt }
      );
      firstRelease = modifiedCount === 1;
    }
    const studentsRanked = await StudentExam.countDocuments({ testId: testDoc._id, submitted: true });

    // A failed send must not fail the release; it can be resent from Announcements.
    let announcementSent = null;
    if (firstRelease && studentsRanked > 0) {
      try {
        const emails = await StudentExam.distinct('studentEmail', { testId: testDoc._id, submitted: true });
        const userIds = await User.distinct('_id', { email: { $in: emails } });
        const announcement = await announceResults({ testId: testDoc._id, testName: testDoc.name, userIds, createdBy: req.user.email || '' });
        announcementSent = announcement?.notifyStatus === 'sent';
      } catch (error) {
        console.error('Results released, but the announcement failed', error);
        announcementSent = false;
      }
    }
    res.json({ resultsReleasedAt: testDoc.resultsReleasedAt, studentsRanked, announcementSent });
  } catch (error) {
    console.error('Server error releasing results', error);
    res.status(500).json({ message: 'Server error releasing results' });
  }
});

router.get('/admin/tests-summary', verifyToken, isAdmin, async (req, res) => {
  try {
    const summary = await StudentExam.aggregate([
      { $match: { submitted: true } },
      {
        $group: {
          _id: { testId: '$testId', testName: '$testName' },
          studentsAttempted: { $sum: 1 },
          lastSubmittedAt: { $max: '$submittedAt' },
          averagePercentage: { $avg: '$percentage' }
        }
      },
      { $sort: { lastSubmittedAt: -1 } }
    ]);

    res.json(summary.map((row) => ({
      testId: row._id.testId || null,
      testName: row._id.testName,
      studentsAttempted: row.studentsAttempted,
      lastSubmittedAt: row.lastSubmittedAt,
      averagePercentage: typeof row.averagePercentage === 'number' ? parseFloat(row.averagePercentage.toFixed(2)) : 0
    })));
  } catch (error) {
    console.error('Server error retrieving test summary', error);
    res.status(500).json({ message: 'Server error retrieving test summary' });
  }
});

router.get('/admin/results', verifyToken, isAdmin, async (req, res) => {
  try {
    const { testId, testName } = req.query;
    const query = { submitted: true };
    if (testId) {
      query.testId = testId;
    } else if (testName) {
      query.testName = testName;
    }

    const results = await StudentExam.find(query).sort({ submittedAt: -1 });
    res.json(await attachStudentNames(results));
  } catch (error) {
    console.error('Server error retrieving results', error);
    res.status(500).json({ message: 'Server error retrieving results' });
  }
});

router.get('/admin/results/:id', verifyToken, isAdmin, async (req, res) => {
  try {
    const studentExam = await StudentExam.findById(req.params.id);
    if (!studentExam) {
      return res.status(404).json({ message: 'Result not found' });
    }
    const [questionsRaw, testDoc] = await Promise.all([
      ExamQuestion.find({ $or: [{ testId: studentExam.testId }, { testName: studentExam.testName }] }),
      studentExam.testId ? Test.findById(studentExam.testId).select('pattern') : null
    ]);
    const questions = sortQuestionsByPattern(questionsRaw, testDoc?.pattern);
    const [studentExamWithName] = await attachStudentNames([studentExam]);
    res.json({
      studentExam: studentExamWithName,
      questions
    });
  } catch (error) {
    console.error('Server error retrieving result detail', error);
    res.status(500).json({ message: 'Server error retrieving result detail' });
  }
});

router.delete('/admin/results/:id', verifyToken, isAdmin, async (req, res) => {
  try {
    const studentExam = await StudentExam.findByIdAndDelete(req.params.id);
    if (!studentExam) {
      return res.status(404).json({ message: 'Result not found' });
    }
    res.json({ message: 'Exam result/attempt deleted successfully' });
  } catch (error) {
    console.error('Server error deleting result', error);
    res.status(500).json({ message: 'Server error deleting result' });
  }
});

module.exports = router;
