const express = require('express');
const db = require('../database');

const router = express.Router();

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// Only a logged-in teacher can use these routes
router.use((req, res, next) => {
  if (!req.session.user) {
    return res.status(401).json({ success: false, message: 'Not logged in.' });
  }
  if (req.session.user.role !== 'teacher') {
    return res.status(403).json({ success: false, message: 'Teacher access only.' });
  }
  next();
});

const PERIOD_QUERY = `
  SELECT t.id, t.day, t.start_time, t.end_time,
         s.name AS subject_name, c.name AS class_name, c.section
  FROM timetable t
  JOIN subjects s ON s.id = t.subject_id
  JOIN classes c ON c.id = t.class_id
  WHERE t.school_id = ? AND t.teacher_id = ?
`;

// Today's periods
router.get('/today', (req, res) => {
  const user = req.session.user;
  const today = DAYS[new Date().getDay()];

  const periods = db.prepare(PERIOD_QUERY + ' AND t.day = ? ORDER BY t.start_time')
    .all(user.school_id, user.id, today);

  res.json({ success: true, day: today, periods });
});

// Full weekly timetable
router.get('/week', (req, res) => {
  const user = req.session.user;

  const periods = db.prepare(PERIOD_QUERY + ' ORDER BY t.start_time')
    .all(user.school_id, user.id);

  res.json({ success: true, periods });
});

// Latest notifications
router.get('/notifications', (req, res) => {
  const user = req.session.user;

  const notifications = db.prepare(
    'SELECT id, message, is_read, created_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 30'
  ).all(user.id);

  const unread = Number(
    db.prepare('SELECT COUNT(*) AS total FROM notifications WHERE user_id = ? AND is_read = 0').get(user.id).total
  );

  res.json({ success: true, notifications, unread });
});

// Mark all notifications as read
router.post('/notifications/read-all', (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.session.user.id);
  res.json({ success: true });
});
// ---------- Attendance ----------
const STATUSES = ['present', 'absent', 'late', 'leave'];

function localDate() {
  const now = new Date();
  return now.getFullYear() + '-' +
    String(now.getMonth() + 1).padStart(2, '0') + '-' +
    String(now.getDate()).padStart(2, '0');
}

// A teacher can mark attendance for any class in their own school
function belongsToSchool(user, classId) {
  return db.prepare(
    'SELECT 1 AS ok FROM classes WHERE school_id = ? AND id = ? LIMIT 1'
  ).get(user.school_id, classId);
}

// Classes in this teacher's school
router.get('/attendance/classes', (req, res) => {
  const user = req.session.user;
  const classes = db.prepare(`
    SELECT id, name, section
    FROM classes
    WHERE school_id = ?
    ORDER BY name, section, id
  `).all(user.school_id);

  res.json({ success: true, classes });
});

// Monthly summary of one class
router.get('/attendance/summary', (req, res) => {
  const user = req.session.user;
  const classId = Number(req.query.class_id);
  const month = req.query.month || localDate().slice(0, 7);

  if (!/^\d{4}-\d{2}$/.test(month)) {
    return res.status(400).json({ success: false, message: 'Invalid month.' });
  }
  if (!classId || !belongsToSchool(user, classId)) {
    return res.status(400).json({ success: false, message: 'Please select a class from your school.' });
  }

  const rows = db.prepare(`
    SELECT st.id, st.full_name, st.roll_no,
           SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present_days,
           SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent_days,
           SUM(CASE WHEN a.status = 'late' THEN 1 ELSE 0 END) AS late_days,
           SUM(CASE WHEN a.status = 'leave' THEN 1 ELSE 0 END) AS leave_days,
           COUNT(a.id) AS total_days
    FROM students st
    LEFT JOIN attendance a ON a.student_id = st.id AND a.date LIKE ?
    WHERE st.school_id = ? AND st.class_id = ?
    GROUP BY st.id
    ORDER BY CAST(st.roll_no AS INTEGER), st.full_name
  `).all(month + '-%', user.school_id, classId);

  // Present and late count as attended
  const students = rows.map(function (r) {
    const total = Number(r.total_days);
    const attended = Number(r.present_days) + Number(r.late_days);
    return {
      id: r.id,
      full_name: r.full_name,
      roll_no: r.roll_no,
      present: Number(r.present_days),
      absent: Number(r.absent_days),
      late: Number(r.late_days),
      leave: Number(r.leave_days),
      total: total,
      percentage: total ? Math.round((attended / total) * 100) : null
    };
  });

  res.json({ success: true, month, students });
});

