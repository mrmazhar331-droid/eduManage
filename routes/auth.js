const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const db = require('../database');

const router = express.Router();

const SESSION_COOKIE = 'edumanage.sid';
const MAX_PROFILE_PHOTO_LENGTH = 400000;
const MAX_PROFILE_PHOTO_BYTES = 300000;
const EMPTY_IMAGE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

function parseProfilePhoto(photo) {
  if (typeof photo !== 'string' || photo.length > MAX_PROFILE_PHOTO_LENGTH) return null;

  const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(photo);
  if (!match) return null;

  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length > MAX_PROFILE_PHOTO_BYTES || bytes.toString('base64') !== match[2]) return null;

  const isPng = match[1] === 'png' &&
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const isJpeg = match[1] === 'jpeg' &&
    bytes.length >= 3 &&
    bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (!isPng && !isJpeg) return null;

  return {
    contentType: 'image/' + match[1],
    bytes: bytes
  };
}

// ---------- Protection against password guessing ----------
// After 5 wrong passwords the account is locked for 15 minutes
// (per computer and per email). Restarting the server clears the locks.
const MAX_ATTEMPTS = 5;
const LOCK_MINUTES = 15;
const WINDOW_MS = LOCK_MINUTES * 60 * 1000;
const attempts = new Map();
const recoveryRequests = new Map();

const RECOVERY_CODE_TTL_MS = 10 * 60 * 1000;
const RECOVERY_RESEND_DELAY_MS = 60 * 1000;
const RECOVERY_MAX_ATTEMPTS = 5;
const RECOVERY_REQUEST_LIMIT = 5;
const RECOVERY_REQUEST_WINDOW_MS = 15 * 60 * 1000;

function emailTransportConfigured() {
  return Boolean(String(process.env.SMTP_USER || '').trim() && smtpPassword());
}

function smtpPassword() {
  return String(process.env.SMTP_PASS || '').replace(/\s+/g, '');
}

function makeEmailTransport() {
  const port = Number(process.env.SMTP_PORT || 465);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('SMTP_PORT must be a valid TCP port.');
  }

  return nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: port,
    secure: port === 465,
    auth: {
      user: String(process.env.SMTP_USER || '').trim(),
      pass: smtpPassword()
    }
  });
}

function recoveryCodeHash(code) {
  return crypto.createHmac('sha256', smtpPassword()).update(code).digest('hex');
}

function emailConfigurationMessage() {
  return 'Password recovery email is not configured. The administrator must set SMTP_USER and SMTP_PASS in the .env file using a Gmail App Password.';
}

function genericRecoveryResponse(res) {
  return res.json({
    success: true,
    message: 'If an account exists for that email, a verification code has been sent.'
  });
}

function isRecoveryRateLimited(ip) {
  const now = Date.now();
  const current = recoveryRequests.get(ip);
  if (!current || now - current.first >= RECOVERY_REQUEST_WINDOW_MS) {
    recoveryRequests.set(ip, { first: now, count: 1 });
    return false;
  }
  current.count += 1;
  return current.count > RECOVERY_REQUEST_LIMIT;
}

setInterval(function () {
  const now = Date.now();
  recoveryRequests.forEach(function (entry, ip) {
    if (now - entry.first >= RECOVERY_REQUEST_WINDOW_MS) recoveryRequests.delete(ip);
  });
}, 10 * 60 * 1000).unref();

function attemptKey(req, email) {
  return req.ip + '|' + email;
}

function lockedEntry(key) {
  const entry = attempts.get(key);
  return entry && entry.lockedUntil > Date.now() ? entry : null;
}

function lockMessage(entry) {
  const minutes = Math.max(1, Math.ceil((entry.lockedUntil - Date.now()) / 60000));
  return 'Too many failed attempts. Please try again in ' + minutes + (minutes === 1 ? ' minute.' : ' minutes.');
}

function recordFailure(key) {
  const now = Date.now();
  let entry = attempts.get(key);

  if (!entry || now - entry.first > WINDOW_MS) {
    entry = { count: 0, first: now, lockedUntil: 0 };
  }
  entry.count += 1;
  if (entry.count >= MAX_ATTEMPTS) {
    entry.lockedUntil = now + WINDOW_MS;
  }
  attempts.set(key, entry);
}

// Clean old records every 10 minutes
setInterval(function () {
  const now = Date.now();
  attempts.forEach(function (entry, key) {
    if (entry.lockedUntil <= now && now - entry.first > WINDOW_MS) attempts.delete(key);
  });
}, 10 * 60 * 1000).unref();

