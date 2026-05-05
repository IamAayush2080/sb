// backend/server.js — Evergreen Pacific School Backend (Full Version with Exams)
import express from 'express'
import mongoose from 'mongoose'
import cors from 'cors'
import dotenv from 'dotenv'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import multer from 'multer'
import path from 'path'
import fs from 'fs'
import { fileURLToPath } from 'url'
import { v2 as cloudinary } from 'cloudinary'
import { CloudinaryStorage } from 'multer-storage-cloudinary'
import nodemailer from 'nodemailer'
import axios from 'axios'

dotenv.config()

const __filename = fileURLToPath(import.meta.url)
const __dirname  = path.dirname(__filename)

const app = express()
app.use(cors({
  origin: [
    process.env.FRONTEND_URL,
    'http://localhost:5173',
    'http://localhost:3000',
    'https://sc-psi-two.vercel.app'
  ],
  credentials: true
}))
app.use(express.json({ limit: '10mb' }))
app.use(express.urlencoded({ extended: true }))

// ── Serve uploaded images ────────────────────────────────────
const UPLOADS_DIR        = path.join(__dirname, 'public', 'uploads')
const TEACHER_PHOTOS_DIR = path.join(UPLOADS_DIR, 'teachers')
const GALLERY_LOCAL_DIR  = path.join(UPLOADS_DIR, 'gallery')
;[UPLOADS_DIR, TEACHER_PHOTOS_DIR, GALLERY_LOCAL_DIR].forEach(d => fs.mkdirSync(d, { recursive: true }))
app.use('/uploads', express.static(path.join(__dirname, 'public', 'uploads')))

// ── MongoDB ──────────────────────────────────────────────────
mongoose.connect(process.env.MONGODB_URI)
  .then(() => console.log('✅ MongoDB connected'))
  .catch(err => console.error('❌ MongoDB error:', err))

// ── Cloudinary / Multer ──────────────────────────────────────
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key:    process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
})
const hasCloudinary = process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY
let upload
if (hasCloudinary) {
  const cloudStorage = new CloudinaryStorage({ cloudinary, params: { folder: 'evergreen-gallery', allowed_formats: ['jpg','png','webp','jpeg'] } })
  upload = multer({ storage: cloudStorage, limits: { fileSize: 5*1024*1024 } })
} else {
  const diskStorage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, GALLERY_LOCAL_DIR),
    filename:    (req, file, cb) => cb(null, `${Date.now()}-${file.originalname.replace(/\s+/g,'-')}`),
  })
  upload = multer({ storage: diskStorage, limits: { fileSize: 5*1024*1024 } })
}
const teacherPhotoStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, TEACHER_PHOTOS_DIR),
  filename:    (req, file, cb) => cb(null, `${Date.now()}-${file.originalname.replace(/\s+/g,'-')}`),
})
const uploadTeacherPhoto = multer({ storage: teacherPhotoStorage, limits: { fileSize: 3*1024*1024 } })

// ════════════════════════════════════════════════════════════
// SCHEMAS
// ════════════════════════════════════════════════════════════
const userSchema = new mongoose.Schema({
  name:      { type: String, required: true },
  email:     { type: String, required: true, unique: true, lowercase: true },
  password:  { type: String, required: true },
  role:      { type: String, enum: ['admin','teacher','student','parent'], default: 'student' },
  studentId: String,
  teacherId: String,
}, { timestamps: true })
const User = mongoose.model('User', userSchema)

