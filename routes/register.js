const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../database');

const router = express.Router();

// Handle school registration form
router.post('/register', (req, res) => {
  const {
    school_name, address, phone, email, facilities, management,
    admin_name, admin_email, payment_reference, payment_date, payment_note
  } = req.body;
  const adminPassword = String(req.body.admin_password || '');
  const confirmPassword = String(req.body.confirm_password || '');

  // Basic validation
  if (!school_name || !admin_name || !admin_email || !adminPassword || !confirmPassword) {
    return res.status(400).json({ success: false, message: 'Please fill in all required fields.' });
  }
  if (adminPassword !== confirmPassword) {
    return res.status(400).json({ success: false, message: 'The passwords do not match.' });
  }
  if (adminPassword.length < 8 || adminPassword.length > 100) {
    return res.status(400).json({ success: false, message: 'Password must be between 8 and 100 characters.' });
  }
  if (!payment_reference || String(payment_reference).trim().length < 3) {
    return res.status(400).json({ success: false, message: 'Please enter the payment or transaction reference.' });
  }
  if (!payment_date) {
    return res.status(400).json({ success: false, message: 'Please enter the advance payment date.' });
  }

  // Check if the admin email is already used
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(admin_email);
  if (existing) {
    return res.status(400).json({ success: false, message: 'This email is already registered.' });
  }

  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      const schoolResult = db.prepare(
        `INSERT INTO schools
          (name, address, phone, email, facilities, management, subscription_status)
         VALUES (?, ?, ?, ?, ?, ?, 'pending')`
      ).run(school_name, address || '', phone || '', email || '', facilities || '', management || '');

      const schoolId = Number(schoolResult.lastInsertRowid);
      const hashed = bcrypt.hashSync(adminPassword, 10);
      const userResult = db.prepare(
        'INSERT INTO users (school_id, full_name, email, password, role) VALUES (?, ?, ?, ?, ?)'
      ).run(schoolId, admin_name, String(admin_email).trim().toLowerCase(), hashed, 'admin');

      db.prepare(
        `INSERT INTO subscription_payments
          (school_id, payment_type, amount, payment_method, payment_reference, payment_date, note, status, submitted_by)
         VALUES (?, 'advance', 5000, 'Cash', ?, ?, ?, 'pending', ?)`
      ).run(
        schoolId,
        String(payment_reference).trim(),
        String(payment_date).trim(),
        String(payment_note || '').trim(),
        Number(userResult.lastInsertRowid)
      );

      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch (rollbackErr) {
        console.error('Could not roll back school registration:', rollbackErr);
      }
      throw err;
    }

    res.json({
      success: true,
      message: 'Registration submitted. Your school will be available after the advance payment is verified.'
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
  }
});

module.exports = router;