// ---------- Log in ----------
router.post('/login', (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');

  if (!email || !password) {
    return res.status(400).json({ success: false, message: 'Please enter your email and password.' });
  }

  const key = attemptKey(req, email);
  const locked = lockedEntry(key);
  if (locked) {
    return res.status(429).json({ success: false, message: lockMessage(locked) });
  }

  const user = db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(email);
  if (!user || !bcrypt.compareSync(password, user.password)) {
    recordFailure(key);
    const nowLocked = lockedEntry(key);
    if (nowLocked) {
      return res.status(429).json({ success: false, message: lockMessage(nowLocked) });
    }
    return res.status(401).json({ success: false, message: 'Incorrect email or password.' });
  }

  attempts.delete(key);

  const school = db.prepare(
    'SELECT subscription_status, paid_until FROM schools WHERE id = ?'
  ).get(user.school_id);

  if (!school || school.subscription_status !== 'active') {
    return res.status(403).json({
      success: false,
      message: 'Your school is awaiting advance payment approval. Please wait until EduManage activates the account.'
    });
  }

  if (school.paid_until && school.paid_until < new Date().toISOString().slice(0, 10)) {
    return res.status(403).json({
      success: false,
      message: 'Your monthly subscription has expired. Please make the 2,000 PKR payment and wait for approval.'
    });
  }

  // A fresh session is created at every login
  req.session.regenerate(function (err) {
    if (err) {
      console.error(err);
      return res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
    }

    req.session.user = {
      id: user.id,
      school_id: user.school_id,
      full_name: user.full_name,
      role: user.role
    };

    res.json({ success: true, role: user.role, redirect: '/dashboard.html' });
  });
});

// ---------- Request a password recovery code ----------
router.post('/forgot-password', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ success: false, message: 'Please enter a valid email address.' });
  }
  if (!emailTransportConfigured()) {
    return res.status(503).json({
      success: false,
      message: emailConfigurationMessage()
    });
  }
  if (isRecoveryRateLimited(req.ip)) {
    return res.status(429).json({
      success: false,
      message: 'Too many recovery requests. Please try again later.'
    });
  }

  const user = db.prepare('SELECT id, full_name, email FROM users WHERE lower(email) = ?').get(email);
  if (!user) return genericRecoveryResponse(res);

  const now = Date.now();
  const priorRequest = db.prepare(
    'SELECT requested_at FROM password_reset_codes WHERE user_id = ?'
  ).get(user.id);
  if (priorRequest && now - priorRequest.requested_at < RECOVERY_RESEND_DELAY_MS) {
    return genericRecoveryResponse(res);
  }

  const code = String(crypto.randomInt(100000, 1000000));
  db.prepare(`
    INSERT INTO password_reset_codes (user_id, code_hash, expires_at, attempts, requested_at)
    VALUES (?, ?, ?, 0, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      code_hash = excluded.code_hash,
      expires_at = excluded.expires_at,
      attempts = 0,
      requested_at = excluded.requested_at
  `).run(user.id, recoveryCodeHash(code), now + RECOVERY_CODE_TTL_MS, now);

  try {
    await makeEmailTransport().sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to: user.email,
      subject: 'Your EduManage password reset code',
      text: 'Hello ' + user.full_name + ',\n\nYour password reset code is ' + code +
        '. It expires in 10 minutes. If you did not request this, you can ignore this email.',
      html: '<p>Hello,</p><p>Your EduManage password reset code is:</p><p style="font-size:24px;font-weight:bold;letter-spacing:4px">' +
        code + '</p><p>This code expires in 10 minutes. If you did not request this, you can ignore this email.</p>'
    });
  } catch (err) {
    console.error('Could not send password recovery email:', err);
    db.prepare('DELETE FROM password_reset_codes WHERE user_id = ?').run(user.id);
    return res.status(503).json({
      success: false,
      message: 'The recovery email could not be sent. Please contact the administrator.'
    });
  }

  return genericRecoveryResponse(res);
});

