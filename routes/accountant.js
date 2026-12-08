const express = require('express');
const db = require('../database');

const router = express.Router();

// Only a logged-in accountant can use these routes
router.use((req, res, next) => {
  if (!req.session.user) {
    return res.status(401).json({ success: false, message: 'Not logged in.' });
  }
  if (req.session.user.role !== 'accountant') {
    return res.status(403).json({ success: false, message: 'Accountant access only.' });
  }
  next();
});

function localDate() {
  const now = new Date();
  return now.getFullYear() + '-' +
    String(now.getMonth() + 1).padStart(2, '0') + '-' +
    String(now.getDate()).padStart(2, '0');
}

// Amount still unpaid on a voucher (v = fee_vouchers table)
const BALANCE = '(v.amount - COALESCE((SELECT SUM(p.amount) FROM fee_payments p WHERE p.voucher_id = v.id), 0))';

function withStatus(row, today) {
  const amount = Number(row.amount);
  const paid = Number(row.paid);
  const balance = amount - paid;
  let status = 'unpaid';
  if (balance <= 0) status = 'paid';
  else if (paid > 0) status = 'partial';

  return {
    id: row.id,
    month: row.month,
    due_date: row.due_date,
    student_name: row.student_name,
    roll_no: row.roll_no,
    class_name: row.class_name,
    section: row.section,
    amount: amount,
    paid: paid,
    balance: balance,
    status: status,
    overdue: balance > 0 && row.due_date < today
  };
}

