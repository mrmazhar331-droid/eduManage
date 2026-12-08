const express = require('express');
const db = require('../database');

const router = express.Router();

// Only a logged-in administrator can use these routes
router.use((req, res, next) => {
  if (!req.session.user) {
    return res.status(401).json({ success: false, message: 'Not logged in.' });
  }
  if (req.session.user.role !== 'admin') {
    return res.status(403).json({ success: false, message: 'Administrator access only.' });
  }
  next();
});

// Classes for the dropdown list
router.get('/options', (req, res) => {
  const classes = db.prepare(
    'SELECT id, name, section FROM classes WHERE school_id = ? ORDER BY name, section'
  ).all(req.session.user.school_id);
  res.json({ success: true, classes });
});

// All exams
router.get('/', (req, res) => {
  const exams = db.prepare(`
    SELECT e.id, e.name, e.total_marks, c.name AS class_name, c.section,
           (SELECT COUNT(*) FROM results r WHERE r.exam_id = e.id) AS entries
    FROM exams e
    JOIN classes c ON c.id = e.class_id
    WHERE e.school_id = ?
    ORDER BY e.id DESC
  `).all(req.session.user.school_id);

  res.json({
    success: true,
    exams: exams.map(function (e) {
      return {
        id: e.id,
        name: e.name,
        total_marks: Number(e.total_marks),
        class_name: e.class_name,
        section: e.section,
        entries: Number(e.entries)
      };
    })
  });
});

// Create an exam for one class, or for every class at once
router.post('/', (req, res) => {
  const sid = req.session.user.school_id;
  const name = String(req.body.name || '').trim();
  const classId = Number(req.body.class_id) || 0;
  const total = Number(req.body.total_marks);

  if (!name) {
    return res.status(400).json({ success: false, message: 'Please enter the exam name.' });
  }
  if (name.length > 80) {
    return res.status(400).json({ success: false, message: 'The exam name is too long.' });
  }
  if (!Number.isInteger(total) || total <= 0 || total > 1000) {
    return res.status(400).json({ success: false, message: 'Total marks must be a whole number between 1 and 1000.' });
  }

  let classes;
  if (classId) {
    const cls = db.prepare('SELECT id FROM classes WHERE id = ? AND school_id = ?').get(classId, sid);
    if (!cls) {
      return res.status(404).json({ success: false, message: 'Class not found.' });
    }
    classes = [cls];
  } else {
    classes = db.prepare('SELECT id FROM classes WHERE school_id = ?').all(sid);
    if (classes.length === 0) {
      return res.status(400).json({ success: false, message: 'Please add classes first.' });
    }
  }

  const insert = db.prepare(
    'INSERT OR IGNORE INTO exams (school_id, class_id, name, total_marks) VALUES (?, ?, ?, ?)'
  );

  let created = 0;
  db.exec('BEGIN');
  try {
    classes.forEach(function (c) {
      const result = insert.run(sid, c.id, name, total);
      if (Number(result.changes) > 0) created += 1;
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    console.error(err);
    return res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
  }

  if (created === 0) {
    return res.status(400).json({ success: false, message: 'This exam already exists for the selected class.' });
  }

  const existing = classes.length - created;
  let message = created + (created === 1 ? ' exam created.' : ' exams created.');
  if (existing) message += ' ' + existing + ' already existed.';
  res.json({ success: true, message: message });
});

// Delete an exam (all its marks are deleted too)
router.delete('/:id', (req, res) => {
  const result = db.prepare('DELETE FROM exams WHERE id = ? AND school_id = ?')
    .run(req.params.id, req.session.user.school_id);

  if (Number(result.changes) === 0) {
    return res.status(404).json({ success: false, message: 'Exam not found.' });
  }
  res.json({ success: true, message: 'Exam deleted.' });
});

module.exports = router;