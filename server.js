const express = require('express');
const session = require('express-session');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const db = require('./database');

const app = express();
const PORT = 3000;

function loadLocalEnvironment() {
  const file = path.join(__dirname, '.env');
  let contents;
  try {
    contents = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }

  contents.replace(/^\uFEFF/, '').split(/\r?\n/).forEach(function (line, index) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.charAt(0) === '#') return;

    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (!match) {
      throw new Error('Invalid .env entry on line ' + (index + 1) + '.');
    }

    let value = match[2].trim();
    if ((value.charAt(0) === '"' && value.charAt(value.length - 1) === '"') ||
        (value.charAt(0) === "'" && value.charAt(value.length - 1) === "'")) {
      value = value.slice(1, -1);
    }
    if (process.env[match[1]] === undefined) {
      process.env[match[1]] = value;
    }
  });
}

loadLocalEnvironment();

app.get('/api/payment-config', function (req, res) {
  res.json({
    success: true,
    advanceAmount: 5000,
    monthlyAmount: 2000,
    currency: 'PKR',
    paymentDetails: String(process.env.PAYMENT_DETAILS || '').trim()
  });
});
app.get('/', function(req, res){
  res.redirect("/index.html")
})

app.disable('x-powered-by');

// ---------- Session secret ----------
// A long random secret is created once and saved in session-secret.txt.
// Never share this file with anyone.
function loadSecret() {
  const file = path.join(__dirname, 'session-secret.txt');
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (saved.length >= 32) return saved;
  } catch (err) {
    // The file does not exist yet, so a new one is created below
  }
  const secret = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

// ---------- Basic protection headers ----------
app.use(function (req, res, next) {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'same-origin'
  });
  next();
});

// Parse form and JSON data
app.use(express.urlencoded({ extended: true }));
app.use(express.json({ limit: '1mb' }));

// Emails are not case-sensitive: store and compare them in lower case
app.use(function (req, res, next) {
  if (req.body && typeof req.body === 'object') {
    ['email', 'admin_email'].forEach(function (field) {
      if (typeof req.body[field] === 'string') {
        req.body[field] = req.body[field].trim().toLowerCase();
      }
    });
  }
  next();
});

// Keep users logged in
app.use(session({
  name: 'edumanage.sid',
  secret: loadSecret(),
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 8 * 60 * 60 * 1000,
    secure: process.env.NODE_ENV === 'production'
  }
}));

// Stop suspended or unpaid schools at every API access, not only at login.
app.use('/api', function (req, res, next) {
  if (!req.session.user) return next();

  const school = db.prepare(
    'SELECT subscription_status, paid_until FROM schools WHERE id = ?'
  ).get(req.session.user.school_id);

  if (!school || school.subscription_status !== 'active') {
    return res.status(403).json({
      success: false,
      code: 'SUBSCRIPTION_PENDING',
      message: 'Your school subscription is not active.'
    });
  }

  if (school.paid_until && school.paid_until < new Date().toISOString().slice(0, 10)) {
    return res.status(403).json({
      success: false,
      code: 'SUBSCRIPTION_EXPIRED',
      message: 'Your monthly subscription has expired.'
    });
  }
  next();
});

// Never let the browser keep old copies of private data
app.use('/api', function (req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
});

// ---------- Routes ----------
app.use(require('./routes/platform'));
app.use('/api', require('./routes/register'));
app.use('/api', require('./routes/auth'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/timetable', require('./routes/timetable'));
app.use('/api/teacher', require('./routes/teacher'));
app.use('/api/complaints', require('./routes/complaints'));
app.use('/api/students', require('./routes/students'));
app.use('/api/parent', require('./routes/parent'));
app.use('/api/accountant', require('./routes/accountant'));
app.use('/api', require('./routes/voucher'));
app.use('/api/notices', require('./routes/notices'));
app.use('/api/principal', require('./routes/principal'));
app.use('/api/exams', require('./routes/exams'));
app.use('/api', require('./routes/reportcard'));
app.use('/api/school', require('./routes/school'));

// Unknown API address
app.use('/api', function (req, res) {
  res.status(404).json({ success: false, message: 'Not found.' });
});

// ---------- Mobile PWA support ----------
app.get('/manifest.webmanifest', function (req, res) {
  res.type('application/manifest+json');
  res.sendFile(path.join(__dirname, 'public', 'manifest.webmanifest'));
});

app.use(function (req, res, next) {
  if (req.method !== 'GET') return next();

  const pagePath = req.path === '/' ? 'index.html' : req.path.replace(/^\/+/, '');
  if (!pagePath.toLowerCase().endsWith('.html')) return next();

  const publicFolder = path.resolve(__dirname, 'public');
  const filePath = path.resolve(publicFolder, pagePath);
  if (!filePath.startsWith(publicFolder + path.sep)) return next();

  fs.readFile(filePath, 'utf8', function (err, html) {
    if (err) return next();

    const pwaHead = [
      '  <meta name="theme-color" content="#1B365D">',
      '  <meta name="mobile-web-app-capable" content="yes">',
      '  <meta name="apple-mobile-web-app-capable" content="yes">',
      '  <meta name="apple-mobile-web-app-status-bar-style" content="default">',
      '  <meta name="apple-mobile-web-app-title" content="EduManage">',
      '  <link rel="manifest" href="/manifest.webmanifest">',
      '  <link rel="icon" href="/pwa-icon.svg" type="image/svg+xml">',
      '  <link rel="apple-touch-icon" href="/pwa-icon.svg">',
      '  <script src="/pwa.js" defer></script>'
    ].join('\n');

    const output = html.includes('</head>')
      ? html.replace('</head>', pwaHead + '\n</head>')
      : pwaHead + '\n' + html;

    res.type('html').send(output);
  });
});

// Serve pages from the public folder
app.use('/vendor/onnxruntime-web', express.static(path.join(__dirname, 'node_modules', 'onnxruntime-web', 'dist')));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- Friendly error messages ----------
app.use(function (err, req, res, next) {
  if (res.headersSent) return next(err);

  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ success: false, message: 'The data you sent is too large.' });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ success: false, message: 'Invalid data was sent.' });
  }

  console.error(err);
  res.status(500).json({ success: false, message: 'Something went wrong on the server.' });
});

// Start the timetable notification scheduler
require('./scheduler');

// Start the server
app.listen(PORT, () => {
  console.log('Server is running at http://localhost:' + PORT);
});