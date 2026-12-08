const bcrypt = require('bcryptjs');
const db = require('./database');

const email = String(process.argv[2] || '').trim().toLowerCase();
const password = String(process.argv[3] || '');

if (!email || password.length < 8 || password.length > 100) {
  console.log('Usage: node reset-password.js user@example.com NewPassword');
  console.log('The password must be between 8 and 100 characters.');
  process.exit(1);
}

const user = db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(email);
if (!user) {
  console.log('No user found with the email ' + email);
  process.exit(1);
}

db.prepare('UPDATE users SET password = ? WHERE id = ?').run(bcrypt.hashSync(password, 10), user.id);
console.log('Password updated for ' + email);