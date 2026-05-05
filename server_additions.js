// ─────────────────────────────────────────────────────────────────────────────
// ADD THESE ROUTES/LOGIC TO YOUR EXISTING backend/server.js
// These are the NEW/CHANGED parts only — paste them in the right places
// ─────────────────────────────────────────────────────────────────────────────

// ══════════════════════════════════════════════════════════════════════════════
// 1. HELPER FUNCTION — generate student credentials
//    Phone: e.g. "9841012345"  →  username: "9841012345"
//    Password: "evergreen" + first 4 digits of phone  → "evergreen9841"
// ══════════════════════════════════════════════════════════════════════════════

function makeStudentPassword(phone) {
  const digits = String(phone).replace(/\D/g, '')   // strip non-digits
  const prefix = digits.slice(0, 4)                  // first 4 digits
  return `evergreen${prefix}`                        // e.g. "evergreen9841"
}

// ══════════════════════════════════════════════════════════════════════════════
// 2. STUDENT LOGIN ROUTE — POST /api/auth/student-login
//    Uses phone number as username (NOT email)
// ══════════════════════════════════════════════════════════════════════════════

app.post('/api/auth/student-login', async (req, res) => {
  try {
    const { phone, password } = req.body
    if (!phone || !password) {
      return res.status(400).json({ success: false, message: 'Phone and password are required.' })
    }

    // Find student by phone
    const student = await Student.findOne({ phone: phone.trim(), status: 'Active' })
    if (!student) {
      return res.json({ success: false, message: 'No active student found with this phone number.' })
    }

    // Find or create the linked user account
    let user = student.userId ? await User.findById(student.userId) : null

    // If no linked user yet, look up by email pattern
    if (!user) {
      user = await User.findOne({ email: `${student.phone}@evergreen.student` })
    }

    // If still no user — auto-create now (handles students added before this update)
    if (!user) {
      const rawPass = makeStudentPassword(phone)
      const hashed  = await bcrypt.hash(rawPass, 10)
      user = await User.create({
        name:     student.name,
        email:    `${student.phone}@evergreen.student`,
        password: hashed,
        role:     'student',
        studentId: student._id.toString(),
      })
      // Link student → user
      await Student.findByIdAndUpdate(student._id, { userId: user._id })
    }

    // Verify password
    const ok = await bcrypt.compare(password, user.password)
    if (!ok) {
      return res.json({ success: false, message: 'Incorrect password. Try "evergreen" + first 4 digits of your phone number.' })
    }

    const token = jwt.sign(
      { id: user._id, name: user.name, role: user.role, studentId: student._id },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES || '7d' }
    )

    res.json({
      success: true,
      token,
      user: { id: user._id, name: user.name, role: user.role, email: user.email, studentId: student._id },
    })
  } catch (err) {
    console.error('Student login error:', err)
    res.status(500).json({ success: false, message: err.message })
  }
})

// ══════════════════════════════════════════════════════════════════════════════
// 3. CHANGE TO POST /api/students  (auto-create user account when student added)
//    Replace your existing POST /api/students route with this one:
// ══════════════════════════════════════════════════════════════════════════════

app.post('/api/students', auth(['admin']), async (req, res) => {
  try {
    // Auto-generate student ID
    const count = await Student.countDocuments()
    const sid   = req.body.sid || `STU-2081-${String(count + 1).padStart(3, '0')}`

    // Create student record
    const s = await Student.create({ ...req.body, sid })

    // Auto-create login account for the student
    if (req.body.phone) {
      const email    = `${req.body.phone}@evergreen.student`
      const rawPass  = makeStudentPassword(req.body.phone)
      const hashed   = await bcrypt.hash(rawPass, 10)

      const existing = await User.findOne({ email })
      let user
      if (!existing) {
        user = await User.create({
          name:      req.body.name,
          email,
          password:  hashed,
          role:      'student',
          studentId: s._id.toString(),
        })
      } else {
        user = existing
      }

      // Link student ↔ user
      await Student.findByIdAndUpdate(s._id, { userId: user._id })
      s.userId = user._id
    }

    res.json({
      success: true,
      data: s,
      credentials: req.body.phone ? {
        username: req.body.phone,
        password: makeStudentPassword(req.body.phone),
        note: 'Share this with the student/parent',
      } : null,
    })
  } catch (err) {
    res.status(500).json({ success: false, message: err.message })
  }
})

