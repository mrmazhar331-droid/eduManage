const express = require('express');
const db = require('../database');

const router = express.Router();

// Any logged-in user can read the school profile and logo
router.use((req, res, next) => {
  if (!req.session.user) {
    return res.status(401).json({ success: false, message: 'Not logged in.' });
  }
  next();
});

// Only the administrator can change them
function requireAdmin(req, res, next) {
  if (req.session.user.role !== 'admin') {
    return res.status(403).json({ success: false, message: 'Administrator access only.' });
  }
  next();
}

// Only small PNG or JPEG images are accepted (SVG is not allowed for safety)
const LOGO_PATTERN = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;
const MAX_LOGO_LENGTH = 400000;

// ---------- Read the profile ----------
router.get('/profile', (req, res) => {
  const user = req.session.user;

  const school = db.prepare(`
    SELECT name, address, phone, email, facilities, management,
           CASE WHEN logo IS NOT NULL AND logo != '' THEN 1 ELSE 0 END AS has_logo
    FROM schools WHERE id = ?
  `).get(user.school_id);

  if (!school) {
    return res.status(404).json({ success: false, message: 'School not found.' });
  }

  res.json({
    success: true,
    can_edit: user.role === 'admin',
    school: {
      name: school.name,
      address: school.address,
      phone: school.phone,
      email: school.email,
      facilities: school.facilities,
      management: school.management,
      has_logo: Number(school.has_logo) === 1
    }
  });
});

// ---------- Update the profile ----------
router.put('/profile', requireAdmin, (req, res) => {
  const user = req.session.user;
  const name = String(req.body.name || '').trim();
  const address = String(req.body.address || '').trim();
  const phone = String(req.body.phone || '').trim();
  const email = String(req.body.email || '').trim();
  const facilities = String(req.body.facilities || '').trim();
  const management = String(req.body.management || '').trim();

  if (!name) {
    return res.status(400).json({ success: false, message: 'Please enter the school name.' });
  }
  if (name.length > 120 || address.length > 200 || phone.length > 30 || email.length > 120) {
    return res.status(400).json({ success: false, message: 'One of the fields is too long.' });
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ success: false, message: 'Please enter a valid school email.' });
  }
  if (facilities.length > 1000 || management.length > 1000) {
    return res.status(400).json({ success: false, message: 'Facilities and management can be at most 1000 characters each.' });
  }

  db.prepare(
    'UPDATE schools SET name = ?, address = ?, phone = ?, email = ?, facilities = ?, management = ? WHERE id = ?'
  ).run(name, address, phone, email, facilities, management, user.school_id);

  res.json({ success: true, message: 'School profile saved.' });
});

// ---------- Show the logo as an image ----------
router.get('/logo', (req, res) => {
  const row = db.prepare('SELECT logo FROM schools WHERE id = ?').get(req.session.user.school_id);
  const match = row && row.logo ? /^data:(image\/(?:png|jpeg));base64,(.+)$/.exec(row.logo) : null;

  if (!match) {
    return res.status(204).end();
  }

  res.set({
    'Content-Type': match[1],
    'Cache-Control': 'private, no-cache',
    'X-Content-Type-Options': 'nosniff'
  });
  res.send(Buffer.from(match[2], 'base64'));
});

// ---------- Save a new logo ----------
router.put('/logo', requireAdmin, (req, res) => {
  const logo = String(req.body.logo || '');

  if (logo.length > MAX_LOGO_LENGTH) {
    return res.status(400).json({ success: false, message: 'The logo is too large. Please choose a smaller image.' });
  }
  if (!LOGO_PATTERN.test(logo)) {
    return res.status(400).json({ success: false, message: 'The school logo must be saved as a PNG image.' });
  }

  db.prepare('UPDATE schools SET logo = ? WHERE id = ?').run(logo, req.session.user.school_id);
  res.json({ success: true, message: 'Logo saved.' });
});

// ---------- Remove the logo ----------
router.delete('/logo', requireAdmin, (req, res) => {
  db.prepare('UPDATE schools SET logo = NULL WHERE id = ?').run(req.session.user.school_id);
  res.json({ success: true, message: 'Logo removed.' });
});

module.exports = router;