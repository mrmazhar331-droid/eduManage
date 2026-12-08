const express = require('express');
const db = require('../database');
const { buildCard } = require('../resultsHelper');

const router = express.Router();

router.get('/reportcard', (req, res) => {
  const user = req.session.user;

  if (!user) {
    return res.status(401).json({ success: false, message: 'Not logged in.' });
  }
  if (!['admin', 'principal', 'parent'].includes(user.role)) {
    return res.status(403).json({ success: false, message: 'You do not have access to this page.' });
  }

  const card = buildCard(user.school_id, Number(req.query.exam_id), Number(req.query.student_id));

  // A parent can only open the report card of their own child
  if (!card || (user.role === 'parent' && Number(card.student.parent_id) !== Number(user.id))) {
    return res.status(404).json({ success: false, message: 'Report card not found.' });
  }

   const school = db.prepare(`
    SELECT name, address, phone,
           CASE WHEN logo IS NOT NULL AND logo != '' THEN 1 ELSE 0 END AS has_logo
    FROM schools WHERE id = ?
  `).get(user.school_id);

  res.json({
    success: true,
    role: user.role,
       school: { name: school.name, address: school.address, phone: school.phone, has_logo: Number(school.has_logo) === 1 },
    card: card
  });
});

module.exports = router;