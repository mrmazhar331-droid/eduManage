const db = require('./database');

// Grade scale (change the numbers here if your school uses a different scale)
function gradeFor(percentage) {
  if (percentage >= 90) return 'A+';
  if (percentage >= 80) return 'A';
  if (percentage >= 70) return 'B';
  if (percentage >= 60) return 'C';
  if (percentage >= 50) return 'D';
  if (percentage >= 40) return 'E';
  return 'F';
}

// Overall pass percentage
const PASS_PERCENTAGE = 40;

// Builds the complete result of one student in one exam
function buildCard(schoolId, examId, studentId) {
  const exam = db.prepare(`
    SELECT e.id, e.name, e.total_marks, e.class_id, c.name AS class_name, c.section
    FROM exams e
    JOIN classes c ON c.id = e.class_id
    WHERE e.id = ? AND e.school_id = ?
  `).get(examId, schoolId);
  if (!exam) return null;

  const student = db.prepare(`
    SELECT st.id, st.full_name, st.roll_no, st.parent_id, pu.full_name AS parent_name
    FROM students st
    LEFT JOIN users pu ON pu.id = st.parent_id
    WHERE st.id = ? AND st.school_id = ? AND st.class_id = ?
  `).get(studentId, schoolId, exam.class_id);
  if (!student) return null;

  // Subjects taught in this class, with the marks entered so far
  const subjects = db.prepare(`
    SELECT s.id, s.name, r.marks
    FROM subjects s
    LEFT JOIN results r ON r.subject_id = s.id AND r.exam_id = ? AND r.student_id = ?
    WHERE s.school_id = ?
      AND (s.id IN (SELECT subject_id FROM timetable WHERE school_id = ? AND class_id = ?)
           OR r.id IS NOT NULL)
    ORDER BY s.name
  `).all(examId, studentId, schoolId, schoolId, exam.class_id);

  const perSubject = Number(exam.total_marks);
  let obtained = 0;
  let entered = 0;

  const rows = subjects.map(function (s) {
    const has = s.marks !== null && s.marks !== undefined;
    let percentage = null;
    if (has) {
      obtained += Number(s.marks);
      entered += 1;
      percentage = Math.round((Number(s.marks) / perSubject) * 100);
    }
    return {
      name: s.name,
      marks: has ? Number(s.marks) : null,
      total: perSubject,
      percentage: percentage,
      grade: has ? gradeFor(percentage) : null
    };
  });

  const total = entered * perSubject;
  const percentage = total ? Math.round((obtained / total) * 100) : null;

  // Position in the class (by total marks)
  let position = null;
  if (entered > 0) {
    const others = db.prepare(`
      SELECT r.student_id, SUM(r.marks) AS obtained
      FROM results r
      JOIN students st ON st.id = r.student_id
      WHERE r.exam_id = ? AND st.class_id = ?
      GROUP BY r.student_id
    `).all(examId, exam.class_id);
    position = 1 + others.filter(function (o) { return Number(o.obtained) > obtained; }).length;
  }

  const classSize = Number(
    db.prepare('SELECT COUNT(*) AS total FROM students WHERE class_id = ?').get(exam.class_id).total
  );

  return {
    exam: {
      id: exam.id,
      name: exam.name,
      total_marks: perSubject,
      class_name: exam.class_name,
      section: exam.section
    },
    student: student,
    subjects: rows,
    obtained: obtained,
    total: total,
    percentage: percentage,
    grade: percentage === null ? null : gradeFor(percentage),
    position: position,
    class_size: classSize,
    result: percentage === null ? null : (percentage >= PASS_PERCENTAGE ? 'Pass' : 'Fail'),
    complete: rows.length > 0 && entered === rows.length
  };
}

module.exports = { buildCard, gradeFor };