// Students of a class with their attendance on one date
router.get('/attendance', (req, res) => {
  const user = req.session.user;
  const classId = Number(req.query.class_id);
  const date = req.query.date || localDate();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ success: false, message: 'Invalid date.' });
  }
  if (!classId || !belongsToSchool(user, classId)) {
    return res.status(400).json({ success: false, message: 'Please select a class from your school.' });
  }

  const students = db.prepare(`
    SELECT st.id, st.full_name, st.roll_no, a.status
    FROM students st
    LEFT JOIN attendance a ON a.student_id = st.id AND a.date = ?
    WHERE st.school_id = ? AND st.class_id = ?
    ORDER BY CAST(st.roll_no AS INTEGER), st.full_name
  `).all(date, user.school_id, classId);

  res.json({ success: true, date, students });
});

// Save attendance (updates the records if they already exist)
router.post('/attendance', (req, res) => {
  const user = req.session.user;
  const classId = Number(req.body.class_id);
  const date = req.body.date;
  const records = req.body.records;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
    return res.status(400).json({ success: false, message: 'Invalid date.' });
  }
  if (date > localDate()) {
    return res.status(400).json({ success: false, message: 'You cannot mark attendance for a future date.' });
  }
  if (!classId || !belongsToSchool(user, classId)) {
    return res.status(400).json({ success: false, message: 'Please select a class from your school.' });
  }
  if (!Array.isArray(records) || records.length === 0) {
    return res.status(400).json({ success: false, message: 'There are no students to save.' });
  }

  // Check every record before saving anything
  const validIds = new Set(
    db.prepare('SELECT id FROM students WHERE school_id = ? AND class_id = ?')
      .all(user.school_id, classId).map(function (s) { return Number(s.id); })
  );
  for (const r of records) {
    if (!validIds.has(Number(r.student_id)) || !STATUSES.includes(r.status)) {
      return res.status(400).json({ success: false, message: 'Invalid attendance data.' });
    }
  }

  const save = db.prepare(`
    INSERT INTO attendance (school_id, student_id, class_id, date, status, marked_by)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(student_id, date) DO UPDATE SET
      status = excluded.status,
      class_id = excluded.class_id,
      marked_by = excluded.marked_by
  `);

  db.exec('BEGIN');
  try {
    records.forEach(function (r) {
      save.run(user.school_id, Number(r.student_id), classId, date, r.status, user.id);
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    console.error(err);
    return res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
  }

  res.json({ success: true, message: 'Attendance saved for ' + records.length + ' students.' });
});
// ---------- Exam marks ----------

// A subject must belong to the teacher's school.
function subjectBelongsToSchool(user, subjectId) {
  return db.prepare(
    'SELECT 1 AS ok FROM subjects WHERE school_id = ? AND id = ? LIMIT 1'
  ).get(user.school_id, subjectId);
}

// Exams of this teacher's classes, with the subjects they teach in each class
router.get('/marks/options', (req, res) => {
  const user = req.session.user;

  const exams = db.prepare(`
    SELECT e.id, e.name, e.total_marks, e.class_id, c.name AS class_name, c.section
    FROM exams e
    JOIN classes c ON c.id = e.class_id
    WHERE e.school_id = ?
      AND e.class_id IN (
        SELECT class_id FROM teacher_subject_assignments
        WHERE school_id = ? AND teacher_id = ?
      )
    ORDER BY e.id DESC
  `).all(user.school_id, user.school_id, user.id);

  const subjects = db.prepare(`
    SELECT id, name
    FROM subjects
    WHERE school_id = ?
    ORDER BY name
  `).all(user.school_id).map(function (s) {
    return { class_id: null, id: s.id, name: s.name };
  });

  res.json({
    success: true,
    exams: exams.map(function (e) {
      return {
        id: e.id,
        name: e.name,
        total_marks: Number(e.total_marks),
        class_name: e.class_name,
        section: e.section,
        subjects: subjects
          .map(function (s) { return { id: s.id, name: s.name }; })
      };
    })
  });
});

// Students of the class with their marks in one subject
router.get('/marks', (req, res) => {
  const user = req.session.user;
  const examId = Number(req.query.exam_id);
  const subjectId = Number(req.query.subject_id);

  const exam = db.prepare('SELECT id, class_id, total_marks FROM exams WHERE id = ? AND school_id = ?')
    .get(examId, user.school_id);

  if (!exam || !subjectBelongsToSchool(user, subjectId)) {
    return res.status(400).json({ success: false, message: 'Please select a subject from your school.' });
  }

  const students = db.prepare(`
    SELECT st.id, st.full_name, st.roll_no, r.marks
    FROM students st
    LEFT JOIN results r ON r.student_id = st.id AND r.exam_id = ? AND r.subject_id = ?
    WHERE st.school_id = ? AND st.class_id = ?
    ORDER BY CAST(st.roll_no AS INTEGER), st.full_name
  `).all(examId, subjectId, user.school_id, exam.class_id);

  res.json({ success: true, total_marks: Number(exam.total_marks), students });
});

// Save marks (an empty box clears the marks of that student)
router.post('/marks', (req, res) => {
  const user = req.session.user;
  const examId = Number(req.body.exam_id);
  const subjectId = Number(req.body.subject_id);
  const records = req.body.records;

  const exam = db.prepare('SELECT id, class_id, total_marks FROM exams WHERE id = ? AND school_id = ?')
    .get(examId, user.school_id);

  if (!exam || !subjectBelongsToSchool(user, subjectId)) {
    return res.status(400).json({ success: false, message: 'Please select a subject from your school.' });
  }
  if (!Array.isArray(records) || records.length === 0) {
    return res.status(400).json({ success: false, message: 'There are no students to save.' });
  }

  const total = Number(exam.total_marks);
  const validIds = new Set(
    db.prepare('SELECT id FROM students WHERE school_id = ? AND class_id = ?')
      .all(user.school_id, exam.class_id).map(function (s) { return Number(s.id); })
  );

  // Check every record before saving anything
  const clean = [];
  for (const r of records) {
    if (!validIds.has(Number(r.student_id))) {
      return res.status(400).json({ success: false, message: 'Invalid student in the list.' });
    }
    if (r.marks === '' || r.marks === null || r.marks === undefined) {
      clean.push({ student_id: Number(r.student_id), marks: null });
      continue;
    }
    const marks = Number(r.marks);
    if (!Number.isInteger(marks) || marks < 0 || marks > total) {
      return res.status(400).json({ success: false, message: 'Marks must be whole numbers between 0 and ' + total + '.' });
    }
    clean.push({ student_id: Number(r.student_id), marks: marks });
  }

  const save = db.prepare(`
    INSERT INTO results (school_id, exam_id, student_id, subject_id, marks, entered_by)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(exam_id, student_id, subject_id) DO UPDATE SET
      marks = excluded.marks,
      entered_by = excluded.entered_by
  `);
  const remove = db.prepare('DELETE FROM results WHERE exam_id = ? AND student_id = ? AND subject_id = ?');

  let saved = 0;
  db.exec('BEGIN');
  try {
    clean.forEach(function (r) {
      if (r.marks === null) {
        remove.run(examId, r.student_id, subjectId);
      } else {
        save.run(user.school_id, examId, r.student_id, subjectId, r.marks, user.id);
        saved += 1;
      }
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    console.error(err);
    return res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
  }

  res.json({ success: true, message: 'Marks saved for ' + saved + ' students.' });
});
// ---------- Homework ----------
// (localDate is already defined above in this file)

function daysBetween(fromDate, toDate) {
  const a = new Date(fromDate + 'T00:00:00');
  const b = new Date(toDate + 'T00:00:00');
  return Math.round((b - a) / 86400000);
}

// Only class and subject combinations assigned to this teacher
router.get('/homework/options', (req, res) => {
  const user = req.session.user;

  const assignments = db.prepare(`
    SELECT DISTINCT c.id AS class_id, c.name AS class_name, c.section,
           s.id AS subject_id, s.name AS subject_name
    FROM teacher_subject_assignments a
    JOIN classes c ON c.id = a.class_id
    JOIN subjects s ON s.id = a.subject_id
    WHERE a.school_id = ? AND a.teacher_id = ?
      AND c.school_id = ? AND s.school_id = ?
    ORDER BY c.name, c.section, s.name
  `).all(user.school_id, user.id, user.school_id, user.school_id);

  res.json({ success: true, assignments });
});

// Homework given by this teacher
router.get('/homework', (req, res) => {
  const user = req.session.user;
  const today = localDate();

  const rows = db.prepare(`
    SELECT h.id, h.title, h.details, h.assigned_on, h.due_date,
           c.name AS class_name, c.section, s.name AS subject_name
    FROM homework h
    JOIN classes c ON c.id = h.class_id
    JOIN subjects s ON s.id = h.subject_id
    WHERE h.school_id = ? AND h.teacher_id = ?
    ORDER BY h.due_date DESC, h.id DESC
    LIMIT 100
  `).all(user.school_id, user.id);

  const homework = rows.map(function (r) {
    return {
      id: r.id,
      title: r.title,
      details: r.details,
      assigned_on: r.assigned_on,
      due_date: r.due_date,
      class_name: r.class_name,
      section: r.section,
      subject_name: r.subject_name,
      days_left: daysBetween(today, r.due_date)
    };
  });

  res.json({ success: true, homework });
});

// Give new homework
router.post('/homework', (req, res) => {
  const user = req.session.user;
  const classId = Number(req.body.class_id);
  const subjectId = Number(req.body.subject_id);
  const title = String(req.body.title || '').trim();
  const details = String(req.body.details || '').trim();
  const dueDate = String(req.body.due_date || '');
  const today = localDate();

  if (!classId || !subjectId || !title) {
    return res.status(400).json({ success: false, message: 'Please choose a class and subject, and enter a title.' });
  }
  if (title.length > 120) {
    return res.status(400).json({ success: false, message: 'The title is too long (maximum 120 characters).' });
  }
  if (details.length > 2000) {
    return res.status(400).json({ success: false, message: 'The details are too long (maximum 2000 characters).' });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    return res.status(400).json({ success: false, message: 'Please choose a due date.' });
  }
  if (dueDate < today) {
    return res.status(400).json({ success: false, message: 'The due date cannot be in the past.' });
  }
  const schoolHasAssignment = db.prepare(`
    SELECT 1
    FROM teacher_subject_assignments a
    JOIN classes c ON c.id = a.class_id
    JOIN subjects s ON s.id = a.subject_id
    WHERE a.teacher_id = ? AND a.class_id = ? AND a.subject_id = ?
      AND a.school_id = ? AND c.school_id = ? AND s.school_id = ?
    LIMIT 1
  `).get(user.id, classId, subjectId, user.school_id, user.school_id, user.school_id);
  if (!schoolHasAssignment) {
    return res.status(400).json({ success: false, message: 'Please choose a class and subject from your school.' });
  }

  db.prepare(`
    INSERT INTO homework (school_id, class_id, subject_id, teacher_id, title, details, assigned_on, due_date)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(user.school_id, classId, subjectId, user.id, title, details, today, dueDate);

  res.json({ success: true, message: 'Homework posted successfully.' });
});

// Delete homework (a teacher can only delete their own)
router.delete('/homework/:id', (req, res) => {
  const user = req.session.user;
  const result = db.prepare('DELETE FROM homework WHERE id = ? AND school_id = ? AND teacher_id = ?')
    .run(req.params.id, user.school_id, user.id);

  if (Number(result.changes) === 0) {
    return res.status(404).json({ success: false, message: 'Homework not found.' });
  }
  res.json({ success: true, message: 'Homework deleted.' });
});

module.exports = router;