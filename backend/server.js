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

// Validate product fields coming from the form
function parseProduct(body) {
  const name = String(body.name ?? '').trim();
  const category = String(body.category ?? '').trim();
  const rawPrice = String(body.price ?? '').trim();
  const price = Number(rawPrice);
  const stock = Number(String(body.stock ?? '0').trim() || 0);

  if (!name) return { error: 'Product name is required' };
  if (rawPrice === '' || !Number.isFinite(price) || price < 0) {
    return { error: 'Price must be a number, 0 or more' };
  }
  if (!Number.isInteger(stock) || stock < 0) {
    return { error: 'Stock must be a whole number, 0 or more' };
  }
  return { value: { name, category: category || null, price: Math.round(price * 100) / 100, stock } };
}

// ---------- PRODUCTS (CRUD) ----------

// READ all
app.get('/api/products', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM products ORDER BY id DESC');
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// READ one
app.get('/api/products/:id', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM products WHERE id = ?', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Product not found' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// CREATE
app.post('/api/products', uploadImage.single('image'), async (req, res) => {
  const imageUrl = req.file ? `/uploads/${req.file.filename}` : null;
  const { value, error } = parseProduct(req.body);
  if (error) {
    await removeImage(imageUrl);
    return res.status(400).json({ error });
  }

  try {
    const [result] = await pool.query(
      'INSERT INTO products (name, category, price, stock, image_url) VALUES (?, ?, ?, ?, ?)',
      [value.name, value.category, value.price, value.stock, imageUrl]
    );
    res.status(201).json({ id: result.insertId, ...value, image_url: imageUrl });
  } catch (err) {
    await removeImage(imageUrl);
    res.status(500).json({ error: err.message });
  }
});

// UPDATE
app.put('/api/products/:id', uploadImage.single('image'), async (req, res) => {
  const newImageUrl = req.file ? `/uploads/${req.file.filename}` : null;
  const { value, error } = parseProduct(req.body);
  if (error) {
    await removeImage(newImageUrl);
    return res.status(400).json({ error });
  }

  try {
    const [rows] = await pool.query('SELECT image_url FROM products WHERE id = ?', [req.params.id]);
    if (rows.length === 0) {
      await removeImage(newImageUrl);
      return res.status(404).json({ error: 'Product not found' });
    }

    await pool.query(
      `UPDATE products
          SET name = ?, category = ?, price = ?, stock = ?, image_url = COALESCE(?, image_url)
        WHERE id = ?`,
      [value.name, value.category, value.price, value.stock, newImageUrl, req.params.id]
    );
    if (newImageUrl) await removeImage(rows[0].image_url);
    res.json({
      id: Number(req.params.id),
      ...value,
      image_url: newImageUrl || rows[0].image_url,
    });
  } catch (err) {
    await removeImage(newImageUrl);
    res.status(500).json({ error: err.message });
  }
});

// DELETE
app.delete('/api/products/:id', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT image_url FROM products WHERE id = ?', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Product not found' });

    await pool.query('DELETE FROM products WHERE id = ?', [req.params.id]);
    await removeImage(rows[0].image_url);
    res.json({ message: 'Deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------- SALES ----------

// SELL a product: reduce stock and record the sale (one transaction)
app.post('/api/products/:id/sell', async (req, res) => {
  const quantity = Number(req.body.quantity ?? 1);
  if (!Number.isInteger(quantity) || quantity < 1) {
    return res.status(400).json({ error: 'Quantity must be a whole number, 1 or more' });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [rows] = await conn.query(
      'SELECT id, name, price, stock FROM products WHERE id = ? FOR UPDATE',
      [req.params.id]
    );
    if (rows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ error: 'Product not found' });
    }

    const product = rows[0];
    if (product.stock < quantity) {
      await conn.rollback();
      return res.status(400).json({ error: `Not enough stock (only ${product.stock} left)` });
    }

    const unitPrice = Number(product.price);
    const total = Math.round(unitPrice * quantity * 100) / 100;

    await conn.query('UPDATE products SET stock = stock - ? WHERE id = ?', [quantity, product.id]);
    const [result] = await conn.query(
      'INSERT INTO sales (product_id, product_name, quantity, unit_price, total) VALUES (?, ?, ?, ?, ?)',
      [product.id, product.name, quantity, unitPrice, total]
    );

    await conn.commit();
    res.status(201).json({
      id: result.insertId,
      product_id: product.id,
      product_name: product.name,
      quantity,
      unit_price: unitPrice,
      total,
      stock_left: product.stock - quantity,
    });
  } catch (err) {
    await conn.rollback();
    res.status(500).json({ error: err.message });
  } finally {
    conn.release();
  }
});

// Sales summary + latest sales
app.get('/api/sales', async (req, res) => {
  try {
    const [[summary]] = await pool.query(
      `SELECT COUNT(*) AS orders,
              COALESCE(SUM(quantity), 0) AS items,
              COALESCE(SUM(total), 0) AS revenue
         FROM sales`
    );
    const [sales] = await pool.query('SELECT * FROM sales ORDER BY id DESC LIMIT 50');
    res.json({ summary, sales });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------- ERRORS ----------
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

// ---------- STARTUP ----------
// Wait for MySQL and make sure the tables exist
async function initDb(retries = 30) {
  for (let i = 1; i <= retries; i++) {
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS products (
          id INT AUTO_INCREMENT PRIMARY KEY,
          name VARCHAR(150) NOT NULL,
          category VARCHAR(80),
          price DECIMAL(10,2) NOT NULL DEFAULT 0,
          stock INT NOT NULL DEFAULT 0,
          image_url VARCHAR(255),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS sales (
          id INT AUTO_INCREMENT PRIMARY KEY,
          product_id INT NULL,
          product_name VARCHAR(150) NOT NULL,
          quantity INT NOT NULL,
          unit_price DECIMAL(10,2) NOT NULL,
          total DECIMAL(12,2) NOT NULL,
          sold_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
        )`);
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
