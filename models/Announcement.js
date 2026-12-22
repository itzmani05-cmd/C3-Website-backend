const mongoose = require('mongoose');

// Shared collection: the admin website writes announcements, the student-app server reads them to notify students.
const announcementSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 100 },
    message: { type: String, required: true, trim: true, maxlength: 1000 },
    audience: {
      // 'students' is only used by automatic messages, such as released test results.
      type: { type: String, enum: ['all', 'exam', 'students'], required: true, default: 'all' },
      examId: { type: mongoose.Schema.Types.ObjectId, ref: 'Exam' },
      userIds: { type: [mongoose.Schema.Types.ObjectId], ref: 'User', default: undefined },
      testName: String,
      testId: { type: mongoose.Schema.Types.ObjectId, ref: 'Test' },
    },
    status: { type: String, enum: ['published', 'inactive'], default: 'published' },
    // Whether the app server accepted the send request. "failed" can be retried safely (notifications are deduplicated).
    notifyStatus: { type: String, enum: ['pending', 'sent', 'failed'], default: 'pending' },
    stats: {
      targeted: { type: Number, default: 0 },
      created: { type: Number, default: 0 },
      duplicates: { type: Number, default: 0 },
    },
    createdBy: String,
    publishedAt: { type: Date, default: Date.now },
  },
  { timestamps: true, collection: 'announcements' }
);

announcementSchema.index({ publishedAt: -1 });

module.exports = mongoose.model('Announcement', announcementSchema);
