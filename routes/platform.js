const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('../database');

const router = express.Router();

function runTransaction(operation) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch (rollbackErr) {
      console.error('Could not roll back platform transaction:', rollbackErr);
    }
    throw err;
  }
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function requirePlatformAdmin(req, res, next) {
  const ownerId = req.session.platform_owner && req.session.platform_owner.id;
  if (!ownerId || !db.prepare('SELECT id FROM platform_owners WHERE id = ?').get(ownerId)) {
    return res.status(401).json({ success: false, message: 'Owner sign-in required.' });
  }
  next();
}

const ownerLoginAttempts = new Map();
const ownerSetupAttempts = new Map();
const OWNER_LOGIN_WINDOW_MS = 15 * 60 * 1000;
const OWNER_LOGIN_MAX_ATTEMPTS = 5;

function isRateLimited(attempts, ip) {
  const record = attempts.get(ip);
  if (!record || Date.now() - record.startedAt >= OWNER_LOGIN_WINDOW_MS) {
    attempts.set(ip, { startedAt: Date.now(), count: 0 });
    return false;
  }
  return record.count >= OWNER_LOGIN_MAX_ATTEMPTS;
}

function recordFailure(attempts, ip) {
  const record = attempts.get(ip);
  if (record) record.count += 1;
}

setInterval(function () {
  const now = Date.now();
  [ownerLoginAttempts, ownerSetupAttempts].forEach(function (attempts) {
    attempts.forEach(function (record, ip) {
      if (now - record.startedAt >= OWNER_LOGIN_WINDOW_MS) attempts.delete(ip);
    });
  });
}, 10 * 60 * 1000).unref();

function addCalendarMonth(dateString) {
  const source = dateString ? new Date(dateString + 'T00:00:00Z') : new Date();
  if (Number.isNaN(source.getTime())) return null;
  const day = source.getUTCDate();
  source.setUTCDate(1);
  source.setUTCMonth(source.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(source.getUTCFullYear(), source.getUTCMonth() + 1, 0)).getUTCDate();
  source.setUTCDate(Math.min(day, lastDay));
  return source.toISOString().slice(0, 10);
}

router.get('/api/payment-config', (req, res) => {
  res.json({
    success: true,
    advanceAmount: 5000,
    monthlyAmount: 2000,
    currency: 'PKR',
    paymentDetails: String(process.env.PAYMENT_DETAILS || '').trim()
  });
});

router.get('/api/platform/setup-status', (req, res) => {
  const ownerExists = Boolean(db.prepare('SELECT id FROM platform_owners WHERE id = 1').get());
  res.json({ success: true, setupRequired: !ownerExists });
});

router.post('/api/platform/setup', (req, res) => {
  if (isRateLimited(ownerSetupAttempts, req.ip)) {
    return res.status(429).json({ success: false, message: 'Too many setup attempts. Try again in 15 minutes.' });
  }
  if (db.prepare('SELECT id FROM platform_owners WHERE id = 1').get()) {
    return res.status(409).json({ success: false, message: 'Owner setup has already been completed.' });
  }

  const setupKey = String(process.env.OWNER_SETUP_KEY || '');
  if (setupKey.length < 32) {
    return res.status(503).json({
      success: false,
      message: 'Owner setup is not configured. Add a random OWNER_SETUP_KEY of at least 32 characters to .env and restart the server.'
    });
  }

  const providedKey = String(req.body.setup_key || '');
  if (!safeEqual(providedKey, setupKey)) {
    recordFailure(ownerSetupAttempts, req.ip);
    return res.status(401).json({ success: false, message: 'Invalid setup key.' });
  }

  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const confirmPassword = String(req.body.confirm_password || '');
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ success: false, message: 'Enter a valid owner email address.' });
  }
  if (password.length < 12 || password.length > 100) {
    return res.status(400).json({ success: false, message: 'Owner password must be between 12 and 100 characters.' });
  }
  if (password !== confirmPassword) {
    return res.status(400).json({ success: false, message: 'The passwords do not match.' });
  }

  try {
    const created = runTransaction(() => {
      if (db.prepare('SELECT id FROM platform_owners WHERE id = 1').get()) {
        return false;
      }
      db.prepare('INSERT INTO platform_owners (id, email, password) VALUES (1, ?, ?)')
        .run(email, bcrypt.hashSync(password, 12));
      return true;
    });

    if (!created) {
      return res.status(409).json({ success: false, message: 'Owner setup has already been completed.' });
    }

    ownerSetupAttempts.delete(req.ip);
    res.status(201).json({ success: true, message: 'Owner account created. Sign in to continue.' });
  } catch (err) {
    console.error('Could not create the platform owner:', err);
    res.status(500).json({ success: false, message: 'Could not create the owner account.' });
  }
});

