const express = require('express');
const bcrypt = require('bcryptjs');
const ExcelJS = require('exceljs');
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

const USER_ROLES = ['principal', 'teacher', 'accountant', 'parent'];

function ownerManagedUsersOnly(req, res) {
  res.status(403).json({
    success: false,
    message: 'Only the EduManage Owner can create, edit, delete, or reset user accounts.'
  });
}

router.post('/users', ownerManagedUsersOnly);
router.put('/users/:id', ownerManagedUsersOnly);
router.delete('/users/:id', ownerManagedUsersOnly);
router.put('/users/:id/password', ownerManagedUsersOnly);

// ---------- Overview ----------
router.get('/stats', (req, res) => {
  const sid = req.session.user.school_id;
  const count = (sql) => Number(db.prepare(sql).get(sid).total);

  res.json({
    success: true,
    teachers: count("SELECT COUNT(*) AS total FROM users WHERE school_id = ? AND role = 'teacher'"),
    parents: count("SELECT COUNT(*) AS total FROM users WHERE school_id = ? AND role = 'parent'"),
    classes: count('SELECT COUNT(*) AS total FROM classes WHERE school_id = ?'),
    subjects: count('SELECT COUNT(*) AS total FROM subjects WHERE school_id = ?')
  });
});

// ---------- Export teachers, students, and parents ----------
router.get('/export/people.xlsx', async (req, res) => {
  const schoolId = req.session.user.school_id;

  try {
    const teachers = db.prepare(`
      SELECT u.id, u.full_name, u.email, u.phone, u.created_at,
             COALESCE((
               SELECT group_concat(DISTINCT
                 c.name ||
                 CASE WHEN c.section IS NULL OR c.section = '' THEN '' ELSE ' ' || c.section END ||
                   ' - ' || s.name)
                 FROM teacher_subject_assignments a
                 JOIN classes c ON c.id = a.class_id AND c.school_id = a.school_id
                 JOIN subjects s ON s.id = a.subject_id AND s.school_id = a.school_id
                 WHERE a.school_id = u.school_id AND a.teacher_id = u.id
             ), '') AS teaching_assignments
      FROM users u
      WHERE u.school_id = ? AND u.role = 'teacher'
      ORDER BY u.full_name
    `).all(schoolId);

    const students = db.prepare(`
      SELECT st.id, st.full_name, st.roll_no, c.name AS class_name, c.section,
             p.full_name AS parent_name, p.email AS parent_email, p.phone AS parent_phone,
             st.created_at
      FROM students st
      JOIN classes c ON c.id = st.class_id AND c.school_id = st.school_id
      LEFT JOIN users p ON p.id = st.parent_id AND p.school_id = st.school_id AND p.role = 'parent'
      WHERE st.school_id = ?
      ORDER BY c.name, c.section, CAST(st.roll_no AS INTEGER), st.full_name
    `).all(schoolId);

    const parents = db.prepare(`
      SELECT u.id, u.full_name, u.email, u.phone, u.created_at,
             (SELECT COUNT(*) FROM students st
              WHERE st.school_id = u.school_id AND st.parent_id = u.id) AS child_count,
             COALESCE((
               SELECT group_concat(
                 st.full_name || ' (' || c.name ||
                 CASE WHEN c.section IS NULL OR c.section = '' THEN '' ELSE ' ' || c.section END ||
                 ', Roll ' || COALESCE(NULLIF(st.roll_no, ''), 'N/A') || ')',
                 '; ')
               FROM students st
               JOIN classes c ON c.id = st.class_id AND c.school_id = st.school_id
               WHERE st.school_id = u.school_id AND st.parent_id = u.id
             ), '') AS children
      FROM users u
      WHERE u.school_id = ? AND u.role = 'parent'
      ORDER BY u.full_name
    `).all(schoolId);

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'EduManage';
    workbook.created = new Date();

    function addSheet(name, columns, rows) {
      const sheet = workbook.addWorksheet(name, {
        views: [{ state: 'frozen', ySplit: 1 }],
        properties: { tabColor: { argb: 'FF3D6F9F' } }
      });
      sheet.columns = columns;
      sheet.addRows(rows);
      sheet.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: 1, column: columns.length }
      };

      const header = sheet.getRow(1);
      header.height = 26;
      header.eachCell(function (cell) {
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1B365D' } };
        cell.alignment = { vertical: 'middle' };
      });

      sheet.eachRow(function (row, rowNumber) {
        if (rowNumber === 1) return;
        row.height = 21;
        row.eachCell({ includeEmpty: true }, function (cell) {
          cell.alignment = { vertical: 'middle' };
          if (rowNumber % 2 === 0) {
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F6F9' } };
          }
        });
      });
      return sheet;
    }

    addSheet('Teachers', [
      { header: 'User ID', key: 'id', width: 12 },
      { header: 'Full Name', key: 'full_name', width: 28 },
      { header: 'Email', key: 'email', width: 34 },
      { header: 'Phone', key: 'phone', width: 20 },
      { header: 'Teaching Assignments / Schedule', key: 'teaching_assignments', width: 64 },
      { header: 'Account Created', key: 'created_at', width: 22 }
    ], teachers);

    addSheet('Students', [
      { header: 'Student ID', key: 'id', width: 12 },
      { header: 'Full Name', key: 'full_name', width: 28 },
      { header: 'Roll Number', key: 'roll_no', width: 16 },
      { header: 'Class', key: 'class_name', width: 20 },
      { header: 'Section', key: 'section', width: 14 },
      { header: 'Parent Name', key: 'parent_name', width: 28 },
      { header: 'Parent Email', key: 'parent_email', width: 34 },
      { header: 'Parent Phone', key: 'parent_phone', width: 20 },
      { header: 'Enrolled At', key: 'created_at', width: 22 }
    ], students);

    addSheet('Parents', [
      { header: 'User ID', key: 'id', width: 12 },
      { header: 'Full Name', key: 'full_name', width: 28 },
      { header: 'Email', key: 'email', width: 34 },
      { header: 'Phone', key: 'phone', width: 20 },
      { header: 'Children', key: 'children', width: 52 },
      { header: 'Child Count', key: 'child_count', width: 14 },
      { header: 'Account Created', key: 'created_at', width: 22 }
    ], parents);

    const file = await workbook.xlsx.writeBuffer();
    const date = new Date().toISOString().slice(0, 10);
    res.set({
      'Cache-Control': 'no-store',
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': 'attachment; filename="EduManage_People_' + date + '.xlsx"'
    });
    res.send(Buffer.from(file));
  } catch (err) {
    console.error('Could not export school people data:', err);
    res.status(500).json({ success: false, message: 'Could not create the Excel export. Please try again.' });
  }
});

