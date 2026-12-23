// server.js - REST API + phục vụ giao diện web.
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { db, createBoard } = require('./db');

// Không đặt JWT_SECRET thì tạo ngẫu nhiên: vẫn chạy, nhưng restart là phải đăng nhập lại.
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const ONLINE_MS = 15_000; // quá 15 giây không thấy ESP32 gọi lên => Offline

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ---------- Hàm phụ ----------
const fail = (res, status, error) => res.status(status).json({ error });
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const intIn = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

// Font của LED Matrix chỉ có ký tự ASCII => bỏ dấu tiếng Việt trước khi gửi xuống ESP32.
function toAscii(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .replace(/[^\x20-\x7e]/g, '?');
}

// ---------- Middleware phân quyền ----------
// 1) requireLogin: bạn là ai? (authentication -> 401)
function requireLogin(req, res, next) {
  const token = (req.get('Authorization') || '').replace(/^Bearer /, '');
  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return fail(res, 401, 'Bạn cần đăng nhập');
  }
  // Đọc lại DB mỗi lần để việc khóa/xóa/đổi quyền có hiệu lực ngay.
  const user = db.prepare('SELECT id, username, role, locked FROM users WHERE id = ?').get(payload.sub);
  if (!user || user.locked) return fail(res, 401, 'Tài khoản đã bị khóa hoặc không tồn tại');
  req.user = user;
  next();
}

// 2) requireAdmin: bạn được làm gì? (authorization -> 403)
function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') return fail(res, 403, 'Chỉ Admin mới được dùng chức năng này');
  next();
}

// 3) requireBoardOwner: đèn này có phải của bạn không?
function requireBoardOwner(req, res, next) {
  const board = db.prepare('SELECT * FROM led_boards WHERE id = ?').get(Number(req.params.id));
  if (!board) return fail(res, 404, 'Không tìm thấy đèn');
  if (board.owner_id !== req.user.id && req.user.role !== 'admin') {
    return fail(res, 403, 'Đèn này không thuộc quyền quản lý của bạn');
  }
  req.board = board;
  next();
}

// ---------- Đăng ký / đăng nhập ----------
app.post('/api/auth/register', async (req, res) => {
  const username = text(req.body?.username);
  const password = req.body?.password;
  if (!/^\w{3,30}$/.test(username)) return fail(res, 400, 'Tên đăng nhập gồm 3-30 chữ cái không dấu, số hoặc _');
  if (typeof password !== 'string' || password.length < 6) return fail(res, 400, 'Mật khẩu tối thiểu 6 ký tự');
  if (Buffer.byteLength(password) > 72) return fail(res, 400, 'Mật khẩu quá dài');
  const hash = await bcrypt.hash(password, 10);
  try {
    db.prepare('INSERT INTO users (username, password_hash) VALUES (?,?)').run(username, hash);
  } catch (e) {
    if (/UNIQUE/.test(e.message)) return fail(res, 409, 'Tên đăng nhập đã tồn tại');
    throw e;
  }
  res.status(201).json({ message: 'Đăng ký thành công' });
});

app.post('/api/auth/login', async (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(text(req.body?.username));
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return fail(res, 401, 'Sai tên đăng nhập hoặc mật khẩu');
  }
  if (user.locked) return fail(res, 403, 'Tài khoản đã bị khóa');
  const token = jwt.sign({ sub: String(user.id) }, JWT_SECRET, { expiresIn: '8h' });
  res.json({ token, user: { id: user.id, username: user.username, role: user.role } });
});

// ---------- Admin: quản lý người dùng ----------
app.get('/api/users', requireLogin, requireAdmin, (req, res) => {
  res.json(db.prepare(`
    SELECT u.id, u.username, u.role, u.locked, COUNT(b.id) AS boards
    FROM users u LEFT JOIN led_boards b ON b.owner_id = u.id
    GROUP BY u.id ORDER BY u.id`).all());
});

// Chặn admin tự khóa/xóa chính mình (nếu không sẽ mất quyền quản trị).
function requireOtherUser(req, res, next) {
  const target = db.prepare('SELECT id, role, locked FROM users WHERE id = ?').get(Number(req.params.id));
  if (!target) return fail(res, 404, 'Không tìm thấy người dùng');
  if (target.id === req.user.id) return fail(res, 400, 'Không thể thao tác trên chính tài khoản của bạn');
  req.target = target;
  next();
}

app.patch('/api/users/:id', requireLogin, requireAdmin, requireOtherUser, (req, res) => {
  const { role = req.target.role, locked = Boolean(req.target.locked) } = req.body ?? {};
  if (!['admin', 'user'].includes(role) || typeof locked !== 'boolean') return fail(res, 400, 'Dữ liệu không hợp lệ');
  db.prepare('UPDATE users SET role = ?, locked = ? WHERE id = ?').run(role, locked ? 1 : 0, req.target.id);
  res.json({ message: 'Đã cập nhật' });
});

