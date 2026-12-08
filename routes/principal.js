const express = require('express');
const db = require('../database');

const router = express.Router();

// Only a logged-in principal can use these routes
router.use((req, res, next) => {
  if (!req.session.user) {
    return res.status(401).json({ success: false, message: 'Not logged in.' });
  }
  if (req.session.user.role !== 'principal') {
    return res.status(403).json({ success: false, message: 'Principal access only.' });
  }
  next();
});

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function localDate() {
  const now = new Date();
  return now.getFullYear() + '-' +
    String(now.getMonth() + 1).padStart(2, '0') + '-' +
    String(now.getDate()).padStart(2, '0');
}

// Amount still unpaid on a voucher (v = fee_vouchers table)
const BALANCE = '(v.amount - COALESCE((SELECT SUM(p.amount) FROM fee_payments p WHERE p.voucher_id = v.id), 0))';

// ---------- Overview ----------
router.get('/overview', (req, res) => {
  const sid = req.session.user.school_id;
  const today = localDate();
  const month = today.slice(0, 7);

  const count = (sql) => Number(db.prepare(sql).get(sid).total);

  // Today's attendance across the whole school
  const counts = { present: 0, absent: 0, late: 0, leave: 0 };
  db.prepare('SELECT status, COUNT(*) AS total FROM attendance WHERE school_id = ? AND date = ? GROUP BY status')
    .all(sid, today)
    .forEach(function (r) { counts[r.status] = Number(r.total); });

  const marked = counts.present + counts.absent + counts.late + counts.leave;

  // Fees
  const collected = db.prepare(
    'SELECT COALESCE(SUM(amount), 0) AS total FROM fee_payments WHERE school_id = ? AND paid_on LIKE ?'
  ).get(sid, month + '-%');

  const outstanding = db.prepare(`
    SELECT COALESCE(SUM(balance), 0) AS total
    FROM (SELECT ${BALANCE} AS balance FROM fee_vouchers v WHERE v.school_id = ?)
    WHERE balance > 0
  `).get(sid);

  const defaulters = db.prepare(`
    SELECT COUNT(DISTINCT student_id) AS total
    FROM (
      SELECT v.student_id AS student_id, ${BALANCE} AS balance
      FROM fee_vouchers v WHERE v.school_id = ? AND v.due_date < ?
    )
    WHERE balance > 0
  `).get(sid, today);

  // Latest notices
  const notices = db.prepare(`
    SELECT n.id, n.title, n.audience, n.created_at, c.name AS class_name, c.section
    FROM notices n
    LEFT JOIN classes c ON c.id = n.class_id
    WHERE n.school_id = ?
    ORDER BY n.id DESC LIMIT 5
  `).all(sid);

  res.json({
    success: true,
    students: count('SELECT COUNT(*) AS total FROM students WHERE school_id = ?'),
    teachers: count("SELECT COUNT(*) AS total FROM users WHERE school_id = ? AND role = 'teacher'"),
    classes: count('SELECT COUNT(*) AS total FROM classes WHERE school_id = ?'),
    attendance_today: {
      present: counts.present,
      absent: counts.absent,
      late: counts.late,
      leave: counts.leave,
      marked: marked,
      percentage: marked ? Math.round(((counts.present + counts.late) / marked) * 100) : null
    },
    fees: {
      collected_this_month: Number(collected.total),
      outstanding_total: Number(outstanding.total),
      defaulters: Number(defaulters.total)
    },
    notices
  });
});

// ---------- Attendance of every class on one date ----------
router.get('/attendance', (req, res) => {
  const sid = req.session.user.school_id;
  const date = req.query.date || localDate();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ success: false, message: 'Invalid date.' });
  }

  const countStatus = (status) =>
    `(SELECT COUNT(*) FROM attendance a WHERE a.class_id = c.id AND a.date = ? AND a.status = '${status}')`;

  const rows = db.prepare(`
    SELECT c.id, c.name, c.section,
           (SELECT COUNT(*) FROM students st WHERE st.class_id = c.id) AS total,
           ${countStatus('present')} AS present,
           ${countStatus('absent')} AS absent,
           ${countStatus('late')} AS late,
           ${countStatus('leave')} AS leave_count
    FROM classes c
    WHERE c.school_id = ?
    ORDER BY c.name, c.section
  `).all(date, date, date, date, sid);

  const classes = rows.map(function (r) {
    const total = Number(r.total);
    const present = Number(r.present);
    const absent = Number(r.absent);
    const late = Number(r.late);
    const leave = Number(r.leave_count);
    const marked = present + absent + late + leave;

    return {
      id: r.id,
      name: r.name,
      section: r.section,
      total: total,
      present: present,
      absent: absent,
      late: late,
      leave: leave,
      not_marked: Math.max(total - marked, 0),
      percentage: marked ? Math.round(((present + late) / marked) * 100) : null
    };
  });

  res.json({ success: true, date, classes });
});

