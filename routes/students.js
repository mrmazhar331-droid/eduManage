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

function findClass(schoolId, classId) {
  return db.prepare('SELECT id FROM classes WHERE id = ? AND school_id = ?').get(classId, schoolId);
}

function findParent(schoolId, parentId) {
  return db.prepare("SELECT id FROM users WHERE id = ? AND school_id = ? AND role = 'parent'").get(parentId, schoolId);
}

function nextRoll(classId) {
  const row = db.prepare('SELECT MAX(CAST(roll_no AS INTEGER)) AS highest FROM students WHERE class_id = ?').get(classId);
  return (Number(row.highest) || 0) + 1;
}

// Classes and parents for the dropdown lists
router.get('/options', (req, res) => {
  const sid = req.session.user.school_id;
  const classes = db.prepare('SELECT id, name, section FROM classes WHERE school_id = ? ORDER BY name, section').all(sid);
  const parents = db.prepare("SELECT id, full_name, email FROM users WHERE school_id = ? AND role = 'parent' ORDER BY full_name").all(sid);
  res.json({ success: true, classes, parents });
});

// List students (optionally of one class)
router.get('/', (req, res) => {
  const sid = req.session.user.school_id;
  const classId = Number(req.query.class_id) || 0;

  let sql = `
    SELECT st.id, st.full_name, st.roll_no, st.parent_id,
           c.name AS class_name, c.section
    FROM students st
    JOIN classes c ON c.id = st.class_id
    WHERE st.school_id = ?`;
  const params = [sid];

  if (classId) {
    sql += ' AND st.class_id = ?';
    params.push(classId);
  }
  sql += ' ORDER BY c.name, c.section, CAST(st.roll_no AS INTEGER), st.full_name';

  const students = db.prepare(sql).all(...params);
  res.json({ success: true, students });
});

// Add one student
router.post('/', (req, res) => {
  const sid = req.session.user.school_id;
  const classId = Number(req.body.class_id);
  const parentId = Number(req.body.parent_id) || null;
  const fullName = String(req.body.full_name || '').trim();
  const rollInput = String(req.body.roll_no || '').trim();

  if (!classId || !fullName) {
    return res.status(400).json({ success: false, message: 'Please select a class and enter the student name.' });
  }
  if (!findClass(sid, classId)) {
    return res.status(400).json({ success: false, message: 'Invalid class.' });
  }
  if (parentId && !findParent(sid, parentId)) {
    return res.status(400).json({ success: false, message: 'Invalid parent.' });
  }

  const roll = rollInput || String(nextRoll(classId));
  const duplicate = db.prepare('SELECT id FROM students WHERE class_id = ? AND roll_no = ?').get(classId, roll);
  if (duplicate) {
    return res.status(400).json({ success: false, message: 'Roll number ' + roll + ' is already used in this class.' });
  }

  db.prepare(
    'INSERT INTO students (school_id, class_id, parent_id, full_name, roll_no) VALUES (?, ?, ?, ?, ?)'
  ).run(sid, classId, parentId, fullName, roll);

  res.json({ success: true, message: 'Student added successfully.' });
});

// Add many students at once (one name per line)
router.post('/bulk', (req, res) => {
  const sid = req.session.user.school_id;
  const classId = Number(req.body.class_id);

  const names = String(req.body.names || '')
    .split('\n')
    .map((n) => n.trim())
    .filter(Boolean)
    .slice(0, 100);

  if (!classId || names.length === 0) {
    return res.status(400).json({ success: false, message: 'Please select a class and enter at least one name.' });
  }
  if (!findClass(sid, classId)) {
    return res.status(400).json({ success: false, message: 'Invalid class.' });
  }

  const insert = db.prepare('INSERT INTO students (school_id, class_id, full_name, roll_no) VALUES (?, ?, ?, ?)');
  let roll = nextRoll(classId);

  db.exec('BEGIN');
  try {
    names.forEach((name) => {
      insert.run(sid, classId, name, String(roll));
      roll += 1;
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    console.error(err);
    return res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
  }

  res.json({ success: true, message: names.length + ' students added successfully.' });
});

// Link a student to a parent account
router.put('/:id/parent', (req, res) => {
  const sid = req.session.user.school_id;
  const parentId = Number(req.body.parent_id) || null;

  if (parentId && !findParent(sid, parentId)) {
    return res.status(400).json({ success: false, message: 'Invalid parent.' });
  }

  const result = db.prepare('UPDATE students SET parent_id = ? WHERE id = ? AND school_id = ?')
    .run(parentId, req.params.id, sid);

  if (Number(result.changes) === 0) {
    return res.status(404).json({ success: false, message: 'Student not found.' });
  }
  res.json({ success: true, message: 'Parent updated.' });
});

// Delete a student (their attendance records are deleted too)
router.delete('/:id', (req, res) => {
  const sid = req.session.user.school_id;
  const result = db.prepare('DELETE FROM students WHERE id = ? AND school_id = ?').run(req.params.id, sid);

  if (Number(result.changes) === 0) {
    return res.status(404).json({ success: false, message: 'Student not found.' });
  }
  res.json({ success: true, message: 'Student deleted.' });
});

module.exports = router;