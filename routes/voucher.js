const express = require('express');
const db = require('../database');

const router = express.Router();

router.get('/voucher/:id', (req, res) => {
  const user = req.session.user;

  if (!user) {
    return res.status(401).json({ success: false, message: 'Not logged in.' });
  }
  if (!['accountant', 'admin', 'principal', 'parent'].includes(user.role)) {
    return res.status(403).json({ success: false, message: 'You do not have access to this page.' });
  }

  const voucher = db.prepare(`
    SELECT v.id, v.month, v.amount, v.due_date,
           st.full_name AS student_name, st.roll_no, st.parent_id,
           c.name AS class_name, c.section,
           pu.full_name AS parent_name
    FROM fee_vouchers v
    JOIN students st ON st.id = v.student_id
    JOIN classes c ON c.id = st.class_id
    LEFT JOIN users pu ON pu.id = st.parent_id
    WHERE v.id = ? AND v.school_id = ?
  `).get(req.params.id, user.school_id);

  // A parent can only open the voucher of their own child
  if (!voucher || (user.role === 'parent' && Number(voucher.parent_id) !== Number(user.id))) {
    return res.status(404).json({ success: false, message: 'Voucher not found.' });
  }

  const payments = db.prepare(
    'SELECT amount, paid_on, note FROM fee_payments WHERE voucher_id = ? ORDER BY id'
  ).all(voucher.id);

  const paid = payments.reduce(function (sum, p) { return sum + Number(p.amount); }, 0);
  const amount = Number(voucher.amount);
  const balance = amount - paid;

   const school = db.prepare(`
    SELECT name, address, phone,
           CASE WHEN logo IS NOT NULL AND logo != '' THEN 1 ELSE 0 END AS has_logo
    FROM schools WHERE id = ?
  `).get(user.school_id);
  res.json({
    success: true,
    role: user.role,
    school: { name: school.name, address: school.address, phone: school.phone, has_logo: Number(school.has_logo) === 1 },
    voucher: {
      number: 'V-' + String(voucher.id).padStart(5, '0'),
      month: voucher.month,
      due_date: voucher.due_date,
      student_name: voucher.student_name,
      roll_no: voucher.roll_no,
      class_name: voucher.class_name,
      section: voucher.section,
      parent_name: voucher.parent_name,
      amount: amount,
      paid: paid,
      balance: balance,
      status: balance <= 0 ? 'paid' : (paid > 0 ? 'partial' : 'unpaid')
    },
    payments: payments.map(function (p) {
      return { amount: Number(p.amount), paid_on: p.paid_on, note: p.note };
    })
  });
});

module.exports = router;