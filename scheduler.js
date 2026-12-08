const cron = require('node-cron');
const db = require('./database');

// How many minutes before a period the teacher is notified
const NOTIFY_BEFORE = 10;

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function toMinutes(time) {
  const parts = time.split(':').map(Number);
  return parts[0] * 60 + parts[1];
}

function checkUpcomingPeriods() {
  const now = new Date();
  const today = DAYS[now.getDay()];
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const dateKey = now.getFullYear() + '-' +
    String(now.getMonth() + 1).padStart(2, '0') + '-' +
    String(now.getDate()).padStart(2, '0');

  // All periods scheduled for today
  const periods = db.prepare(`
    SELECT t.id, t.school_id, t.teacher_id, t.start_time,
           s.name AS subject_name, c.name AS class_name, c.section
    FROM timetable t
    JOIN subjects s ON s.id = t.subject_id
    JOIN classes c ON c.id = t.class_id
    WHERE t.day = ?
  `).all(today);

  const insert = db.prepare(`
    INSERT OR IGNORE INTO notifications (school_id, user_id, timetable_id, notify_date, message)
    VALUES (?, ?, ?, ?, ?)
  `);

  periods.forEach(function (p) {
    const minutesLeft = toMinutes(p.start_time) - nowMinutes;
    if (minutesLeft < 0 || minutesLeft > NOTIFY_BEFORE) return;

    const className = p.class_name + (p.section ? ' ' + p.section : '');
    const when = minutesLeft === 0 ? 'starts now' : 'starts in ' + minutesLeft + ' minute' + (minutesLeft === 1 ? '' : 's');
    const message = p.subject_name + ' period with ' + className + ' ' + when + ' (' + p.start_time + ').';

    insert.run(p.school_id, p.teacher_id, p.id, dateKey, message);
  });
}

// Run once at startup, then every minute
try {
  checkUpcomingPeriods();
} catch (err) {
  console.error('Scheduler error:', err.message);
}

cron.schedule('* * * * *', function () {
  try {
    checkUpcomingPeriods();
  } catch (err) {
    console.error('Scheduler error:', err.message);
  }
});

console.log('Notification scheduler started (alerts ' + NOTIFY_BEFORE + ' minutes before each period).');