// ---------- Users ----------
router.get('/users', (req, res) => {
  const sid = req.session.user.school_id;
  const role = req.query.role;

  let users;
  if (role && USER_ROLES.includes(role)) {
    users = db.prepare(
      'SELECT id, full_name, email, role, phone FROM users WHERE school_id = ? AND role = ? ORDER BY full_name'
    ).all(sid, role);
  } else {
    users = db.prepare(
      "SELECT id, full_name, email, role, phone FROM users WHERE school_id = ? AND role != 'admin' ORDER BY role, full_name"
    ).all(sid);
  }
  res.json({ success: true, users });
});

router.post('/users', (req, res) => {
  const sid = req.session.user.school_id;
  const { full_name, email, role, phone } = req.body;
  const password = String(req.body.password || '');
  const confirmPassword = String(req.body.confirm_password || '');
  const assignments = role === 'teacher' && Array.isArray(req.body.assignments)
    ? req.body.assignments
    : [];

  if (!full_name || !email || !password || !confirmPassword || !role) {
    return res.status(400).json({ success: false, message: 'Please fill in all required fields.' });
  }
  if (!USER_ROLES.includes(role)) {
    return res.status(400).json({ success: false, message: 'Invalid role selected.' });
  }
  if (role === 'teacher' &&
      Object.prototype.hasOwnProperty.call(req.body, 'assignments') &&
      !Array.isArray(req.body.assignments)) {
    return res.status(400).json({ success: false, message: 'Teacher assignments must be sent as a list.' });
  }
  if (password !== confirmPassword) {
    return res.status(400).json({ success: false, message: 'The passwords do not match.' });
  }
  if (password.length < 8 || password.length > 100) {
    return res.status(400).json({ success: false, message: 'Password must be between 8 and 100 characters.' });
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) {
    return res.status(400).json({ success: false, message: 'This email is already registered.' });
  }

  let cleanAssignments = [];
  if (role === 'teacher') {
    const seen = new Set();
    for (const assignment of assignments) {
      const classId = Number(assignment.class_id);
      const subjectId = Number(assignment.subject_id);
      if (!classId || !subjectId) {
        return res.status(400).json({ success: false, message: 'Please complete every teacher class and subject assignment.' });
      }
      const cls = db.prepare('SELECT id FROM classes WHERE id = ? AND school_id = ?').get(classId, sid);
      const subject = db.prepare('SELECT id FROM subjects WHERE id = ? AND school_id = ?').get(subjectId, sid);
      if (!cls || !subject) {
        return res.status(400).json({ success: false, message: 'Invalid class or subject in a teacher assignment.' });
      }
      const key = classId + ':' + subjectId;
      if (!seen.has(key)) {
        seen.add(key);
        cleanAssignments.push({ class_id: classId, subject_id: subjectId });
      }
    }
  }

  try {
    const hashed = bcrypt.hashSync(password, 10);
    const insertUser = db.prepare(
      'INSERT INTO users (school_id, full_name, email, password, role, phone) VALUES (?, ?, ?, ?, ?, ?)'
    );
    db.exec('BEGIN');
    const result = insertUser.run(sid, full_name, email, hashed, role, phone || '');
    const teacherId = Number(result.lastInsertRowid);
    if (role === 'teacher') {
      const addAssignment = db.prepare(`
        INSERT INTO teacher_subject_assignments (school_id, teacher_id, class_id, subject_id)
        VALUES (?, ?, ?, ?)
      `);
      cleanAssignments.forEach(function (assignment) {
        addAssignment.run(sid, teacherId, assignment.class_id, assignment.subject_id);
      });
    }
    db.exec('COMMIT');
    res.json({ success: true, message: 'User added successfully.' });
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (rollbackErr) {}
    console.error(err);
    res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
  }
});