router.post('/api/platform/login', (req, res) => {
  if (isRateLimited(ownerLoginAttempts, req.ip)) {
    return res.status(429).json({ success: false, message: 'Too many sign-in attempts. Try again in 15 minutes.' });
  }
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!email || email.length > 254 || !password || password.length > 100) {
    recordFailure(ownerLoginAttempts, req.ip);
    return res.status(401).json({ success: false, message: 'Incorrect owner email or password.' });
  }
  const owner = db.prepare('SELECT id, email, password FROM platform_owners WHERE id = 1').get();

  if (!owner || owner.email !== email || !bcrypt.compareSync(password, owner.password)) {
    recordFailure(ownerLoginAttempts, req.ip);
    return res.status(401).json({ success: false, message: 'Incorrect owner email or password.' });
  }
  ownerLoginAttempts.delete(req.ip);

  req.session.regenerate(function (err) {
    if (err) return res.status(500).json({ success: false, message: 'Could not start the session.' });
    req.session.platform_owner = { id: owner.id, email: owner.email, role: 'owner' };
    res.json({ success: true, redirect: '/platform-admin.html' });
  });
});

router.post('/api/platform/logout', requirePlatformAdmin, (req, res) => {
  req.session.destroy(function () {
    res.json({ success: true });
  });
});

router.get('/api/platform/me', requirePlatformAdmin, (req, res) => {
  res.json({ success: true, owner: req.session.platform_owner });
});

router.post('/api/platform/change-password', requirePlatformAdmin, (req, res) => {
  const currentPassword = String(req.body.current_password || '');
  const newPassword = String(req.body.new_password || '');
  if (newPassword.length < 12 || newPassword.length > 100) {
    return res.status(400).json({ success: false, message: 'New password must be between 12 and 100 characters.' });
  }

  const owner = db.prepare('SELECT password FROM platform_owners WHERE id = ?')
    .get(req.session.platform_owner.id);
  if (!owner || !bcrypt.compareSync(currentPassword, owner.password)) {
    return res.status(400).json({ success: false, message: 'Current password is incorrect.' });
  }
  if (currentPassword === newPassword) {
    return res.status(400).json({ success: false, message: 'Choose a different password.' });
  }

  db.prepare('UPDATE platform_owners SET password = ? WHERE id = ?')
    .run(bcrypt.hashSync(newPassword, 12), req.session.platform_owner.id);
  res.json({ success: true, message: 'Owner password changed.' });
});

router.get('/api/platform/overview', requirePlatformAdmin, (req, res) => {
  res.json({
    success: true,
    schools: Number(db.prepare('SELECT COUNT(*) AS count FROM schools').get().count),
    users: Number(db.prepare('SELECT COUNT(*) AS count FROM users').get().count),
    pendingPayments: Number(db.prepare(
      "SELECT COUNT(*) AS count FROM subscription_payments WHERE status = 'pending'"
    ).get().count)
  });
});

router.get('/api/platform/schools', requirePlatformAdmin, (req, res) => {
  const schools = db.prepare(`
    SELECT s.id, s.name, s.email, s.phone, s.created_at, s.subscription_status,
           s.paid_until, s.next_due_date,
           (SELECT COUNT(*) FROM subscription_payments p WHERE p.school_id = s.id AND p.status = 'pending') AS pending_payments
    FROM schools s
    ORDER BY s.created_at DESC
  `).all();
  res.json({ success: true, schools });
});