// ══════════════════════════════════════════════════════════════════════════════
// 4. NEW ROUTE — GET /api/students/me  (student fetches their own data)
// ══════════════════════════════════════════════════════════════════════════════

app.get('/api/students/me', auth(['student']), async (req, res) => {
  try {
    // req.user.studentId was set when we signed the JWT
    const studentId = req.user.studentId
    if (!studentId) return res.status(404).json({ success: false, message: 'Student record not found.' })

    const student = await Student.findById(studentId)
    if (!student) return res.status(404).json({ success: false, message: 'Student record not found.' })

    res.json({ success: true, data: student })
  } catch (err) {
    res.status(500).json({ success: false, message: err.message })
  }
})

// ══════════════════════════════════════════════════════════════════════════════
// 5. NEW ROUTE — GET /api/students/me/fees  (student's own fee records)
// ══════════════════════════════════════════════════════════════════════════════

app.get('/api/students/me/fees', auth(['student']), async (req, res) => {
  try {
    const student = await Student.findById(req.user.studentId)
    if (!student) return res.status(404).json({ success: false, message: 'Student not found.' })

    const fees = await Fee.find({ studentName: student.name }).sort({ createdAt: -1 })
    res.json({ success: true, data: fees })
  } catch (err) {
    res.status(500).json({ success: false, message: err.message })
  }
})

// ══════════════════════════════════════════════════════════════════════════════
// 6. NEW ROUTE — GET /api/students/me/attendance  (student's own attendance)
// ══════════════════════════════════════════════════════════════════════════════

app.get('/api/students/me/attendance', auth(['student']), async (req, res) => {
  try {
    const att = await Attendance.find({ studentId: req.user.studentId }).sort({ date: -1 })
    res.json({ success: true, data: att })
  } catch (err) {
    res.status(500).json({ success: false, message: err.message })
  }
})

// ══════════════════════════════════════════════════════════════════════════════
// 7. ADMIN UTILITY — GET /api/students/:id/credentials
//    Admin can look up a student's login credentials
// ══════════════════════════════════════════════════════════════════════════════

app.get('/api/students/:id/credentials', auth(['admin']), async (req, res) => {
  try {
    const student = await Student.findById(req.params.id)
    if (!student) return res.status(404).json({ success: false, message: 'Student not found.' })

    if (!student.phone) {
      return res.json({ success: false, message: 'This student has no phone number set — cannot determine credentials.' })
    }

    res.json({
      success: true,
      data: {
        name:     student.name,
        username: student.phone,
        password: makeStudentPassword(student.phone),
        note:     'Password = "evergreen" + first 4 digits of phone',
      },
    })
  } catch (err) {
    res.status(500).json({ success: false, message: err.message })
  }
})

// ══════════════════════════════════════════════════════════════════════════════
// 8. ADMIN UTILITY — POST /api/students/reset-all-passwords
//    Regenerates credentials for ALL existing students (run once after update)
// ══════════════════════════════════════════════════════════════════════════════

app.post('/api/students/reset-all-passwords', auth(['admin']), async (req, res) => {
  try {
    const students = await Student.find({ phone: { $exists: true, $ne: '' } })
    let created = 0, updated = 0, skipped = 0

    for (const s of students) {
      if (!s.phone) { skipped++; continue }

      const email   = `${s.phone}@evergreen.student`
      const rawPass = makeStudentPassword(s.phone)
      const hashed  = await bcrypt.hash(rawPass, 10)

      const existing = await User.findOne({ email })
      if (existing) {
        await User.findByIdAndUpdate(existing._id, { password: hashed, name: s.name, role: 'student', studentId: s._id.toString() })
        await Student.findByIdAndUpdate(s._id, { userId: existing._id })
        updated++
      } else {
        const user = await User.create({ name: s.name, email, password: hashed, role: 'student', studentId: s._id.toString() })
        await Student.findByIdAndUpdate(s._id, { userId: user._id })
        created++
      }
    }

    res.json({
      success: true,
      message: `Done. ${created} accounts created, ${updated} updated, ${skipped} skipped (no phone).`,
    })
  } catch (err) {
    res.status(500).json({ success: false, message: err.message })
  }
})