router.put('/users/:id', (req, res) => {
  const sid = req.session.user.school_id;
  const fullName = String(req.body.full_name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const phone = String(req.body.phone || '').trim();

  if (!fullName || !email) {
    return res.status(400).json({ success: false, message: 'Please fill in all required fields.' });
  }
  if (fullName.length > 200) {
    return res.status(400).json({ success: false, message: 'The name is too long.' });
  }
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ success: false, message: 'Please enter a valid email address.' });
  }
  const user = db.prepare(
    "SELECT id, role FROM users WHERE id = ? AND school_id = ? AND role != 'admin'"
  ).get(req.params.id, sid);
  if (!user) {
    return res.status(404).json({ success: false, message: 'User not found.' });
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(email, user.id);
  if (existing) {
    return res.status(400).json({ success: false, message: 'This email is already registered.' });
  }

  try {
    db.exec('BEGIN');
    db.prepare(
      'UPDATE users SET full_name = ?, email = ?, phone = ? WHERE id = ? AND school_id = ?'
    ).run(fullName, email, phone, user.id, sid);
    if (user.role === 'teacher' && Array.isArray(req.body.assignments)) {
      const seen = new Set();
      const cleanAssignments = [];
      for (const assignment of req.body.assignments) {
        const classId = Number(assignment.class_id);
        const subjectId = Number(assignment.subject_id);
        if (!classId || !subjectId) {
          db.exec('ROLLBACK');
          return res.status(400).json({ success: false, message: 'Please complete every teacher class and subject assignment.' });
        }
        const cls = db.prepare('SELECT id FROM classes WHERE id = ? AND school_id = ?').get(classId, sid);
        const subject = db.prepare('SELECT id FROM subjects WHERE id = ? AND school_id = ?').get(subjectId, sid);
        if (!cls || !subject) {
          db.exec('ROLLBACK');
          return res.status(400).json({ success: false, message: 'Invalid class or subject in a teacher assignment.' });
        }
        const key = classId + ':' + subjectId;
        if (!seen.has(key)) {
          seen.add(key);
          cleanAssignments.push({ class_id: classId, subject_id: subjectId });
        }
      }
      if (cleanAssignments.length === 0) {
        db.exec('ROLLBACK');
        return res.status(400).json({ success: false, message: 'Please assign at least one class and subject to the teacher.' });
      }
      db.prepare('DELETE FROM timetable WHERE school_id = ? AND teacher_id = ?').run(sid, user.id);
      db.prepare('DELETE FROM teacher_subject_assignments WHERE school_id = ? AND teacher_id = ?').run(sid, user.id);
      const addAssignment = db.prepare(`
        INSERT INTO teacher_subject_assignments (school_id, teacher_id, class_id, subject_id)
        VALUES (?, ?, ?, ?)
      `);
      cleanAssignments.forEach(function (assignment) {
        addAssignment.run(sid, user.id, assignment.class_id, assignment.subject_id);
      });
    }
    db.exec('COMMIT');
    res.json({ success: true, message: 'User information updated successfully.' });
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (rollbackErr) {}
    console.error('Could not update user information:', err);
    res.status(500).json({ success: false, message: 'Could not update user information. Please try again.' });
  }
});

