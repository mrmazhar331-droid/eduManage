const express = require('express');
const db = require('../database');

const router = express.Router();
const RECIPIENT_ROLES = ['admin', 'principal', 'teacher', 'accountant'];

router.use((req, res, next) => {
  if (!req.session.user) {
    return res.status(401).json({ success: false, message: 'Not logged in.' });
  }
  next();
});

function requireParent(req, res, next) {
  if (req.session.user.role !== 'parent') {
    return res.status(403).json({ success: false, message: 'Parent access only.' });
  }
  next();
}

function requireRecipient(req, res, next) {
  if (!RECIPIENT_ROLES.includes(req.session.user.role)) {
    return res.status(403).json({ success: false, message: 'Complaint inbox access only.' });
  }
  next();
}

router.get('/options', requireParent, (req, res) => {
  const user = req.session.user;
  const recipients = db.prepare(`
    SELECT id, full_name, role
    FROM users
    WHERE school_id = ? AND role IN ('admin','principal','teacher','accountant')
    ORDER BY CASE role
      WHEN 'admin' THEN 1 WHEN 'principal' THEN 2
      WHEN 'teacher' THEN 3 WHEN 'accountant' THEN 4
    END, full_name
  `).all(user.school_id);
  const children = db.prepare(`
    SELECT id, full_name
    FROM students
    WHERE school_id = ? AND parent_id = ?
    ORDER BY full_name
  `).all(user.school_id, user.id);

  res.json({ success: true, recipients, children });
});

router.get('/mine', requireParent, (req, res) => {
  const user = req.session.user;
  const complaints = db.prepare(`
    SELECT c.id, c.recipient_role, c.title, c.message, c.status, c.created_at,
           u.full_name AS recipient_name, st.full_name AS student_name
    FROM complaints c
    LEFT JOIN users u ON u.id = c.recipient_id
    LEFT JOIN students st ON st.id = c.student_id
    WHERE c.school_id = ? AND c.parent_id = ?
    ORDER BY c.id DESC
    LIMIT 100
  `).all(user.school_id, user.id);

  res.json({ success: true, complaints });
});

router.post('/', requireParent, (req, res) => {
  const user = req.session.user;
  const recipientId = Number(req.body.recipient_id);
  const studentId = Number(req.body.student_id) || null;
  const title = String(req.body.title || '').trim();
  const message = String(req.body.message || '').trim();

  if (!recipientId || !title || !message) {
    return res.status(400).json({ success: false, message: 'Choose a role and recipient, then enter a subject and complaint.' });
  }
  if (title.length > 120 || message.length > 3000) {
    return res.status(400).json({ success: false, message: 'The subject must be at most 120 characters and the complaint at most 3000 characters.' });
  }

  const recipient = db.prepare(`
    SELECT id, role FROM users
    WHERE id = ? AND school_id = ? AND role IN ('admin','principal','teacher','accountant')
  `).get(recipientId, user.school_id);
  if (!recipient) {
    return res.status(400).json({ success: false, message: 'Select a recipient from your school.' });
  }

  if (studentId) {
    const child = db.prepare(`
      SELECT id FROM students
      WHERE id = ? AND school_id = ? AND parent_id = ?
    `).get(studentId, user.school_id, user.id);
    if (!child) {
      return res.status(400).json({ success: false, message: 'Select a child linked to your account.' });
    }
  }

  db.prepare(`
    INSERT INTO complaints
      (school_id, parent_id, recipient_id, recipient_role, student_id, title, message)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(user.school_id, user.id, recipient.id, recipient.role, studentId, title, message);

  res.json({ success: true, message: 'Your complaint was sent successfully.' });
});

router.get('/inbox', requireRecipient, (req, res) => {
  const user = req.session.user;
  const complaints = db.prepare(`
    SELECT c.id, c.title, c.message, c.status, c.created_at,
           p.full_name AS parent_name, st.full_name AS student_name
    FROM complaints c
    LEFT JOIN users p ON p.id = c.parent_id
    LEFT JOIN students st ON st.id = c.student_id
    WHERE c.school_id = ? AND c.recipient_id = ?
    ORDER BY CASE c.status WHEN 'open' THEN 0 ELSE 1 END, c.id DESC
    LIMIT 200
  `).all(user.school_id, user.id);

  res.json({ success: true, complaints });
});

router.post('/:id/resolve', requireRecipient, (req, res) => {
  const result = db.prepare(`
    UPDATE complaints
    SET status = 'resolved'
    WHERE id = ? AND school_id = ? AND recipient_id = ? AND status = 'open'
  `).run(req.params.id, req.session.user.school_id, req.session.user.id);

  if (Number(result.changes) === 0) {
    return res.status(404).json({ success: false, message: 'Open complaint not found.' });
  }
  res.json({ success: true, message: 'Complaint marked as resolved.' });
});

module.exports = router;