router.put('/api/platform/schools/:id/status', requirePlatformAdmin, (req, res) => {
  const status = String(req.body.status || '');
  if (!['active', 'suspended'].includes(status)) {
    return res.status(400).json({ success: false, message: 'Select active or suspended status.' });
  }
  const result = db.prepare('UPDATE schools SET subscription_status = ? WHERE id = ?')
    .run(status, req.params.id);
  if (Number(result.changes) === 0) {
    return res.status(404).json({ success: false, message: 'School not found.' });
  }
  res.json({ success: true, message: 'School status updated.' });
});

router.get('/api/platform/users', requirePlatformAdmin, (req, res) => {
  const schoolId = Number(req.query.school_id);
  const role = String(req.query.role || '');
  const roles = ['admin', 'principal', 'teacher', 'accountant', 'parent'];
  let users;

  if (Number.isInteger(schoolId) && schoolId > 0 && roles.includes(role)) {
    users = db.prepare(`
      SELECT u.id, u.school_id, s.name AS school_name, u.full_name, u.email, u.role, u.phone
      FROM users u JOIN schools s ON s.id = u.school_id
      WHERE u.school_id = ? AND u.role = ?
      ORDER BY u.full_name
    `).all(schoolId, role);
  } else if (Number.isInteger(schoolId) && schoolId > 0) {
    users = db.prepare(`
      SELECT u.id, u.school_id, s.name AS school_name, u.full_name, u.email, u.role, u.phone
      FROM users u JOIN schools s ON s.id = u.school_id
      WHERE u.school_id = ?
      ORDER BY u.role, u.full_name
    `).all(schoolId);
  } else if (roles.includes(role)) {
    users = db.prepare(`
      SELECT u.id, u.school_id, s.name AS school_name, u.full_name, u.email, u.role, u.phone
      FROM users u JOIN schools s ON s.id = u.school_id
      WHERE u.role = ?
      ORDER BY s.name, u.full_name
    `).all(role);
  } else {
    users = db.prepare(`
      SELECT u.id, u.school_id, s.name AS school_name, u.full_name, u.email, u.role, u.phone
      FROM users u JOIN schools s ON s.id = u.school_id
      ORDER BY s.name, u.role, u.full_name
    `).all();
  }
  res.json({ success: true, users });
});