router.delete('/users/:id', (req, res) => {
  const sid = req.session.user.school_id;
  try {
    const target = db.prepare("SELECT id, role FROM users WHERE id = ? AND school_id = ? AND role != 'admin'")
      .get(req.params.id, sid);
    if (!target) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }
    db.exec('BEGIN IMMEDIATE');

    // Keep historical school records, but remove their optional link to this account.
    db.prepare('UPDATE students SET parent_id = NULL WHERE parent_id = ?').run(target.id);
    db.prepare('UPDATE attendance SET marked_by = NULL WHERE marked_by = ?').run(target.id);
    db.prepare('UPDATE fee_payments SET received_by = NULL WHERE received_by = ?').run(target.id);
    db.prepare('UPDATE notices SET posted_by = NULL WHERE posted_by = ?').run(target.id);
    db.prepare('UPDATE results SET entered_by = NULL WHERE entered_by = ?').run(target.id);
    db.prepare('UPDATE homework SET teacher_id = NULL WHERE teacher_id = ?').run(target.id);
    db.prepare('DELETE FROM notifications WHERE user_id = ?').run(target.id);
    db.prepare('DELETE FROM timetable WHERE teacher_id = ?').run(target.id);
    db.prepare('DELETE FROM teacher_subject_assignments WHERE teacher_id = ?').run(target.id);
    db.prepare('DELETE FROM password_reset_codes WHERE user_id = ?').run(target.id);

    const result = db.prepare(
      "DELETE FROM users WHERE id = ? AND school_id = ? AND role != 'admin'"
    ).run(target.id, sid);
    db.exec('COMMIT');

    if (Number(result.changes) === 0) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }
    res.json({ success: true, message: 'User deleted.' });
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (rollbackErr) {}
    console.error('Could not delete user:', err);
    res.status(500).json({ success: false, message: 'Could not delete this user and clean up their related records. Please try again.' });
  }
});

// ---------- Classes ----------
router.get('/classes', (req, res) => {
  const sid = req.session.user.school_id;
  const classes = db.prepare('SELECT id, name, section FROM classes WHERE school_id = ? ORDER BY name, section').all(sid);
  res.json({ success: true, classes });
});

router.post('/classes', (req, res) => {
  const sid = req.session.user.school_id;
  const { name, section } = req.body;

  if (!name) {
    return res.status(400).json({ success: false, message: 'Please enter a class name.' });
  }
  db.prepare('INSERT INTO classes (school_id, name, section) VALUES (?, ?, ?)').run(sid, name, section || '');
  res.json({ success: true, message: 'Class added successfully.' });
});

router.delete('/classes/:id', (req, res) => {
  const sid = req.session.user.school_id;
  try {
    const result = db.prepare('DELETE FROM classes WHERE id = ? AND school_id = ?').run(req.params.id, sid);
    if (Number(result.changes) === 0) {
      return res.status(404).json({ success: false, message: 'Class not found.' });
    }
    res.json({ success: true, message: 'Class deleted.' });
  } catch (err) {
    res.status(400).json({ success: false, message: 'This class is used in a timetable or has students, so it cannot be deleted.' });
  }
});

// ---------- Subjects ----------
router.get('/subjects', (req, res) => {
  const sid = req.session.user.school_id;
  const subjects = db.prepare('SELECT id, name FROM subjects WHERE school_id = ? ORDER BY name').all(sid);
  res.json({ success: true, subjects });
});

router.post('/subjects', (req, res) => {
  const sid = req.session.user.school_id;
  const { name } = req.body;

  if (!name) {
    return res.status(400).json({ success: false, message: 'Please enter a subject name.' });
  }
  db.prepare('INSERT INTO subjects (school_id, name) VALUES (?, ?)').run(sid, name);
  res.json({ success: true, message: 'Subject added successfully.' });
});

router.delete('/subjects/:id', (req, res) => {
  const sid = req.session.user.school_id;
  try {
    const result = db.prepare('DELETE FROM subjects WHERE id = ? AND school_id = ?').run(req.params.id, sid);
    if (Number(result.changes) === 0) {
      return res.status(404).json({ success: false, message: 'Subject not found.' });
    }
    res.json({ success: true, message: 'Subject deleted.' });
  } catch (err) {
    res.status(400).json({ success: false, message: 'This subject is already used in a timetable and cannot be deleted.' });
  }
});
// ---------- Reset the password of a user ----------
router.put('/users/:id/password', (req, res) => {
  const sid = req.session.user.school_id;
  const password = String(req.body.password || '');

  if (password.length < 8) {
    return res.status(400).json({ success: false, message: 'The password must be at least 8 characters.' });
  }
  if (password.length > 100) {
    return res.status(400).json({ success: false, message: 'The password is too long.' });
  }

  const user = db.prepare("SELECT id FROM users WHERE id = ? AND school_id = ? AND role != 'admin'")
    .get(req.params.id, sid);
  if (!user) {
    return res.status(404).json({ success: false, message: 'User not found.' });
  }

  db.prepare('UPDATE users SET password = ? WHERE id = ?').run(bcrypt.hashSync(password, 10), user.id);
  res.json({ success: true, message: 'Password reset. Please give the new password to the user.' });
});

module.exports = router;
