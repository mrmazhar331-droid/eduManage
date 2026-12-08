const express = require('express');
const db = require('../database');

const router = express.Router();

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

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

// Classes, subjects and teachers for the dropdown lists
router.get('/options', (req, res) => {
  const sid = req.session.user.school_id;

  const classes = db.prepare('SELECT id, name, section FROM classes WHERE school_id = ? ORDER BY name, section').all(sid);
  const subjects = db.prepare('SELECT id, name FROM subjects WHERE school_id = ? ORDER BY name').all(sid);
  const teachers = db.prepare("SELECT id, full_name FROM users WHERE school_id = ? AND role = 'teacher' ORDER BY full_name").all(sid);

  const assignments = db.prepare(`
    SELECT a.id, a.teacher_id, a.class_id, a.subject_id,
           u.full_name AS teacher_name, c.name AS class_name, c.section,
           s.name AS subject_name
    FROM teacher_subject_assignments a
    JOIN users u ON u.id = a.teacher_id
    JOIN classes c ON c.id = a.class_id
    JOIN subjects s ON s.id = a.subject_id
    WHERE a.school_id = ?
    ORDER BY u.full_name, c.name, c.section, s.name
  `).all(sid);

  res.json({ success: true, classes, subjects, teachers, assignments });
});

// Assign a subject for a teacher in a specific class
router.post('/assignments', (req, res) => {
  const sid = req.session.user.school_id;
  const teacherId = Number(req.body.teacher_id);
  const classId = Number(req.body.class_id);
  const subjectId = Number(req.body.subject_id);

  if (!teacherId || !classId || !subjectId) {
    return res.status(400).json({ success: false, message: 'Please select a teacher, class, and subject.' });
  }

  const teacher = db.prepare("SELECT id FROM users WHERE id = ? AND school_id = ? AND role = 'teacher'")
    .get(teacherId, sid);
  const cls = db.prepare('SELECT id FROM classes WHERE id = ? AND school_id = ?').get(classId, sid);
  const subject = db.prepare('SELECT id FROM subjects WHERE id = ? AND school_id = ?').get(subjectId, sid);
  if (!teacher || !cls || !subject) {
    return res.status(400).json({ success: false, message: 'Invalid teacher, class, or subject.' });
  }

  try {
    db.prepare(`
      INSERT INTO teacher_subject_assignments (school_id, teacher_id, class_id, subject_id)
      VALUES (?, ?, ?, ?)
    `).run(sid, teacherId, classId, subjectId);
  } catch (err) {
    return res.status(400).json({ success: false, message: 'This teacher is already assigned to that subject and class.' });
  }

  res.json({ success: true, message: 'Subject assignment added.' });
});

// Remove an explicit teacher/class/subject assignment
router.delete('/assignments/:id', (req, res) => {
  const sid = req.session.user.school_id;
  const assignment = db.prepare(`
    SELECT teacher_id, class_id, subject_id
    FROM teacher_subject_assignments
    WHERE id = ? AND school_id = ?
  `).get(req.params.id, sid);
  if (!assignment) {
    return res.status(404).json({ success: false, message: 'Assignment not found.' });
  }
  db.exec('BEGIN');
  try {
    db.prepare(`
      DELETE FROM timetable
      WHERE school_id = ? AND teacher_id = ? AND class_id = ? AND subject_id = ?
    `).run(sid, assignment.teacher_id, assignment.class_id, assignment.subject_id);
    db.prepare('DELETE FROM teacher_subject_assignments WHERE id = ? AND school_id = ?')
      .run(req.params.id, sid);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    console.error(err);
    return res.status(500).json({ success: false, message: 'Could not remove the assignment.' });
  }
  res.json({ success: true, message: 'Subject assignment removed.' });
});

// Timetable of one class
router.get('/', (req, res) => {
  const sid = req.session.user.school_id;
  const classId = Number(req.query.class_id);

  const entries = db.prepare(`
    SELECT t.id, t.day, t.start_time, t.end_time,
           s.name AS subject_name, u.full_name AS teacher_name
    FROM timetable t
    JOIN subjects s ON s.id = t.subject_id
    JOIN users u ON u.id = t.teacher_id
    WHERE t.school_id = ? AND t.class_id = ?
    ORDER BY
      CASE t.day
        WHEN 'Monday' THEN 1 WHEN 'Tuesday' THEN 2 WHEN 'Wednesday' THEN 3
        WHEN 'Thursday' THEN 4 WHEN 'Friday' THEN 5 WHEN 'Saturday' THEN 6
      END,
      t.start_time
  `).all(sid, classId);

  res.json({ success: true, entries });
});