// ---------- Reset a password using its recovery code ----------
router.post('/reset-password', (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const code = String(req.body.code || '').trim();
  const password = String(req.body.new_password || '');

  if (!emailTransportConfigured()) {
    return res.status(503).json({
      success: false,
      message: emailConfigurationMessage()
    });
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ success: false, message: 'Enter the email address and 6-digit code.' });
  }
  if (password.length < 8 || password.length > 100) {
    return res.status(400).json({
      success: false,
      message: 'The new password must be between 8 and 100 characters.'
    });
  }

  const user = db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(email);
  const reset = user && db.prepare(
    'SELECT code_hash, expires_at, attempts FROM password_reset_codes WHERE user_id = ?'
  ).get(user.id);
  if (!reset || reset.expires_at <= Date.now()) {
    if (reset) db.prepare('DELETE FROM password_reset_codes WHERE user_id = ?').run(user.id);
    return res.status(400).json({
      success: false,
      message: 'The code is invalid or expired. Request a new code and try again.'
    });
  }

  const submittedHash = Buffer.from(recoveryCodeHash(code), 'hex');
  const savedHash = Buffer.from(reset.code_hash, 'hex');
  const matches = submittedHash.length === savedHash.length &&
    crypto.timingSafeEqual(submittedHash, savedHash);
  if (!matches) {
    const attemptsUsed = reset.attempts + 1;
    if (attemptsUsed >= RECOVERY_MAX_ATTEMPTS) {
      db.prepare('DELETE FROM password_reset_codes WHERE user_id = ?').run(user.id);
    } else {
      db.prepare('UPDATE password_reset_codes SET attempts = ? WHERE user_id = ?').run(attemptsUsed, user.id);
    }
    return res.status(400).json({
      success: false,
      message: attemptsUsed >= RECOVERY_MAX_ATTEMPTS
        ? 'Too many incorrect codes. Request a new code to continue.'
        : 'The code is incorrect. Please check it and try again.'
    });
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE users SET password = ? WHERE id = ?').run(bcrypt.hashSync(password, 10), user.id);
    db.prepare('DELETE FROM password_reset_codes WHERE user_id = ?').run(user.id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  attempts.delete(attemptKey(req, email));

  return res.json({ success: true, message: 'Your password has been reset. You can now sign in.' });
});

// ---------- Who is logged in right now? ----------
router.get('/me', (req, res) => {
  if (!req.session.user) {
    return res.status(401).json({ success: false, message: 'Not logged in.' });
  }

  const school = db.prepare('SELECT name FROM schools WHERE id = ?').get(req.session.user.school_id);
  res.json({
    success: true,
    user: req.session.user,
    school_name: school ? school.name : ''
  });
});

// ---------- Read or update my profile picture ----------
router.get('/profile-photo', (req, res) => {
  if (!req.session.user) {
    return res.status(401).json({ success: false, message: 'Not logged in.' });
  }

  const row = db.prepare('SELECT profile_photo FROM users WHERE id = ?').get(req.session.user.id);
  const photo = row && parseProfilePhoto(row.profile_photo);
  if (!photo) {
    res.set({
      'Content-Type': 'image/png',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    return res.send(EMPTY_IMAGE);
  }

  res.set({
    'Content-Type': photo.contentType,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.send(photo.bytes);
});

router.put('/profile-photo', (req, res) => {
  if (!req.session.user) {
    return res.status(401).json({ success: false, message: 'Not logged in.' });
  }

  const photoData = req.body && req.body.photo;
  if (typeof photoData === 'string' && photoData.length > MAX_PROFILE_PHOTO_LENGTH) {
    return res.status(400).json({
      success: false,
      message: 'The profile picture is too large. Please choose another image.'
    });
  }

  const photo = parseProfilePhoto(photoData);
  if (!photo) {
    return res.status(400).json({
      success: false,
      message: 'Please upload a valid PNG or JPG image no larger than 300 KB.'
    });
  }

  db.prepare('UPDATE users SET profile_photo = ? WHERE id = ?').run(photoData, req.session.user.id);
  res.json({ success: true, message: 'Profile picture saved.' });
});

router.delete('/profile-photo', (req, res) => {
  if (!req.session.user) {
    return res.status(401).json({ success: false, message: 'Not logged in.' });
  }

  db.prepare('UPDATE users SET profile_photo = NULL WHERE id = ?').run(req.session.user.id);
  res.json({ success: true, message: 'Profile picture removed.' });
});

// ---------- Change my own password ----------
router.post('/change-password', (req, res) => {
  if (!req.session.user) {
    return res.status(401).json({ success: false, message: 'Not logged in.' });
  }

  const current = String(req.body.current_password || '');
  const next = String(req.body.new_password || '');

  if (!current || !next) {
    return res.status(400).json({ success: false, message: 'Please fill in both password fields.' });
  }
  if (next.length < 8) {
    return res.status(400).json({ success: false, message: 'The new password must be at least 8 characters.' });
  }
  if (next.length > 100) {
    return res.status(400).json({ success: false, message: 'The new password is too long.' });
  }

  const user = db.prepare('SELECT id, password FROM users WHERE id = ?').get(req.session.user.id);
  if (!user || !bcrypt.compareSync(current, user.password)) {
    return res.status(400).json({ success: false, message: 'Your current password is incorrect.' });
  }
  if (current === next) {
    return res.status(400).json({ success: false, message: 'The new password must be different from the current one.' });
  }

  db.prepare('UPDATE users SET password = ? WHERE id = ?').run(bcrypt.hashSync(next, 10), user.id);
  res.json({ success: true, message: 'Your password has been changed.' });
});

// ---------- Log out ----------
router.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie(SESSION_COOKIE);
    res.json({ success: true });
  });
});

module.exports = router;