const studentSchema = new mongoose.Schema({
  sid:      String,
  name:     { type: String, required: true },
  grade:    String,
  rollNo:   { type: Number },          // ← Roll number within class
  parent:   String,
  phone:    String,
  type:     { type: String, enum: ['Day','Boarding'] },
  status:   { type: String, enum: ['Active','Inactive','Transferred'], default: 'Active' },
  dob:      String,
  address:  String,
  gender:   String,
  userId:   { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true })
const Student = mongoose.model('Student', studentSchema)

const teacherSchema = new mongoose.Schema({
  tid:         String,
  name:        { type: String, required: true },
  subject:     String,
  qual:        String,
  joined:      String,
  phone:       String,
  role:        String,
  status:      { type: String, default: 'Active' },
  photoUrl:    String,
  // Classes this teacher is assigned to (for mark entry access)
  assignedGrades: [String],   // e.g. ['Grade 9', 'Grade 10']
  userId:      { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true })
const Teacher = mongoose.model('Teacher', teacherSchema)

const noticeSchema = new mongoose.Schema({
  title:    { type: String, required: true },
  content:  { type: String, required: true },
  type:     { type: String, default: 'General' },
  smsSent:  { type: Boolean, default: false },
  postedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true })
const Notice = mongoose.model('Notice', noticeSchema)

const gallerySchema = new mongoose.Schema({
  caption:    { type: String, required: true },
  category:   String,
  imageUrl:   String,
  publicId:   String,
  isLocal:    { type: Boolean, default: false },
  uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true })
const Gallery = mongoose.model('Gallery', gallerySchema)

const attendanceSchema = new mongoose.Schema({
  grade:       String,
  date:        { type: String, required: true },
  studentId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Student' },
  studentName: String,
  rollNo:      Number,
  status:      { type: String, enum: ['P','A','L'], default: 'P' },
  markedBy:    { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true })
const Attendance = mongoose.model('Attendance', attendanceSchema)

const feeSchema = new mongoose.Schema({
  studentId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Student' },
  studentName: String,
  grade:       String,
  rollNo:      Number,
  month:       String,
  amount:      Number,
  paidDate:    String,
  status:      { type: String, enum: ['Paid','Pending'], default: 'Pending' },
  receiptNo:   String,
}, { timestamps: true })
const Fee = mongoose.model('Fee', feeSchema)

// ── NEW: Exam/Subject definition per grade ───────────────────
const examSubjectSchema = new mongoose.Schema({
  grade:       { type: String, required: true },   // e.g. 'Grade 9'
  examName:    { type: String, required: true },   // e.g. 'First Terminal 2081'
  examType:    { type: String, default: 'Terminal' }, // Terminal / Annual / Unit Test
  subjects: [{
    name:       String,   // e.g. 'Mathematics'
    fullMarks:  Number,   // e.g. 100
    passMarks:  Number,   // e.g. 40
    hasTheory:  { type: Boolean, default: true },
    hasPractical: { type: Boolean, default: false },
    practicalFM:  { type: Number, default: 0 },
  }],
  academicYear: { type: String, default: '2081' },
  createdBy:   { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  isPublished:  { type: Boolean, default: false },
}, { timestamps: true })
const ExamSubject = mongoose.model('ExamSubject', examSubjectSchema)

// ── NEW: Marks entry per student per exam ────────────────────
const examResultSchema = new mongoose.Schema({
  examId:      { type: mongoose.Schema.Types.ObjectId, ref: 'ExamSubject', required: true },
  studentId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
  studentName: String,
  grade:       String,
  rollNo:      Number,
  marks: [{
    subject:      String,
    theoryMarks:  { type: Number, default: 0 },
    practicalMarks: { type: Number, default: 0 },
    totalMarks:   { type: Number, default: 0 },
    fullMarks:    Number,
    passMarks:    Number,
    grade:        String,   // A+, A, B+, B, C+, C, D, NG
    gradePoint:   Number,   // 4.0 scale
    isPassed:     Boolean,
    remarks:      String,
  }],
  // Calculated results
  totalObtained:  { type: Number, default: 0 },
  totalFullMarks: { type: Number, default: 0 },
  percentage:     { type: Number, default: 0 },
  gpa:            { type: Number, default: 0 },
  overallGrade:   String,
  rank:           Number,
  isPassed:       { type: Boolean, default: false },
  isAbsent:       { type: Boolean, default: false },
  enteredBy:      { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  isFinalized:    { type: Boolean, default: false },
}, { timestamps: true })
const ExamResult = mongoose.model('ExamResult', examResultSchema)

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════
function makeStudentPassword(phone) {
  const digits = String(phone).replace(/\D/g, '')
  return `evergreen${digits.slice(0, 4)}`
}

// NEB grading system
function getGradeInfo(obtained, fullMarks, passMarks) {
  if (obtained === null || obtained === undefined) return { grade: 'AB', gradePoint: 0, isPassed: false, remarks: 'Absent' }
  const pct = (obtained / fullMarks) * 100
  if (obtained < passMarks) return { grade: 'NG', gradePoint: 0.8, isPassed: false, remarks: 'Not Graded' }
  if (pct >= 90) return { grade: 'A+', gradePoint: 4.0, isPassed: true, remarks: 'Outstanding' }
  if (pct >= 80) return { grade: 'A',  gradePoint: 3.6, isPassed: true, remarks: 'Excellent' }
  if (pct >= 70) return { grade: 'B+', gradePoint: 3.2, isPassed: true, remarks: 'Very Good' }
  if (pct >= 60) return { grade: 'B',  gradePoint: 2.8, isPassed: true, remarks: 'Good' }
  if (pct >= 50) return { grade: 'C+', gradePoint: 2.4, isPassed: true, remarks: 'Satisfactory' }
  if (pct >= 40) return { grade: 'C',  gradePoint: 2.0, isPassed: true, remarks: 'Acceptable' }
  if (pct >= 35) return { grade: 'D',  gradePoint: 1.6, isPassed: true, remarks: 'Basic' }
  return { grade: 'NG', gradePoint: 0.8, isPassed: false, remarks: 'Not Graded' }
}

function getOverallGrade(gpa) {
  if (gpa >= 3.6) return 'A'
  if (gpa >= 3.2) return 'B+'
  if (gpa >= 2.8) return 'B'
  if (gpa >= 2.4) return 'C+'
  if (gpa >= 2.0) return 'C'
  if (gpa >= 1.6) return 'D'
  return 'NG'
}

function calculateResult(marksArr, subjectsConfig) {
  let totalObtained = 0, totalFM = 0, totalGP = 0, failCount = 0
  const processedMarks = marksArr.map(m => {
    const cfg = subjectsConfig.find(s => s.name === m.subject) || {}
    const total = (m.theoryMarks || 0) + (m.practicalMarks || 0)
    const fm = (cfg.fullMarks || 100) + (cfg.practicalFM || 0)
    const pm = cfg.passMarks || 35
    const info = getGradeInfo(total, fm, pm)
    if (!info.isPassed) failCount++
    totalObtained += total
    totalFM       += fm
    totalGP       += info.gradePoint
    return { ...m, totalMarks: total, fullMarks: fm, passMarks: pm, ...info }
  })
  const percentage = totalFM > 0 ? +((totalObtained / totalFM) * 100).toFixed(2) : 0
  const gpa        = marksArr.length > 0 ? +(totalGP / marksArr.length).toFixed(2) : 0
  const isPassed   = failCount === 0 && percentage >= 35
  return { marks: processedMarks, totalObtained, totalFullMarks: totalFM, percentage, gpa, overallGrade: getOverallGrade(gpa), isPassed }
}

// SMS helper
const sendSMS = async (to, text) => {
  try {
    await axios.post('http://api.sparrowsms.com/v2/sms/', {
      token: process.env.SPARROW_TOKEN, from: process.env.SPARROW_FROM || 'EvrgrnSch', to, text,
    })
    return true
  } catch { return false }
}

// ── Auth middleware ──────────────────────────────────────────
const auth = (roles = []) => async (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1]
  if (!token) return res.status(401).json({ success: false, message: 'No token provided.' })
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET)
    req.user = decoded
    if (roles.length && !roles.includes(decoded.role))
      return res.status(403).json({ success: false, message: 'Access denied.' })
    next()
  } catch { res.status(401).json({ success: false, message: 'Invalid token.' }) }
}

// ════════════════════════════════════════════════════════════
// AUTH ROUTES
// ════════════════════════════════════════════════════════════
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body
    const user = await User.findOne({ email: email.toLowerCase() })
    if (!user) return res.json({ success: false, message: 'Invalid email or password.' })
    const ok = await bcrypt.compare(password, user.password)
    if (!ok)  return res.json({ success: false, message: 'Invalid email or password.' })

    // For teachers, attach teacherId
    let teacherId = null
    if (user.role === 'teacher') {
      const teacher = await Teacher.findOne({ userId: user._id })
      teacherId = teacher?._id
    }

    const token = jwt.sign(
      { id: user._id, name: user.name, role: user.role, email: user.email, teacherId },
      process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES || '7d' }
    )
    res.json({ success: true, token, user: { id: user._id, name: user.name, role: user.role, email: user.email, teacherId } })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// Student login — phone as username
app.post('/api/auth/student-login', async (req, res) => {
  try {
    const { phone, password } = req.body
    if (!phone || !password) return res.status(400).json({ success: false, message: 'Phone and password are required.' })
    const student = await Student.findOne({ phone: phone.trim(), status: 'Active' })
    if (!student) return res.json({ success: false, message: 'No active student found with this phone number.' })
    let user = student.userId ? await User.findById(student.userId) : null
    if (!user) user = await User.findOne({ email: `${student.phone}@evergreen.student` })
    if (!user) {
      const hashed = await bcrypt.hash(makeStudentPassword(phone), 10)
      user = await User.create({ name: student.name, email: `${student.phone}@evergreen.student`, password: hashed, role: 'student', studentId: student._id.toString() })
      await Student.findByIdAndUpdate(student._id, { userId: user._id })
    }
    const ok = await bcrypt.compare(password, user.password)
    if (!ok) return res.json({ success: false, message: 'Incorrect password. Password is "evergreen" + first 4 digits of phone.' })
    const token = jwt.sign(
      { id: user._id, name: user.name, role: 'student', studentId: student._id },
      process.env.JWT_SECRET, { expiresIn: '7d' }
    )
    res.json({ success: true, token, user: { id: user._id, name: user.name, role: 'student', studentId: student._id } })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

app.post('/api/auth/seed-admin', async (req, res) => {
  const existing = await User.findOne({ role: 'admin' })
  if (existing) return res.json({ success: false, message: 'Admin already exists.' })
  const hashed = await bcrypt.hash('Admin@2081', 12)
  const admin = await User.create({ name: 'Admin User', email: 'admin@evergreen.edu.np', password: hashed, role: 'admin' })
  res.json({ success: true, email: admin.email })
})

app.post('/api/users', auth(['admin']), async (req, res) => {
  try {
    const { name, email, password, role } = req.body
    if (!name || !email || !password) return res.status(400).json({ success: false, message: 'Name, email, password required.' })
    const existing = await User.findOne({ email: email.toLowerCase() })
    if (existing) return res.status(409).json({ success: false, message: 'Email already exists.' })
    const hashed = await bcrypt.hash(password, 12)
    const user = await User.create({ name, email, password: hashed, role: role || 'student' })
    res.json({ success: true, data: { id: user._id, name: user.name, email: user.email, role: user.role } })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

app.get('/api/users', auth(['admin']), async (req, res) => {
  const users = await User.find({}, '-password').sort({ createdAt: -1 })
  res.json({ success: true, data: users })
})

// ════════════════════════════════════════════════════════════
// STUDENTS
// ════════════════════════════════════════════════════════════
app.get('/api/students', auth(['admin','teacher']), async (req, res) => {
  try {
    const filter = {}
    if (req.query.grade) filter.grade = req.query.grade
    const s = await Student.find(filter).sort({ grade: 1, rollNo: 1, name: 1 })
    res.json({ success: true, data: s })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// Public — teacher's assigned grades students
app.get('/api/students/by-grade/:grade', auth(['admin','teacher']), async (req, res) => {
  try {
    const s = await Student.find({ grade: req.params.grade, status: 'Active' }).sort({ rollNo: 1, name: 1 })
    res.json({ success: true, data: s })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

app.post('/api/students', auth(['admin']), async (req, res) => {
  try {
    const count = await Student.countDocuments()
    const sid   = req.body.sid || `STU-2081-${String(count + 1).padStart(3, '0')}`

    // Auto-assign roll number within grade if not provided
    let rollNo = req.body.rollNo
    if (!rollNo && req.body.grade) {
      const lastInGrade = await Student.findOne({ grade: req.body.grade }).sort({ rollNo: -1 })
      rollNo = (lastInGrade?.rollNo || 0) + 1
    }

    const s = await Student.create({ ...req.body, sid, rollNo })

    // Auto-create login account
    let credentials = null
    if (req.body.phone) {
      const email   = `${req.body.phone}@evergreen.student`
      const rawPass = makeStudentPassword(req.body.phone)
      const hashed  = await bcrypt.hash(rawPass, 10)
      let user = await User.findOne({ email })
      if (!user) user = await User.create({ name: req.body.name, email, password: hashed, role: 'student', studentId: s._id.toString() })
      else await User.findByIdAndUpdate(user._id, { password: hashed, name: req.body.name, studentId: s._id.toString() })
      await Student.findByIdAndUpdate(s._id, { userId: user._id })
      credentials = { username: req.body.phone, password: rawPass }
    }

    res.json({ success: true, data: s, credentials })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

app.put('/api/students/:id', auth(['admin']), async (req, res) => {
  try {
    const s = await Student.findByIdAndUpdate(req.params.id, req.body, { new: true })
    res.json({ success: true, data: s })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

app.delete('/api/students/:id', auth(['admin']), async (req, res) => {
  try {
    await Student.findByIdAndDelete(req.params.id)
    res.json({ success: true })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// Bulk assign roll numbers for a grade (admin)
app.post('/api/students/assign-rolls/:grade', auth(['admin']), async (req, res) => {
  try {
    const students = await Student.find({ grade: req.params.grade }).sort({ name: 1 })
    for (let i = 0; i < students.length; i++) {
      await Student.findByIdAndUpdate(students[i]._id, { rollNo: i + 1 })
    }
    res.json({ success: true, message: `Roll numbers assigned to ${students.length} students in ${req.params.grade}.` })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// Student self-service
app.get('/api/students/me', auth(['student']), async (req, res) => {
  try {
    const student = await Student.findById(req.user.studentId)
    if (!student) return res.status(404).json({ success: false, message: 'Student record not found.' })
    res.json({ success: true, data: student })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.get('/api/students/me/fees', auth(['student']), async (req, res) => {
  try {
    const student = await Student.findById(req.user.studentId)
    if (!student) return res.status(404).json({ success: false, message: 'Student not found.' })
    const fees = await Fee.find({ studentId: student._id }).sort({ createdAt: -1 })
    res.json({ success: true, data: fees })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.get('/api/students/me/attendance', auth(['student']), async (req, res) => {
  try {
    const att = await Attendance.find({ studentId: req.user.studentId }).sort({ date: -1 })
    res.json({ success: true, data: att })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.get('/api/students/me/results', auth(['student']), async (req, res) => {
  try {
    const results = await ExamResult.find({ studentId: req.user.studentId, isFinalized: true })
      .populate('examId', 'examName examType academicYear grade')
      .sort({ createdAt: -1 })
    res.json({ success: true, data: results })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// Admin utility: setup logins for all students
app.post('/api/students/setup-all-logins', auth(['admin']), async (req, res) => {
  try {
    const students = await Student.find({ phone: { $exists: true, $ne: '' } })
    let created = 0, updated = 0, skipped = 0
    for (const s of students) {
      if (!s.phone) { skipped++; continue }
      const email = `${s.phone}@evergreen.student`
      const hashed = await bcrypt.hash(makeStudentPassword(s.phone), 10)
      const existing = await User.findOne({ email })
      if (existing) {
        await User.findByIdAndUpdate(existing._id, { password: hashed, name: s.name, role: 'student', studentId: s._id.toString() })
        if (!s.userId) await Student.findByIdAndUpdate(s._id, { userId: existing._id })
        updated++
      } else {
        const user = await User.create({ name: s.name, email, password: hashed, role: 'student', studentId: s._id.toString() })
        await Student.findByIdAndUpdate(s._id, { userId: user._id })
        created++
      }
    }
    res.json({ success: true, message: `Done: ${created} created, ${updated} updated, ${skipped} skipped.` })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// Admin: get credentials for one student
app.get('/api/students/:id/credentials', auth(['admin']), async (req, res) => {
  try {
    const student = await Student.findById(req.params.id)
    if (!student) return res.status(404).json({ success: false, message: 'Not found.' })
    if (!student.phone) return res.json({ success: false, message: 'No phone set.' })
    res.json({ success: true, data: { name: student.name, username: student.phone, password: makeStudentPassword(student.phone) } })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// ════════════════════════════════════════════════════════════
// TEACHERS
// ════════════════════════════════════════════════════════════
app.get('/api/teachers/public', async (req, res) => {
  try {
    const t = await Teacher.find({ status: 'Active' }).sort({ createdAt: 1 })
    res.json({ success: true, data: t })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.get('/api/teachers', auth(['admin']), async (req, res) => {
  try { const t = await Teacher.find().sort({ createdAt: -1 }); res.json({ success: true, data: t }) }
  catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.get('/api/teachers/me', auth(['teacher']), async (req, res) => {
  try {
    const teacher = await Teacher.findOne({ userId: req.user.id })
    if (!teacher) return res.status(404).json({ success: false, message: 'Teacher profile not found.' })
    res.json({ success: true, data: teacher })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.post('/api/teachers', auth(['admin']), async (req, res) => {
  try {
    const count = await Teacher.countDocuments()
    const tid   = req.body.tid || `TCH-${String(count + 1).padStart(3, '0')}`
    const t     = await Teacher.create({ ...req.body, tid })

    // Auto-create teacher login if phone provided
    if (req.body.phone && req.body.email) {
      const email  = req.body.email.toLowerCase()
      const hashed = await bcrypt.hash(req.body.password || `Evergreen@${new Date().getFullYear()}`, 10)
      let user = await User.findOne({ email })
      if (!user) user = await User.create({ name: req.body.name, email, password: hashed, role: 'teacher', teacherId: t._id.toString() })
      await Teacher.findByIdAndUpdate(t._id, { userId: user._id })
    }

    res.json({ success: true, data: t })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.put('/api/teachers/:id', auth(['admin']), async (req, res) => {
  try {
    const t = await Teacher.findByIdAndUpdate(req.params.id, req.body, { new: true })

    // If email provided, create or update the teacher's login account
    if (req.body.email) {
      const email  = req.body.email.toLowerCase()
      const existing = await User.findOne({ email })
      if (existing) {
        // Update name and role; update password only if a new one is provided
        const updates = { name: t.name, role: 'teacher', teacherId: t._id.toString() }
        if (req.body.password) updates.password = await bcrypt.hash(req.body.password, 10)
        await User.findByIdAndUpdate(existing._id, updates)
        await Teacher.findByIdAndUpdate(t._id, { userId: existing._id })
      } else {
        const rawPass = req.body.password || `Evergreen@${new Date().getFullYear()}`
        const hashed  = await bcrypt.hash(rawPass, 10)
        const user    = await User.create({ name: t.name, email, password: hashed, role: 'teacher', teacherId: t._id.toString() })
        await Teacher.findByIdAndUpdate(t._id, { userId: user._id })
      }
    }

    const updated = await Teacher.findById(t._id)
    res.json({ success: true, data: updated })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.delete('/api/teachers/:id', auth(['admin']), async (req, res) => {
  try { await Teacher.findByIdAndDelete(req.params.id); res.json({ success: true }) }
  catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.put('/api/teachers/:id/photo', auth(['admin']), uploadTeacherPhoto.single('photo'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: 'No photo provided.' })
    const photoUrl = `/uploads/teachers/${req.file.filename}`
    const t = await Teacher.findByIdAndUpdate(req.params.id, { photoUrl }, { new: true })
    res.json({ success: true, data: t, photoUrl })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.put('/api/teachers/:id/photo-path', auth(['admin']), async (req, res) => {
  try {
    const t = await Teacher.findByIdAndUpdate(req.params.id, { photoUrl: req.body.photoPath }, { new: true })
    res.json({ success: true, data: t })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
// Assign grades to teacher
app.put('/api/teachers/:id/assign-grades', auth(['admin']), async (req, res) => {
  try {
    const t = await Teacher.findByIdAndUpdate(req.params.id, { assignedGrades: req.body.grades }, { new: true })
    res.json({ success: true, data: t })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// ════════════════════════════════════════════════════════════
// NOTICES
// ════════════════════════════════════════════════════════════
app.get('/api/notices', async (req, res) => {
  try { const n = await Notice.find().sort({ createdAt: -1 }).limit(50); res.json({ success: true, data: n }) }
  catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.post('/api/notices', auth(['admin']), async (req, res) => {
  try {
    const notice = await Notice.create({ ...req.body, postedBy: req.user.id })
    if (req.body.smsSent) {
      const students = await Student.find({ status: 'Active' })
      for (const s of students) {
        if (s.phone) await sendSMS(s.phone, `📢 Evergreen: ${notice.title}. ${notice.content.slice(0,100)}`)
      }
    }
    res.json({ success: true, data: notice })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.put('/api/notices/:id', auth(['admin']), async (req, res) => {
  try { const n = await Notice.findByIdAndUpdate(req.params.id, req.body, { new: true }); res.json({ success: true, data: n }) }
  catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.delete('/api/notices/:id', auth(['admin']), async (req, res) => {
  try { await Notice.findByIdAndDelete(req.params.id); res.json({ success: true }) }
  catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// ════════════════════════════════════════════════════════════
// GALLERY
// ════════════════════════════════════════════════════════════
app.get('/api/gallery', async (req, res) => {
  try { const g = await Gallery.find().sort({ createdAt: -1 }); res.json({ success: true, data: g }) }
  catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.post('/api/gallery', auth(['admin']), upload.single('image'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: 'No image provided.' })
    let imageUrl = hasCloudinary && req.file.path?.startsWith('http') ? req.file.path : `/uploads/gallery/${req.file.filename}`
    const photo = await Gallery.create({ caption: req.body.caption, category: req.body.category, imageUrl, publicId: req.file.filename, isLocal: !hasCloudinary, uploadedBy: req.user.id })
    res.json({ success: true, data: photo })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.post('/api/gallery/path', auth(['admin']), async (req, res) => {
  try {
    const photo = await Gallery.create({ caption: req.body.caption, category: req.body.category || 'School', imageUrl: req.body.imagePath, publicId: req.body.imagePath, isLocal: true, uploadedBy: req.user.id })
    res.json({ success: true, data: photo })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.delete('/api/gallery/:id', auth(['admin']), async (req, res) => {
  try {
    const photo = await Gallery.findById(req.params.id)
    if (!photo) return res.status(404).json({ success: false, message: 'Not found.' })
    if (!photo.isLocal && photo.publicId) { try { await cloudinary.uploader.destroy(photo.publicId) } catch {} }
    if (photo.isLocal && photo.imageUrl) { try { fs.unlinkSync(path.join(__dirname, 'public', photo.imageUrl)) } catch {} }
    await Gallery.findByIdAndDelete(req.params.id)
    res.json({ success: true })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// ════════════════════════════════════════════════════════════
// ATTENDANCE
// ════════════════════════════════════════════════════════════
app.post('/api/attendance', auth(['admin','teacher']), async (req, res) => {
  try {
    const { grade, date, records } = req.body
    // Delete existing for same grade+date before re-saving
    await Attendance.deleteMany({ grade, date })
    const docs = records.map(r => ({
      grade, date, studentId: r.studentId, studentName: r.studentName,
      rollNo: r.rollNo, status: r.status, markedBy: req.user.id
    }))
    await Attendance.insertMany(docs)
    const absentOnes = records.filter(r => r.status === 'A')
    for (const r of absentOnes) {
      if (r.phone) await sendSMS(r.phone, `Evergreen Pacific: ${r.studentName} was ABSENT on ${date}.`)
    }
    res.json({ success: true, message: `Attendance saved for ${grade} on ${date}. ${absentOnes.length} absent.` })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.get('/api/attendance', auth(['admin','teacher']), async (req, res) => {
  try {
    const filter = {}
    if (req.query.grade) filter.grade = req.query.grade
    if (req.query.date)  filter.date  = req.query.date
    const att = await Attendance.find(filter).sort({ rollNo: 1 })
    res.json({ success: true, data: att })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// ════════════════════════════════════════════════════════════
// FEES (class/roll-wise)
// ════════════════════════════════════════════════════════════
app.get('/api/fees', auth(['admin']), async (req, res) => {
  try {
    const filter = {}
    if (req.query.grade) filter.grade = req.query.grade
    const f = await Fee.find(filter).sort({ grade: 1, rollNo: 1 })
    res.json({ success: true, data: f })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.post('/api/fees', auth(['admin']), async (req, res) => {
  try { const f = await Fee.create(req.body); res.json({ success: true, data: f }) }
  catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.put('/api/fees/:id', auth(['admin']), async (req, res) => {
  try { const f = await Fee.findByIdAndUpdate(req.params.id, req.body, { new: true }); res.json({ success: true, data: f }) }
  catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.delete('/api/fees/:id', auth(['admin']), async (req, res) => {
  try { await Fee.findByIdAndDelete(req.params.id); res.json({ success: true }) }
  catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// Generate fee records for all students in a grade/month
app.post('/api/fees/generate', auth(['admin']), async (req, res) => {
  try {
    const { grade, month, amount } = req.body
    if (!grade || !month || !amount) return res.status(400).json({ success: false, message: 'grade, month, amount required.' })
    const students = await Student.find({ grade, status: 'Active' }).sort({ rollNo: 1 })
    if (students.length === 0) return res.json({ success: false, message: 'No active students in this grade.' })
    let created = 0, skipped = 0
    for (const s of students) {
      const existing = await Fee.findOne({ studentId: s._id, month })
      if (existing) { skipped++; continue }
      await Fee.create({ studentId: s._id, studentName: s.name, grade: s.grade, rollNo: s.rollNo, month, amount, status: 'Pending' })
      created++
    }
    res.json({ success: true, message: `${created} fee records created, ${skipped} already existed.` })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// ════════════════════════════════════════════════════════════
// EXAM SUBJECTS (admin creates exam + subject config)
// ════════════════════════════════════════════════════════════
app.get('/api/exams', auth(['admin','teacher']), async (req, res) => {
  try {
    const filter = {}
    if (req.query.grade) filter.grade = req.query.grade
    const exams = await ExamSubject.find(filter).sort({ createdAt: -1 })
    res.json({ success: true, data: exams })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.get('/api/exams/published', async (req, res) => {
  try {
    const filter = { isPublished: true }
    if (req.query.grade) filter.grade = req.query.grade
    const exams = await ExamSubject.find(filter).sort({ createdAt: -1 })
    res.json({ success: true, data: exams })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.get('/api/exams/:id', auth(['admin','teacher']), async (req, res) => {
  try { const e = await ExamSubject.findById(req.params.id); res.json({ success: true, data: e }) }
  catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.post('/api/exams', auth(['admin']), async (req, res) => {
  try {
    const exam = await ExamSubject.create({ ...req.body, createdBy: req.user.id })
    res.json({ success: true, data: exam })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.put('/api/exams/:id', auth(['admin']), async (req, res) => {
  try { const e = await ExamSubject.findByIdAndUpdate(req.params.id, req.body, { new: true }); res.json({ success: true, data: e }) }
  catch (err) { res.status(500).json({ success: false, message: err.message }) }
})
app.delete('/api/exams/:id', auth(['admin']), async (req, res) => {
  try { await ExamSubject.findByIdAndDelete(req.params.id); res.json({ success: true }) }
  catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// ════════════════════════════════════════════════════════════
// EXAM RESULTS (teacher enters marks)
// ════════════════════════════════════════════════════════════

// Get all results for an exam (admin/teacher view)
app.get('/api/results/exam/:examId', auth(['admin','teacher']), async (req, res) => {
  try {
    const results = await ExamResult.find({ examId: req.params.examId }).sort({ rollNo: 1 })
    res.json({ success: true, data: results })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// Get result for one student in one exam
app.get('/api/results/exam/:examId/student/:studentId', auth(['admin','teacher','student']), async (req, res) => {
  try {
    const result = await ExamResult.findOne({ examId: req.params.examId, studentId: req.params.studentId })
      .populate('examId', 'examName examType grade academicYear')
    res.json({ success: true, data: result })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// Save/update marks for one student (teacher or admin)
app.post('/api/results', auth(['admin','teacher']), async (req, res) => {
  try {
    const { examId, studentId, marks, isAbsent } = req.body

    // Verify teacher has access to this exam's grade
    if (req.user.role === 'teacher') {
      const exam    = await ExamSubject.findById(examId)
      const teacher = await Teacher.findOne({ userId: req.user.id })
      if (!teacher?.assignedGrades?.includes(exam?.grade)) {
        return res.status(403).json({ success: false, message: 'You are not assigned to this class.' })
      }
    }

    const exam = await ExamSubject.findById(examId)
    if (!exam) return res.status(404).json({ success: false, message: 'Exam not found.' })

    const student = await Student.findById(studentId)
    if (!student) return res.status(404).json({ success: false, message: 'Student not found.' })

    // Calculate grades
    const calculated = isAbsent ? {
      marks: marks || [],
      totalObtained: 0, totalFullMarks: exam.subjects.reduce((a, s) => a + s.fullMarks + (s.practicalFM || 0), 0),
      percentage: 0, gpa: 0, overallGrade: 'AB', isPassed: false,
    } : calculateResult(marks || [], exam.subjects)

    const data = {
      examId, studentId,
      studentName: student.name,
      grade: student.grade,
      rollNo: student.rollNo,
      ...calculated,
      isAbsent: !!isAbsent,
      enteredBy: req.user.id,
    }

    const existing = await ExamResult.findOne({ examId, studentId })
    let result
    if (existing) result = await ExamResult.findByIdAndUpdate(existing._id, data, { new: true })
    else           result = await ExamResult.create(data)

    res.json({ success: true, data: result })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// Finalize exam — calculate ranks across class then publish
app.post('/api/results/finalize/:examId', auth(['admin']), async (req, res) => {
  try {
    const results = await ExamResult.find({ examId: req.params.examId }).sort({ percentage: -1 })
    let rank = 1
    for (const r of results) {
      if (!r.isAbsent) {
        await ExamResult.findByIdAndUpdate(r._id, { rank, isFinalized: true })
        rank++
      } else {
        await ExamResult.findByIdAndUpdate(r._id, { isFinalized: true })
      }
    }
    // Publish the exam
    await ExamSubject.findByIdAndUpdate(req.params.examId, { isPublished: true })
    res.json({ success: true, message: `Ranks assigned and results published for ${results.length} students.` })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// Student: get own results
app.get('/api/students/me/results', auth(['student']), async (req, res) => {
  try {
    const results = await ExamResult.find({ studentId: req.user.studentId, isFinalized: true })
      .populate('examId', 'examName examType academicYear grade')
      .sort({ createdAt: -1 })
    res.json({ success: true, data: results })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// ════════════════════════════════════════════════════════════
// MESSAGING
// ════════════════════════════════════════════════════════════
app.post('/api/sms/send', auth(['admin']), async (req, res) => {
  try {
    const { group, message } = req.body
    let phones = []
    if (group === 'All Parents') {
      const students = await Student.find({ status: 'Active' })
      phones = students.map(s => s.phone).filter(Boolean)
    }
    let sent = 0
    for (const phone of phones) { if (await sendSMS(phone, message)) sent++ }
    res.json({ success: true, message: `SMS sent to ${sent} recipients.` })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// ════════════════════════════════════════════════════════════
// DATABASE MIGRATION ROUTES  (admin only — run once)
// ════════════════════════════════════════════════════════════

// ── GET /api/migrate/status ──────────────────────────────────
// Shows a summary of what needs migration so you know what to run
app.get('/api/migrate/status', auth(['admin']), async (req, res) => {
  try {
    const [
      totalStudents,
      studentsNoRoll,
      studentsNoLogin,
      totalTeachers,
      teachersNoLogin,
      teachersNoGrades,
      totalUsers,
    ] = await Promise.all([
      Student.countDocuments(),
      Student.countDocuments({ rollNo: { $exists: false } }),
      Student.countDocuments({ userId: { $exists: false }, phone: { $exists: true, $ne: '' } }),
      Teacher.countDocuments(),
      Teacher.countDocuments({ userId: { $exists: false } }),
      Teacher.countDocuments({ $or: [{ assignedGrades: { $exists: false } }, { assignedGrades: { $size: 0 } }] }),
      User.countDocuments(),
    ])

    res.json({
      success: true,
      status: {
        students: {
          total: totalStudents,
          missingRollNo: studentsNoRoll,
          missingLogin: studentsNoLogin,
          action: studentsNoRoll > 0 ? 'Run POST /api/migrate/assign-all-rolls' : '✅ OK',
          loginAction: studentsNoLogin > 0 ? 'Run POST /api/migrate/student-logins' : '✅ OK',
        },
        teachers: {
          total: totalTeachers,
          missingLogin: teachersNoLogin,
          noClassesAssigned: teachersNoGrades,
          action: teachersNoLogin > 0 ? 'Update each teacher with email via Admin → Teachers → Edit' : '✅ OK',
          gradesAction: teachersNoGrades > 0 ? 'Assign classes via Admin → Teachers → 🏫 Classes' : '✅ OK',
        },
        users: { total: totalUsers },
      },
    })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// ── POST /api/migrate/student-logins ────────────────────────
// Creates login accounts for ALL students who have a phone number
// Safe to run multiple times — skips students who already have accounts
app.post('/api/migrate/student-logins', auth(['admin']), async (req, res) => {
  try {
    const students = await Student.find({ phone: { $exists: true, $ne: '' } })
    let created = 0, updated = 0, skipped = 0, errors = 0

    for (const s of students) {
      if (!s.phone) { skipped++; continue }
      try {
        const email    = `${s.phone}@evergreen.student`
        const rawPass  = makeStudentPassword(s.phone)
        const hashed   = await bcrypt.hash(rawPass, 10)
        const existing = await User.findOne({ email })

        if (existing) {
          // Update password and ensure studentId is linked
          await User.findByIdAndUpdate(existing._id, {
            password:  hashed,
            name:      s.name,
            role:      'student',
            studentId: s._id.toString(),
          })
          if (!s.userId) {
            await Student.findByIdAndUpdate(s._id, { userId: existing._id })
          }
          updated++
        } else {
          const user = await User.create({
            name:      s.name,
            email,
            password:  hashed,
            role:      'student',
            studentId: s._id.toString(),
          })
          await Student.findByIdAndUpdate(s._id, { userId: user._id })
          created++
        }
      } catch { errors++ }
    }

    res.json({
      success: true,
      message: `Student login migration done.`,
      details: { created, updated, skipped, errors, total: students.length },
    })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// ── POST /api/migrate/assign-all-rolls ──────────────────────
// Auto-assigns roll numbers to ALL grades that have students
// Students are sorted alphabetically within each grade
// Safe to run — only assigns to students who don't have a rollNo yet
app.post('/api/migrate/assign-all-rolls', auth(['admin']), async (req, res) => {
  try {
    // Get all distinct grades
    const grades = await Student.distinct('grade')
    const report = []

    for (const grade of grades) {
      if (!grade) continue

      // Get students without rollNo in this grade, sorted by name
      const studentsNoRoll = await Student.find({ grade, rollNo: { $exists: false } }).sort({ name: 1 })

      if (studentsNoRoll.length === 0) {
        report.push({ grade, assigned: 0, note: 'All already have roll numbers' })
        continue
      }

      // Find the highest existing rollNo in this grade
      const lastWithRoll = await Student.findOne({ grade, rollNo: { $exists: true } }).sort({ rollNo: -1 })
      let nextRoll = (lastWithRoll?.rollNo || 0) + 1

      for (const s of studentsNoRoll) {
        await Student.findByIdAndUpdate(s._id, { rollNo: nextRoll })
        nextRoll++
      }

      report.push({ grade, assigned: studentsNoRoll.length, startedFrom: (lastWithRoll?.rollNo || 0) + 1 })
    }

    res.json({
      success: true,
      message: `Roll number assignment done for ${grades.length} grades.`,
      details: report,
    })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// ── POST /api/migrate/reassign-rolls/:grade ─────────────────
// Force RE-assign roll numbers for a specific grade from scratch (1, 2, 3…)
// Use this if you want to reorder/reset roll numbers for a class
app.post('/api/migrate/reassign-rolls/:grade', auth(['admin']), async (req, res) => {
  try {
    const grade    = decodeURIComponent(req.params.grade)
    const students = await Student.find({ grade }).sort({ name: 1 })

    if (students.length === 0)
      return res.json({ success: false, message: `No students found in ${grade}.` })

    for (let i = 0; i < students.length; i++) {
      await Student.findByIdAndUpdate(students[i]._id, { rollNo: i + 1 })
    }

    res.json({
      success: true,
      message: `Roll numbers reassigned for ${students.length} students in ${grade}.`,
    })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// ── POST /api/migrate/teacher-accounts ──────────────────────
// For teachers who already have an email set in their Teacher document
// but no linked User account — creates the account automatically
app.post('/api/migrate/teacher-accounts', auth(['admin']), async (req, res) => {
  try {
    const teachers = await Teacher.find({ userId: { $exists: false } })
    let created = 0, skipped = 0, errors = 0

    for (const t of teachers) {
      // We need an email to create a login — skip if none
      // Teachers added without email must be updated manually via Admin Panel
      if (!t.email) {
        skipped++
        continue
      }
      try {
        const email    = t.email.toLowerCase()
        const rawPass  = `Evergreen@${new Date().getFullYear()}`
        const hashed   = await bcrypt.hash(rawPass, 10)
        const existing = await User.findOne({ email })

        if (existing) {
          await User.findByIdAndUpdate(existing._id, { role: 'teacher', teacherId: t._id.toString(), name: t.name })
          await Teacher.findByIdAndUpdate(t._id, { userId: existing._id })
        } else {
          const user = await User.create({ name: t.name, email, password: hashed, role: 'teacher', teacherId: t._id.toString() })
          await Teacher.findByIdAndUpdate(t._id, { userId: user._id })
        }
        created++
      } catch { errors++ }
    }

    res.json({
      success: true,
      message: 'Teacher account migration done.',
      details: {
        created,
        skipped_no_email: skipped,
        errors,
        note: `Teachers without email (${skipped}) need to be updated manually in Admin → Teachers → Edit → add email.`,
      },
    })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// ── POST /api/migrate/link-students-users ───────────────────
// Fixes broken links between Student documents and their User accounts
// Useful if userId references are missing after an import or restore
app.post('/api/migrate/link-students-users', auth(['admin']), async (req, res) => {
  try {
    const students = await Student.find({ phone: { $exists: true, $ne: '' } })
    let linked = 0, missing = 0

    for (const s of students) {
      if (s.userId) continue  // already linked
      const email = `${s.phone}@evergreen.student`
      const user  = await User.findOne({ email })
      if (user) {
        await Student.findByIdAndUpdate(s._id, { userId: user._id })
        await User.findByIdAndUpdate(user._id, { studentId: s._id.toString() })
        linked++
      } else {
        missing++
      }
    }

    res.json({
      success: true,
      message: `Link repair done.`,
      details: { linked, still_missing: missing, note: missing > 0 ? 'Run /api/migrate/student-logins to create accounts for missing ones' : '✅ All linked' },
    })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

// ── POST /api/migrate/run-all ────────────────────────────────
// Runs ALL migrations in one go — safe to call any time
// Order: student logins → roll numbers → teacher accounts → link fixes
app.post('/api/migrate/run-all', auth(['admin']), async (req, res) => {
  try {
    const results = {}

    // 1. Student logins
    {
      const students = await Student.find({ phone: { $exists: true, $ne: '' } })
      let created = 0, updated = 0
      for (const s of students) {
        if (!s.phone) continue
        const email   = `${s.phone}@evergreen.student`
        const hashed  = await bcrypt.hash(makeStudentPassword(s.phone), 10)
        const existing = await User.findOne({ email })
        if (existing) {
          await User.findByIdAndUpdate(existing._id, { password: hashed, name: s.name, role: 'student', studentId: s._id.toString() })
          if (!s.userId) await Student.findByIdAndUpdate(s._id, { userId: existing._id })
          updated++
        } else {
          const user = await User.create({ name: s.name, email, password: hashed, role: 'student', studentId: s._id.toString() })
          await Student.findByIdAndUpdate(s._id, { userId: user._id })
          created++
        }
      }
      results.studentLogins = { created, updated }
    }

    // 2. Roll numbers (only for students missing rollNo)
    {
      const grades  = await Student.distinct('grade')
      let totalAssigned = 0
      for (const grade of grades) {
        if (!grade) continue
        const noRoll = await Student.find({ grade, rollNo: { $exists: false } }).sort({ name: 1 })
        const last   = await Student.findOne({ grade, rollNo: { $exists: true } }).sort({ rollNo: -1 })
        let next     = (last?.rollNo || 0) + 1
        for (const s of noRoll) { await Student.findByIdAndUpdate(s._id, { rollNo: next }); next++; totalAssigned++ }
      }
      results.rollNumbers = { assigned: totalAssigned }
    }

    // 3. Teacher accounts (only for teachers with email but no userId)
    {
      const teachers = await Teacher.find({ userId: { $exists: false }, email: { $exists: true, $ne: '' } })
      let created = 0
      for (const t of teachers) {
        const email  = t.email.toLowerCase()
        const hashed = await bcrypt.hash(`Evergreen@${new Date().getFullYear()}`, 10)
        const exists = await User.findOne({ email })
        if (exists) {
          await User.findByIdAndUpdate(exists._id, { role: 'teacher', teacherId: t._id.toString() })
          await Teacher.findByIdAndUpdate(t._id, { userId: exists._id })
        } else {
          const user = await User.create({ name: t.name, email, password: hashed, role: 'teacher', teacherId: t._id.toString() })
          await Teacher.findByIdAndUpdate(t._id, { userId: user._id })
        }
        created++
      }
      results.teacherAccounts = { created }
    }

    res.json({
      success: true,
      message: '✅ All migrations completed successfully.',
      results,
      nextSteps: [
        'Teachers without email: Admin → Teachers → Edit → add email + password',
        'Assign classes to teachers: Admin → Teachers → 🏫 Classes button',
        'Create exams: Admin → Exams → Create Exam',
      ],
    })
  } catch (err) { res.status(500).json({ success: false, message: err.message }) }
})

app.get('/api/health', (req, res) => res.json({ status: 'OK', school: 'Evergreen Pacific', time: new Date().toISOString() }))

const PORT = process.env.PORT || 5000
app.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`))