// Add a period (with clash checks)
router.post('/', (req, res) => {
  const sid = req.session.user.school_id;
  const classId = Number(req.body.class_id);
  const subjectId = Number(req.body.subject_id);
  const teacherId = Number(req.body.teacher_id);
  const { day, start_time, end_time } = req.body;

  if (!classId || !subjectId || !teacherId || !day || !start_time || !end_time) {
    return res.status(400).json({ success: false, message: 'Please fill in all fields.' });
  }
  if (!DAYS.includes(day)) {
    return res.status(400).json({ success: false, message: 'Invalid day selected.' });
  }
  if (start_time >= end_time) {
    return res.status(400).json({ success: false, message: 'End time must be after start time.' });
  }

  // Make sure everything belongs to this school
  const cls = db.prepare('SELECT id FROM classes WHERE id = ? AND school_id = ?').get(classId, sid);
  const subject = db.prepare('SELECT id FROM subjects WHERE id = ? AND school_id = ?').get(subjectId, sid);
  const teacher = db.prepare("SELECT id FROM users WHERE id = ? AND school_id = ? AND role = 'teacher'").get(teacherId, sid);
  if (!cls || !subject || !teacher) {
    return res.status(400).json({ success: false, message: 'Invalid class, subject or teacher.' });
  }
  const assigned = db.prepare(`
    SELECT 1 AS ok
    FROM teacher_subject_assignments
    WHERE school_id = ? AND teacher_id = ? AND class_id = ? AND subject_id = ?
    LIMIT 1
  `).get(sid, teacherId, classId, subjectId);
  if (!assigned) {
    return res.status(400).json({
      success: false,
      message: 'Assign this subject to the teacher for this class before adding a period.'
    });
  }

  // Clash 1: the teacher is already busy at this time
  const teacherClash = db.prepare(`
    SELECT t.start_time, t.end_time, c.name, c.section
    FROM timetable t
    JOIN classes c ON c.id = t.class_id
    WHERE t.school_id = ? AND t.teacher_id = ? AND t.day = ?
      AND t.start_time < ? AND t.end_time > ?
  `).get(sid, teacherId, day, end_time, start_time);

  if (teacherClash) {
    const where = teacherClash.name + (teacherClash.section ? ' ' + teacherClash.section : '');
    return res.status(400).json({
      success: false,
      message: 'Teacher clash: this teacher already teaches ' + where + ' from ' +
        teacherClash.start_time + ' to ' + teacherClash.end_time + ' on ' + day + '.'
    });
  }

  // Clash 2: the class already has a period at this time
  const classClash = db.prepare(`
    SELECT t.start_time, t.end_time, s.name AS subject_name
    FROM timetable t
    JOIN subjects s ON s.id = t.subject_id
    WHERE t.school_id = ? AND t.class_id = ? AND t.day = ?
      AND t.start_time < ? AND t.end_time > ?
  `).get(sid, classId, day, end_time, start_time);

  if (classClash) {
    return res.status(400).json({
      success: false,
      message: 'Class clash: this class already has ' + classClash.subject_name + ' from ' +
        classClash.start_time + ' to ' + classClash.end_time + ' on ' + day + '.'
    });
  }

  db.prepare(
    'INSERT INTO timetable (school_id, class_id, subject_id, teacher_id, day, start_time, end_time) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(sid, classId, subjectId, teacherId, day, start_time, end_time);

  res.json({ success: true, message: 'Period added to the timetable.' });
});

// Delete a period
router.delete('/:id', (req, res) => {
  const sid = req.session.user.school_id;
  const result = db.prepare('DELETE FROM timetable WHERE id = ? AND school_id = ?').run(req.params.id, sid);

  if (Number(result.changes) === 0) {
    return res.status(404).json({ success: false, message: 'Period not found.' });
  }
  res.json({ success: true, message: 'Period deleted.' });
});

module.exports = router;