// ---------- Overview ----------
router.get('/overview', (req, res) => {
  const sid = req.session.user.school_id;
  const today = localDate();
  const month = today.slice(0, 7);

  const collected = db.prepare(
    'SELECT COALESCE(SUM(amount), 0) AS total FROM fee_payments WHERE school_id = ? AND paid_on LIKE ?'
  ).get(sid, month + '-%');

  const outstanding = db.prepare(`
    SELECT COUNT(*) AS vouchers, COALESCE(SUM(balance), 0) AS total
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

  res.json({
    success: true,
    collected_this_month: Number(collected.total),
    outstanding_total: Number(outstanding.total),
    unpaid_vouchers: Number(outstanding.vouchers),
    defaulters: Number(defaulters.total)
  });
});

// ---------- Fee structure ----------
router.get('/structure', (req, res) => {
  const sid = req.session.user.school_id;
  const classes = db.prepare(`
    SELECT c.id, c.name, c.section, f.monthly_fee
    FROM classes c
    LEFT JOIN fee_structure f ON f.class_id = c.id
    WHERE c.school_id = ?
    ORDER BY c.name, c.section
  `).all(sid);

  res.json({ success: true, classes });
});

router.put('/structure', (req, res) => {
  const sid = req.session.user.school_id;
  const classId = Number(req.body.class_id);
  const fee = Number(req.body.monthly_fee);

  if (!classId || !Number.isInteger(fee) || fee <= 0) {
    return res.status(400).json({ success: false, message: 'Please enter a valid fee amount (whole number above 0).' });
  }

  const cls = db.prepare('SELECT id FROM classes WHERE id = ? AND school_id = ?').get(classId, sid);
  if (!cls) {
    return res.status(404).json({ success: false, message: 'Class not found.' });
  }

  db.prepare(`
    INSERT INTO fee_structure (school_id, class_id, monthly_fee) VALUES (?, ?, ?)
    ON CONFLICT(class_id) DO UPDATE SET monthly_fee = excluded.monthly_fee
  `).run(sid, classId, fee);

  res.json({ success: true, message: 'Monthly fee saved. It applies to vouchers generated from now on.' });
});

// ---------- Generate vouchers ----------
router.post('/vouchers/generate', (req, res) => {
  const sid = req.session.user.school_id;
  const month = String(req.body.month || '');
  const dueDate = String(req.body.due_date || '');
  const classId = Number(req.body.class_id) || 0;

  if (!/^\d{4}-\d{2}$/.test(month)) {
    return res.status(400).json({ success: false, message: 'Please choose a month.' });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    return res.status(400).json({ success: false, message: 'Please choose a due date.' });
  }

  let sql = `
    SELECT st.id, f.monthly_fee
    FROM students st
    LEFT JOIN fee_structure f ON f.class_id = st.class_id
    WHERE st.school_id = ?`;
  const params = [sid];
  if (classId) {
    sql += ' AND st.class_id = ?';
    params.push(classId);
  }

  const students = db.prepare(sql).all(...params);
  if (students.length === 0) {
    return res.status(400).json({ success: false, message: 'There are no students to create vouchers for.' });
  }

  const insert = db.prepare(
    'INSERT OR IGNORE INTO fee_vouchers (school_id, student_id, month, amount, due_date) VALUES (?, ?, ?, ?, ?)'
  );

  let created = 0;
  let existing = 0;
  let noFee = 0;

  db.exec('BEGIN');
  try {
    students.forEach(function (s) {
      if (!s.monthly_fee) { noFee += 1; return; }
      const result = insert.run(sid, s.id, month, Number(s.monthly_fee), dueDate);
      if (Number(result.changes) > 0) created += 1;
      else existing += 1;
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    console.error(err);
    return res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
  }

  let message = created + ' vouchers created.';
  if (existing) message += ' ' + existing + ' already existed.';
  if (noFee) message += ' ' + noFee + ' students skipped because their class has no fee set.';

  res.json({ success: true, message: message });
});

// ---------- Voucher list ----------
router.get('/vouchers', (req, res) => {
  const sid = req.session.user.school_id;
  const today = localDate();
  const month = String(req.query.month || '');
  const classId = Number(req.query.class_id) || 0;
  const status = String(req.query.status || '');

  let sql = `
    SELECT v.id, v.month, v.amount, v.due_date,
           st.full_name AS student_name, st.roll_no,
           c.name AS class_name, c.section,
           COALESCE((SELECT SUM(p.amount) FROM fee_payments p WHERE p.voucher_id = v.id), 0) AS paid
    FROM fee_vouchers v
    JOIN students st ON st.id = v.student_id
    JOIN classes c ON c.id = st.class_id
    WHERE v.school_id = ?`;
  const params = [sid];

  if (/^\d{4}-\d{2}$/.test(month)) {
    sql += ' AND v.month = ?';
    params.push(month);
  }
  if (classId) {
    sql += ' AND st.class_id = ?';
    params.push(classId);
  }
  sql += ' ORDER BY c.name, c.section, CAST(st.roll_no AS INTEGER), st.full_name LIMIT 500';

  let vouchers = db.prepare(sql).all(...params).map(function (r) { return withStatus(r, today); });

  if (status === 'overdue') {
    vouchers = vouchers.filter(function (v) { return v.overdue; });
  } else if (['paid', 'partial', 'unpaid'].includes(status)) {
    vouchers = vouchers.filter(function (v) { return v.status === status; });
  }

  res.json({ success: true, vouchers });
});

// ---------- Receive a payment ----------
router.post('/payments', (req, res) => {
  const user = req.session.user;
  const voucherId = Number(req.body.voucher_id);
  const amount = Number(req.body.amount);
  const note = String(req.body.note || '').trim().slice(0, 200);

  if (!voucherId || !Number.isInteger(amount) || amount <= 0) {
    return res.status(400).json({ success: false, message: 'Please enter a valid amount (whole number above 0).' });
  }

  const voucher = db.prepare(`
    SELECT v.id, v.amount,
           COALESCE((SELECT SUM(p.amount) FROM fee_payments p WHERE p.voucher_id = v.id), 0) AS paid
    FROM fee_vouchers v
    WHERE v.id = ? AND v.school_id = ?
  `).get(voucherId, user.school_id);

  if (!voucher) {
    return res.status(404).json({ success: false, message: 'Voucher not found.' });
  }

  const balance = Number(voucher.amount) - Number(voucher.paid);
  if (balance <= 0) {
    return res.status(400).json({ success: false, message: 'This voucher is already fully paid.' });
  }
  if (amount > balance) {
    return res.status(400).json({ success: false, message: 'Amount is more than the balance of Rs. ' + balance + '.' });
  }

  db.prepare(
    'INSERT INTO fee_payments (school_id, voucher_id, amount, paid_on, note, received_by) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(user.school_id, voucherId, amount, localDate(), note, user.id);

  res.json({ success: true, message: 'Payment of Rs. ' + amount + ' received.' });
});

// ---------- Defaulters ----------
router.get('/defaulters', (req, res) => {
  const sid = req.session.user.school_id;
  const today = localDate();

  const defaulters = db.prepare(`
    SELECT st.id, st.full_name, st.roll_no,
           c.name AS class_name, c.section,
           pu.full_name AS parent_name, pu.phone AS parent_phone,
           COUNT(*) AS months, SUM(b.balance) AS total_due, MIN(b.due_date) AS oldest_due
    FROM (
      SELECT v.student_id AS student_id, v.due_date AS due_date, ${BALANCE} AS balance
      FROM fee_vouchers v
      WHERE v.school_id = ? AND v.due_date < ?
    ) b
    JOIN students st ON st.id = b.student_id
    JOIN classes c ON c.id = st.class_id
    LEFT JOIN users pu ON pu.id = st.parent_id
    WHERE b.balance > 0
    GROUP BY st.id
    ORDER BY total_due DESC
  `).all(sid, today).map(function (d) {
    return {
      id: d.id,
      full_name: d.full_name,
      roll_no: d.roll_no,
      class_name: d.class_name,
      section: d.section,
      parent_name: d.parent_name,
      parent_phone: d.parent_phone,
      months: Number(d.months),
      total_due: Number(d.total_due),
      oldest_due: d.oldest_due
    };
  });

  res.json({ success: true, defaulters });
});

module.exports = router;