app.delete('/api/users/:id', requireLogin, requireAdmin, requireOtherUser, (req, res) => {
  db.prepare('DELETE FROM users WHERE id = ?').run(req.target.id); // đèn của user bị xóa theo (CASCADE)
  res.json({ message: 'Đã xóa' });
});

// ---------- Quản lý đèn LED ----------
app.get('/api/boards', requireLogin, (req, res) => {
  // User thường: chỉ thấy đèn của mình. Admin: thấy tất cả.
  const rows = db.prepare(`
    SELECT b.id, b.device_code, b.device_key, b.name, b.last_seen, u.username AS owner,
           c.message, c.scroll_speed, c.brightness, c.updated_at
    FROM led_boards b
    JOIN users u ON u.id = b.owner_id
    JOIN ad_contents c ON c.board_id = b.id
    WHERE b.owner_id = ? OR ? = 'admin'
    ORDER BY b.id`).all(req.user.id, req.user.role);
  res.json(rows.map((r) => ({
    ...r,
    display: toAscii(r.message),
    online: r.last_seen !== null && Date.now() - r.last_seen < ONLINE_MS,
  })));
});

app.post('/api/boards', requireLogin, (req, res) => {
  const deviceCode = text(req.body?.device_code).toUpperCase();
  const name = text(req.body?.name);
  if (!/^[A-Z0-9_]{3,20}$/.test(deviceCode)) return fail(res, 400, 'Mã thiết bị gồm 3-20 ký tự A-Z, 0-9, _');
  if (!name || name.length > 50) return fail(res, 400, 'Tên biển cần 1-50 ký tự');
  const deviceKey = crypto.randomBytes(8).toString('hex');
  try {
    const id = createBoard({ deviceCode, deviceKey, name, ownerId: req.user.id, message: 'Xin chào' });
    res.status(201).json({ id, device_code: deviceCode, device_key: deviceKey });
  } catch (e) {
    if (/UNIQUE/.test(e.message)) return fail(res, 409, 'Mã thiết bị đã được đăng ký');
    throw e;
  }
});

app.delete('/api/boards/:id', requireLogin, requireBoardOwner, (req, res) => {
  db.prepare('DELETE FROM led_boards WHERE id = ?').run(req.board.id);
  res.json({ message: 'Đã xóa đèn' });
});

app.put('/api/boards/:id/content', requireLogin, requireBoardOwner, (req, res) => {
  const message = text(req.body?.message);
  const { scroll_speed: speed, brightness } = req.body ?? {};
  if (!message || message.length > 120) return fail(res, 400, 'Nội dung cần 1-120 ký tự');
  if (!intIn(speed, 1, 10)) return fail(res, 400, 'Tốc độ phải từ 1 đến 10');
  if (!intIn(brightness, 0, 15)) return fail(res, 400, 'Độ sáng phải từ 0 đến 15');
  db.prepare('UPDATE ad_contents SET message=?, scroll_speed=?, brightness=?, updated_at=? WHERE board_id=?')
    .run(message, speed, brightness, Date.now(), req.board.id);
  res.json({ message: 'Đã cập nhật nội dung' });
});

// ---------- API dành riêng cho ESP32 ----------
app.get('/api/device/:code/content', (req, res) => {
  const board = db.prepare(`
    SELECT b.id, b.device_key, c.message, c.scroll_speed, c.brightness
    FROM led_boards b JOIN ad_contents c ON c.board_id = b.id
    WHERE b.device_code = ?`).get(req.params.code);
  // Cùng một lỗi cho "sai mã" và "sai khóa" để người lạ không dò được mã nào tồn tại.
  if (!board || req.get('X-Device-Key') !== board.device_key) return fail(res, 401, 'Sai mã hoặc khóa thiết bị');
  db.prepare('UPDATE led_boards SET last_seen = ? WHERE id = ?').run(Date.now(), board.id);
  res.json({ message: toAscii(board.message), scroll_speed: board.scroll_speed, brightness: board.brightness });
});

// ---------- Lỗi chung ----------
app.use('/api', (req, res) => fail(res, 404, 'API không tồn tại'));
app.use((err, req, res, next) => {
  if (err.status >= 400 && err.status < 500) return fail(res, err.status, 'Yêu cầu không hợp lệ');
  console.error(err);
  fail(res, 500, 'Lỗi máy chủ');
});

if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log(`Server đang chạy: http://localhost:${port}`));
}
module.exports = app;