router.post('/api/platform/users', requirePlatformAdmin, (req, res) => {
  const schoolId = Number(req.body.school_id);
  const fullName = String(req.body.full_name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const phone = String(req.body.phone || '').trim();
  const role = String(req.body.role || '');
  const password = String(req.body.password || '');
  const roles = ['admin', 'principal', 'teacher', 'accountant', 'parent'];

  if (!Number.isInteger(schoolId) || !db.prepare('SELECT id FROM schools WHERE id = ?').get(schoolId)) {
    return res.status(400).json({ success: false, message: 'Select a valid school.' });
  }
  if (!fullName || fullName.length > 200 ||
      email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ success: false, message: 'Enter a valid name and email address.' });
  }
  if (!roles.includes(role)) {
    return res.status(400).json({ success: false, message: 'Select a valid school role.' });
  }
  if (password.length < 8 || password.length > 100) {
    return res.status(400).json({ success: false, message: 'Password must be between 8 and 100 characters.' });
  }
  if (db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(email)) {
    return res.status(400).json({ success: false, message: 'This email is already registered.' });
  }

  try {
    db.prepare(`
      INSERT INTO users (school_id, full_name, email, password, role, phone)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(schoolId, fullName, email, bcrypt.hashSync(password, 10), role, phone);
    res.status(201).json({ success: true, message: 'User account created.' });
  } catch (err) {
    console.error('Could not create school user:', err);
    res.status(500).json({ success: false, message: 'Could not create the user account.' });
  }
});

router.put('/api/platform/users/:id', requirePlatformAdmin, (req, res) => {
  const userId = Number(req.params.id);
  const fullName = String(req.body.full_name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const phone = String(req.body.phone || '').trim();
  const role = String(req.body.role || '');
  const roles = ['admin', 'principal', 'teacher', 'accountant', 'parent'];

  if (!Number.isInteger(userId) || !fullName || fullName.length > 200 ||
      email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !roles.includes(role)) {
    return res.status(400).json({ success: false, message: 'Enter valid user details and role.' });
  }
  const target = db.prepare('SELECT id, role FROM users WHERE id = ?').get(userId);
  if (!target) return res.status(404).json({ success: false, message: 'User not found.' });
  if (db.prepare('SELECT id FROM users WHERE lower(email) = ? AND id != ?').get(email, userId)) {
    return res.status(400).json({ success: false, message: 'This email is already registered.' });
  }

  db.prepare('UPDATE users SET full_name = ?, email = ?, phone = ?, role = ? WHERE id = ?')
    .run(fullName, email, phone, role, userId);
  if (target.role === 'teacher' && role !== 'teacher') {
    db.prepare('DELETE FROM timetable WHERE teacher_id = ?').run(userId);
    db.prepare('DELETE FROM teacher_subject_assignments WHERE teacher_id = ?').run(userId);
  }
  res.json({ success: true, message: 'User account updated.' });
});

router.put('/api/platform/users/:id/password', requirePlatformAdmin, (req, res) => {
  const userId = Number(req.params.id);
  const password = String(req.body.password || '');
  if (!Number.isInteger(userId) || password.length < 8 || password.length > 100) {
    return res.status(400).json({ success: false, message: 'Password must be between 8 and 100 characters.' });
  }
  const result = db.prepare('UPDATE users SET password = ? WHERE id = ?')
    .run(bcrypt.hashSync(password, 10), userId);
  if (Number(result.changes) === 0) return res.status(404).json({ success: false, message: 'User not found.' });
  res.json({ success: true, message: 'User password reset.' });
});

router.delete('/api/platform/users/:id', requirePlatformAdmin, (req, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId)) return res.status(400).json({ success: false, message: 'Invalid user.' });
  const target = db.prepare('SELECT id FROM users WHERE id = ?').get(userId);
  if (!target) return res.status(404).json({ success: false, message: 'User not found.' });

  const deleteUser = () => {
    db.prepare('UPDATE students SET parent_id = NULL WHERE parent_id = ?').run(userId);
    db.prepare('UPDATE attendance SET marked_by = NULL WHERE marked_by = ?').run(userId);
    db.prepare('UPDATE fee_payments SET received_by = NULL WHERE received_by = ?').run(userId);
    db.prepare('UPDATE notices SET posted_by = NULL WHERE posted_by = ?').run(userId);
    db.prepare('UPDATE results SET entered_by = NULL WHERE entered_by = ?').run(userId);
    db.prepare('UPDATE homework SET teacher_id = NULL WHERE teacher_id = ?').run(userId);
    db.prepare('DELETE FROM notifications WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM timetable WHERE teacher_id = ?').run(userId);
    db.prepare('DELETE FROM teacher_subject_assignments WHERE teacher_id = ?').run(userId);
    db.prepare('DELETE FROM password_reset_codes WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  };
  try {
    runTransaction(deleteUser);
    res.json({ success: true, message: 'User account deleted.' });
  } catch (err) {
    console.error('Could not delete school user:', err);
    res.status(500).json({ success: false, message: 'Could not delete the user account and preserve related records.' });
  }
});

router.get('/api/platform/payments', requirePlatformAdmin, (req, res) => {
  const status = ['pending', 'approved', 'rejected'].includes(req.query.status)
    ? req.query.status
    : 'pending';

  const payments = db.prepare(`
    SELECT p.*, s.name AS school_name, s.email AS school_email,
           u.full_name AS submitted_by_name, u.email AS submitted_by_email
    FROM subscription_payments p
    JOIN schools s ON s.id = p.school_id
    LEFT JOIN users u ON u.id = p.submitted_by
    WHERE p.status = ?
    ORDER BY p.created_at DESC
  `).all(status);

  res.json({ success: true, payments });
});

router.post('/api/platform/payments/record', requirePlatformAdmin, (req, res) => {
  const schoolId = Number(req.body.school_id);
  const amount = Number(req.body.amount);
  const paymentType = req.body.payment_type === 'advance' ? 'advance' : 'monthly';
  const reference = String(req.body.payment_reference || '').trim();
  const paymentDate = String(req.body.payment_date || '').trim();

  if (!Number.isInteger(schoolId) || !db.prepare('SELECT id FROM schools WHERE id = ?').get(schoolId)) {
    return res.status(400).json({ success: false, message: 'Select a valid school.' });
  }
  if (!Number.isInteger(amount) || amount <= 0 || !reference || !paymentDate) {
    return res.status(400).json({ success: false, message: 'Enter a valid amount, reference and payment date.' });
  }

  db.prepare(`
    INSERT INTO subscription_payments
      (school_id, payment_type, amount, payment_method, payment_reference, payment_date,
       note, status, period_month, reviewed_by, reviewed_at)
    VALUES (?, ?, ?, 'Cash', ?, ?, 'Recorded directly by the platform administrator',
            'approved', ?, ?, CURRENT_TIMESTAMP)
  `).run(
    schoolId,
    paymentType,
    amount,
    reference,
    paymentDate,
    paymentType === 'monthly' ? paymentDate.slice(0, 7) : null,
    req.session.platform_owner.email
  );

  const school = db.prepare('SELECT paid_until FROM schools WHERE id = ?').get(schoolId);
  const today = new Date().toISOString().slice(0, 10);
  const baseDate = paymentType === 'advance'
    ? today
    : ((school && school.paid_until && school.paid_until >= today) ? school.paid_until : today);
  const paidUntil = addCalendarMonth(baseDate);

  db.prepare(`
    UPDATE schools
    SET subscription_status = 'active', paid_until = ?, next_due_date = ?
    WHERE id = ?
  `).run(paidUntil, paidUntil, schoolId);

  res.json({ success: true, message: 'Payment recorded and school subscription extended.' });
});

router.post('/api/platform/payments/:id/approve', requirePlatformAdmin, (req, res) => {
  const payment = db.prepare(`
    SELECT * FROM subscription_payments WHERE id = ?
  `).get(req.params.id);
  if (!payment) return res.status(404).json({ success: false, message: 'Payment request not found.' });
  if (payment.status !== 'pending') {
    return res.status(400).json({ success: false, message: 'This payment has already been reviewed.' });
  }

  const today = new Date().toISOString().slice(0, 10);
  const school = db.prepare('SELECT paid_until FROM schools WHERE id = ?').get(payment.school_id);
  const baseDate = payment.payment_type === 'advance'
    ? today
    : ((school && school.paid_until && school.paid_until >= today) ? school.paid_until : today);
  const paidUntil = addCalendarMonth(baseDate);

  const approve = () => {
    db.prepare(`
      UPDATE subscription_payments
      SET status = 'approved', reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(req.session.platform_owner.email, payment.id);

    db.prepare(`
      UPDATE schools
      SET subscription_status = 'active',
          paid_until = ?,
          next_due_date = ?
      WHERE id = ?
    `).run(paidUntil, paidUntil, payment.school_id);
  };

  runTransaction(approve);
  res.json({ success: true, message: 'Payment approved and the school subscription is active.' });
});

router.post('/api/platform/payments/:id/reject', requirePlatformAdmin, (req, res) => {
  const payment = db.prepare('SELECT * FROM subscription_payments WHERE id = ?').get(req.params.id);
  if (!payment) return res.status(404).json({ success: false, message: 'Payment request not found.' });
  if (payment.status !== 'pending') {
    return res.status(400).json({ success: false, message: 'This payment has already been reviewed.' });
  }

  const note = String(req.body.note || '').trim();
  db.prepare(`
    UPDATE subscription_payments
    SET status = 'rejected', note = CASE WHEN ? = '' THEN note ELSE ? END,
        reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(note, note, req.session.platform_owner.email, payment.id);

  if (payment.payment_type === 'advance') {
    db.prepare("UPDATE schools SET subscription_status = 'suspended' WHERE id = ?").run(payment.school_id);
  }

  res.json({ success: true, message: 'Payment request rejected.' });
});

module.exports = router;