// ---------- Students with low attendance in a month ----------
router.get('/low-attendance', (req, res) => {
  const sid = req.session.user.school_id;
  const month = req.query.month || localDate().slice(0, 7);

  if (!/^\d{4}-\d{2}$/.test(month)) {
    return res.status(400).json({ success: false, message: 'Invalid month.' });
  }

  const rows = db.prepare(`
    SELECT st.id, st.full_name, st.roll_no, c.name AS class_name, c.section,
           SUM(CASE WHEN a.status IN ('present', 'late') THEN 1 ELSE 0 END) AS attended,
           SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent_days,
           COUNT(a.id) AS total
    FROM students st
    JOIN classes c ON c.id = st.class_id
    JOIN attendance a ON a.student_id = st.id AND a.date LIKE ?
    WHERE st.school_id = ?
    GROUP BY st.id
  `).all(month + '-%', sid);

  const students = rows
    .map(function (r) {
      const total = Number(r.total);
      return {
        id: r.id,
        full_name: r.full_name,
        roll_no: r.roll_no,
        class_name: r.class_name,
        section: r.section,
        absent: Number(r.absent_days),
        total: total,
        percentage: Math.round((Number(r.attended) / total) * 100)
      };
    })
    .filter(function (s) { return s.percentage < 75; })
    .sort(function (a, b) { return a.percentage - b.percentage; });

  res.json({ success: true, month, students });
});

// ---------- Teachers ----------
router.get('/teachers', (req, res) => {
  const sid = req.session.user.school_id;
  const today = localDate();
  const dayName = DAYS[new Date().getDay()];

  const rows = db.prepare(`
    SELECT u.id, u.full_name, u.email, u.phone,
           COUNT(t.id) AS periods_week,
           COUNT(DISTINCT t.class_id) AS classes,
           SUM(CASE WHEN t.day = ? THEN 1 ELSE 0 END) AS periods_today,
           (SELECT COUNT(*) FROM attendance a WHERE a.marked_by = u.id AND a.date = ?) AS marked_today
    FROM users u
    LEFT JOIN timetable t ON t.teacher_id = u.id
    WHERE u.school_id = ? AND u.role = 'teacher'
    GROUP BY u.id
    ORDER BY u.full_name
  `).all(dayName, today, sid);

  const teachers = rows.map(function (r) {
    return {
      id: r.id,
      full_name: r.full_name,
      email: r.email,
      phone: r.phone,
      classes: Number(r.classes),
      periods_week: Number(r.periods_week),
      periods_today: Number(r.periods_today || 0),
      marked_today: Number(r.marked_today)
    };
  });

  res.json({ success: true, day: dayName, teachers });
});

// ---------- Fee report of one month, class by class ----------
router.get('/fees', (req, res) => {
  const sid = req.session.user.school_id;
  const requestedMonth = String(req.query.month || '');
  const latest = db.prepare('SELECT MAX(month) AS month FROM fee_vouchers WHERE school_id = ?').get(sid);
  const month = requestedMonth || latest.month || localDate().slice(0, 7);

  if (!/^\d{4}-\d{2}$/.test(month)) {
    return res.status(400).json({ success: false, message: 'Invalid month.' });
  }

  const rows = db.prepare(`
    SELECT c.id, c.name, c.section,
           COUNT(v.id) AS vouchers,
           COALESCE(SUM(v.amount), 0) AS billed,
           COALESCE(SUM(COALESCE(p.paid, 0)), 0) AS collected
    FROM classes c
    LEFT JOIN students st ON st.class_id = c.id
    LEFT JOIN fee_vouchers v ON v.student_id = st.id AND v.month = ?
    LEFT JOIN (
      SELECT voucher_id, SUM(amount) AS paid FROM fee_payments GROUP BY voucher_id
    ) p ON p.voucher_id = v.id
    WHERE c.school_id = ?
    GROUP BY c.id
    ORDER BY c.name, c.section
  `).all(month, sid);

  const classes = rows.map(function (r) {
    const billed = Number(r.billed);
    const collected = Number(r.collected);
    return {
      id: r.id,
      name: r.name,
      section: r.section,
      vouchers: Number(r.vouchers),
      billed: billed,
      collected: collected,
      outstanding: billed - collected,
      percentage: billed ? Math.round((collected / billed) * 100) : null
    };
  });

  const totals = classes.reduce(function (sum, c) {
    sum.billed += c.billed;
    sum.collected += c.collected;
    return sum;
  }, { billed: 0, collected: 0 });

  res.json({
    success: true,
    month,
    totals: {
      billed: totals.billed,
      collected: totals.collected,
      outstanding: totals.billed - totals.collected
    },
    classes
  });
});

module.exports = router;