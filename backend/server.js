const express = require('express');
const cors = require('cors');
const mysql = require('mysql2/promise');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const multer = require('multer');

const app = express();
const uploadDir = path.join(__dirname, 'uploads');
const database = process.env.DB_NAME || 'project1_db';
const imageExtensions = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
};

app.use(cors());
app.use(express.json());
app.use('/uploads', express.static(uploadDir));

const pool = mysql.createPool({
  host: process.env.DB_HOST || 'db',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || 'root123',
  database,
  waitForConnections: true,
  connectionLimit: 10,
});

const uploadImage = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (req, file, callback) => {
      callback(null, `${crypto.randomUUID()}${imageExtensions[file.mimetype]}`);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, callback) => {
    if (!imageExtensions[file.mimetype]) {
      const error = new Error('Upload a JPEG, PNG, GIF, or WebP image');
      error.status = 400;
      callback(error);
      return;
    }
    callback(null, true);
  },
});

async function removeImage(imageUrl) {
  if (!imageUrl || !imageUrl.startsWith('/uploads/')) return;

  try {
    await fs.unlink(path.join(uploadDir, path.basename(imageUrl)));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Could not remove uploaded image:', err);
  }
}

// READ all
app.get('/api/students', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM students ORDER BY id DESC');
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// READ one
app.get('/api/students/:id', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM students WHERE id = ?', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// CREATE
app.post('/api/students', uploadImage.single('image'), async (req, res) => {
  const { name, email, phone } = req.body;
  if (!name || !email) {
    await removeImage(req.file && `/uploads/${req.file.filename}`);
    return res.status(400).json({ error: 'name and email are required' });
  }

  const imageUrl = req.file ? `/uploads/${req.file.filename}` : null;
  try {
    const [result] = await pool.query(
      'INSERT INTO students (name, email, phone, image_url) VALUES (?, ?, ?, ?)',
      [name, email, phone || null, imageUrl]
    );
    res.status(201).json({ id: result.insertId, name, email, phone, image_url: imageUrl });
  } catch (err) {
    await removeImage(imageUrl);
    res.status(500).json({ error: err.message });
  }
});

// UPDATE
app.put('/api/students/:id', uploadImage.single('image'), async (req, res) => {
  const { name, email, phone } = req.body;
  const newImageUrl = req.file ? `/uploads/${req.file.filename}` : null;
  if (!name || !email) {
    await removeImage(newImageUrl);
    return res.status(400).json({ error: 'name and email are required' });
  }

  try {
    const [rows] = await pool.query(
      'SELECT image_url FROM students WHERE id = ?',
      [req.params.id]
    );
    if (rows.length === 0) {
      await removeImage(newImageUrl);
      return res.status(404).json({ error: 'Not found' });
    }

    await pool.query(
      'UPDATE students SET name = ?, email = ?, phone = ?, image_url = COALESCE(?, image_url) WHERE id = ?',
      [name, email, phone || null, newImageUrl, req.params.id]
    );
    if (newImageUrl) await removeImage(rows[0].image_url);
    res.json({
      id: Number(req.params.id),
      name,
      email,
      phone,
      image_url: newImageUrl || rows[0].image_url,
    });
  } catch (err) {
    await removeImage(newImageUrl);
    res.status(500).json({ error: err.message });
  }
});

// DELETE
app.delete('/api/students/:id', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT image_url FROM students WHERE id = ?',
      [req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Not found' });

    const [result] = await pool.query('DELETE FROM students WHERE id = ?', [req.params.id]);
    if (result.affectedRows === 0) return res.status(404).json({ error: 'Not found' });
    await removeImage(rows[0].image_url);
    res.json({ message: 'Deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Wait for MySQL and make sure the table exists
async function initDb(retries = 30) {
  for (let i = 1; i <= retries; i++) {
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS students (
          id INT AUTO_INCREMENT PRIMARY KEY,
          name VARCHAR(100) NOT NULL,
          email VARCHAR(100) NOT NULL,
          phone VARCHAR(20),
          image_url VARCHAR(255),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`);
      const [columns] = await pool.query(
        `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'students' AND COLUMN_NAME = 'image_url'`,
        [database]
      );
      if (columns.length === 0) {
        await pool.query('ALTER TABLE students ADD COLUMN image_url VARCHAR(255)');
      }
      console.log('Database ready');
      return;
    } catch (err) {
      console.log(`DB not ready (${i}/${retries}): ${err.message}`);
      if (i === retries) throw err;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

const PORT = process.env.PORT || 3000;
fs.mkdir(uploadDir, { recursive: true })
  .then(() => initDb())
  .then(() => {
    app.listen(PORT, () => console.log(`Backend running on port ${PORT}`));
  })
  .catch((err) => {
    console.error('Backend initialization failed:', err);
    process.exit(1);
  });

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err instanceof multer.MulterError ? 400 : (err.status || 500);
  if (status >= 500) console.error(err);
  res.status(status).json({
    error: err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
      ? 'Image must be 5 MB or smaller'
      : err.message,
  });
});