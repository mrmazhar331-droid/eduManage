const express = require('express');
const db = require('../database');

const router = express.Router();

// Only a logged-in parent can use these routes
router.use((req, res, next) => {
  if (!req.session.user) {
    return res.status(401).json({ success: false, message: 'Not logged in.' });
  }
  if (req.session.user.role !== 'parent') {
    return res.status(403).json({ success: false, message: 'Parent access only.' });
  }
  next();
});

function findChild(user, studentId) {
  return db.prepare(`
    SELECT st.id, st.class_id, st.full_name, st.roll_no,
           c.name AS class_name, c.section
    FROM students st
    JOIN classes c ON c.id = st.class_id
    WHERE st.id = ? AND st.school_id = ? AND st.parent_id = ?
  `).get(studentId, user.school_id, user.id);
}

// Students linked to the logged-in parent
router.get('/children', (req, res) => {
  const children = db.prepare(`
    SELECT st.id, st.class_id, st.full_name, st.roll_no,
           c.name AS class_name, c.section
    FROM students st
    JOIN classes c ON c.id = st.class_id
    WHERE st.school_id = ? AND st.parent_id = ?
    ORDER BY st.full_name
  `).all(req.session.user.school_id, req.session.user.id);

  res.json({ success: true, children });
});

// Monthly attendance for one linked child
router.get('/attendance', (req, res) => {
  const month = String(req.query.month || '');
  const studentId = Number(req.query.student_id);

  if (!/^\d{4}-\d{2}$/.test(month) || !studentId) {
    return res.status(400).json({ success: false, message: 'Invalid attendance request.' });
  }

  const child = findChild(req.session.user, studentId);
  if (!child) {
    return res.status(404).json({ success: false, message: 'Child not found.' });
  }

  const records = db.prepare(`
    SELECT date, status
    FROM attendance
    WHERE student_id = ? AND school_id = ? AND date LIKE ?
    ORDER BY date
  `).all(child.id, req.session.user.school_id, month + '-%');

  const summary = { present: 0, absent: 0, late: 0, leave: 0 };
  records.forEach((record) => { summary[record.status] += 1; });
  const attended = summary.present + summary.late;
  summary.percentage = records.length ? Math.round((attended / records.length) * 100) : null;

  res.json({ success: true, month, summary, records });
});

// Weekly timetable for one linked child
router.get('/timetable', (req, res) => {
  const studentId = Number(req.query.student_id);
  if (!studentId) {
    return res.status(400).json({ success: false, message: 'Invalid timetable request.' });
  }

  const child = findChild(req.session.user, studentId);
  if (!child) {
    return res.status(404).json({ success: false, message: 'Child not found.' });
  }

  const entries = db.prepare(`
    SELECT t.day, t.start_time, t.end_time,
           s.name AS subject_name, u.full_name AS teacher_name
    FROM timetable t
    JOIN subjects s ON s.id = t.subject_id
    JOIN users u ON u.id = t.teacher_id
    WHERE t.school_id = ? AND t.class_id = ?
    ORDER BY
      CASE t.day
        WHEN 'Monday' THEN 1 WHEN 'Tuesday' THEN 2 WHEN 'Wednesday' THEN 3
        WHEN 'Thursday' THEN 4 WHEN 'Friday' THEN 5 WHEN 'Saturday' THEN 6
      END,
      t.start_time
  `).all(req.session.user.school_id, child.class_id);

  res.json({ success: true, entries });
});
// Fee vouchers of one child
router.get('/fees', (req, res) => {
  const user = req.session.user;
  const studentId = Number(req.query.student_id);

  if (!studentId || !findChild(user, studentId)) {
    return res.status(404).json({ success: false, message: 'Student not found.' });
  }

  const now = new Date();
  const today = now.getFullYear() + '-' +
    String(now.getMonth() + 1).padStart(2, '0') + '-' +
    String(now.getDate()).padStart(2, '0');

  const rows = db.prepare(`
    SELECT v.id, v.month, v.amount, v.due_date,
           COALESCE((SELECT SUM(p.amount) FROM fee_payments p WHERE p.voucher_id = v.id), 0) AS paid
    FROM fee_vouchers v
    WHERE v.student_id = ?
    ORDER BY v.month DESC
  `).all(studentId);

  let outstanding = 0;
  const vouchers = rows.map(function (r) {
    const amount = Number(r.amount);
    const paid = Number(r.paid);
    const balance = amount - paid;
    if (balance > 0) outstanding += balance;

    return {
      id: r.id,
      month: r.month,
      due_date: r.due_date,
      amount: amount,
      paid: paid,
      balance: balance,
      status: balance <= 0 ? 'paid' : (paid > 0 ? 'partial' : 'unpaid'),
      overdue: balance > 0 && r.due_date < today
    };
  });

  res.json({ success: true, vouchers, outstanding });
});
// Exam results of one child
router.get('/results', (req, res) => {
  const { buildCard } = require('../resultsHelper');
  const user = req.session.user;
  const studentId = Number(req.query.student_id);

  if (!studentId || !findChild(user, studentId)) {
    return res.status(404).json({ success: false, message: 'Student not found.' });
  }

  const exams = db.prepare(`
    SELECT DISTINCT e.id
    FROM exams e
    JOIN results r ON r.exam_id = e.id
    WHERE e.school_id = ? AND r.student_id = ?
    ORDER BY e.id DESC
  `).all(user.school_id, studentId);

  const results = exams
    .map(function (e) { return buildCard(user.school_id, e.id, studentId); })
    .filter(Boolean)
    .map(function (c) {
      return {
        exam_id: c.exam.id,
        exam_name: c.exam.name,
        obtained: c.obtained,
        total: c.total,
        percentage: c.percentage,
        grade: c.grade,
        position: c.position,
        class_size: c.class_size,
        result: c.result,
        complete: c.complete
      };
    });

  res.json({ success: true, results });
});
// ---------- Homework diary ----------
function dateString(offsetDays) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.getFullYear() + '-' +
    String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

function daysBetween(fromDate, toDate) {
  const a = new Date(fromDate + 'T00:00:00');
  const b = new Date(toDate + 'T00:00:00');
  return Math.round((b - a) / 86400000);
}

// Homework of the child's class: everything still due, plus the last 30 days
router.get('/homework', (req, res) => {
  const user = req.session.user;
  const studentId = Number(req.query.student_id);
  const child = studentId ? findChild(user, studentId) : null;

  if (!child) {
    return res.status(404).json({ success: false, message: 'Student not found.' });
  }

  const today = dateString(0);
  const since = dateString(-30);

  const rows = db.prepare(`
    SELECT h.id, h.title, h.details, h.assigned_on, h.due_date,
           s.name AS subject_name, u.full_name AS teacher_name
    FROM homework h
    JOIN subjects s ON s.id = h.subject_id
    LEFT JOIN users u ON u.id = h.teacher_id
    WHERE h.school_id = ? AND h.class_id = ?
      AND (h.due_date >= ? OR h.assigned_on >= ?)
    ORDER BY h.due_date, h.id
  `).all(user.school_id, child.class_id, today, since);

  const homework = rows.map(function (r) {
    return {
      id: r.id,
      title: r.title,
      details: r.details,
      assigned_on: r.assigned_on,
      due_date: r.due_date,
      subject_name: r.subject_name,
      teacher_name: r.teacher_name,
      days_left: daysBetween(today, r.due_date)
    };
  });

  res.json({ success: true, homework });
});

module.exports = router;
