const express = require('express');
const db = require('../database');

const router = express.Router();

const AUDIENCES = ['all', 'teachers', 'parents', 'class'];

// Any logged-in user can read notices
router.use((req, res, next) => {
  if (!req.session.user) {
    return res.status(401).json({ success: false, message: 'Not logged in.' });
  }
  next();
});

// Only the principal and the administrator can post or delete notices
function canPost(user) {
  return user.role === 'admin' || user.role === 'principal';
}

function requirePoster(req, res, next) {
  if (!canPost(req.session.user)) {
    return res.status(403).json({ success: false, message: 'Only the principal or administrator can do this.' });
  }
  next();
}

// ---------- Notices visible to the logged-in user ----------
router.get('/', (req, res) => {
  const user = req.session.user;
  const params = [user.school_id];

  let sql = `
    SELECT n.id, n.title, n.message, n.audience, n.class_id, n.created_at,
           c.name AS class_name, c.section, u.full_name AS posted_by_name
    FROM notices n
    LEFT JOIN classes c ON c.id = n.class_id
    LEFT JOIN users u ON u.id = n.posted_by
    WHERE n.school_id = ?`;

  if (user.role === 'teacher') {
    // Everyone, teachers, and the classes this teacher teaches
    sql += ` AND (n.audience IN ('all', 'teachers')
                  OR (n.audience = 'class' AND n.class_id IN
                      (SELECT class_id FROM teacher_subject_assignments WHERE school_id = ? AND teacher_id = ?)))`;
    params.push(user.school_id, user.id);
  } else if (user.role === 'parent') {
    // Everyone, parents, and the classes of this parent's children
    sql += ` AND (n.audience IN ('all', 'parents')
                  OR (n.audience = 'class' AND n.class_id IN
                      (SELECT class_id FROM students WHERE school_id = ? AND parent_id = ?)))`;
    params.push(user.school_id, user.id);
  } else if (user.role === 'accountant') {
    sql += " AND n.audience = 'all'";
  }
  // Admin and principal see every notice of their school

  sql += ' ORDER BY n.id DESC LIMIT 100';

  const notices = db.prepare(sql).all(...params);
  res.json({ success: true, can_post: canPost(user), role: user.role, notices });
});

// ---------- Classes for the "specific class" option ----------
router.get('/options', requirePoster, (req, res) => {
  const classes = db.prepare(
    'SELECT id, name, section FROM classes WHERE school_id = ? ORDER BY name, section'
  ).all(req.session.user.school_id);

  res.json({ success: true, classes });
});

// ---------- Post a notice ----------
router.post('/', requirePoster, (req, res) => {
  const user = req.session.user;
  const title = String(req.body.title || '').trim();
  const message = String(req.body.message || '').trim();
  const audience = String(req.body.audience || '');
  const classId = Number(req.body.class_id) || null;

  if (!title || !message) {
    return res.status(400).json({ success: false, message: 'Please enter a title and a message.' });
  }
  if (title.length > 120) {
    return res.status(400).json({ success: false, message: 'The title is too long (maximum 120 characters).' });
  }
  if (message.length > 2000) {
    return res.status(400).json({ success: false, message: 'The message is too long (maximum 2000 characters).' });
  }
  if (!AUDIENCES.includes(audience)) {
    return res.status(400).json({ success: false, message: 'Please choose who should see this notice.' });
  }

  let targetClass = null;
  if (audience === 'class') {
    const cls = classId
      ? db.prepare('SELECT id FROM classes WHERE id = ? AND school_id = ?').get(classId, user.school_id)
      : null;
    if (!cls) {
      return res.status(400).json({ success: false, message: 'Please choose a class.' });
    }
    targetClass = classId;
  }

  db.prepare(
    'INSERT INTO notices (school_id, title, message, audience, class_id, posted_by) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(user.school_id, title, message, audience, targetClass, user.id);

  res.json({ success: true, message: 'Notice posted successfully.' });
});

// ---------- Delete a notice ----------
router.delete('/:id', requirePoster, (req, res) => {
  const result = db.prepare('DELETE FROM notices WHERE id = ? AND school_id = ?')
    .run(req.params.id, req.session.user.school_id);

  if (Number(result.changes) === 0) {
    return res.status(404).json({ success: false, message: 'Notice not found.' });
  }
  res.json({ success: true, message: 'Notice deleted.' });
});

module.exports = router;