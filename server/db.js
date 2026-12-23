// db.js - Tầng dữ liệu: tạo 3 bảng và nạp dữ liệu demo.
// Dùng SQLite có sẵn trong Node.js (>= 22.13) nên không phải cài MySQL.
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');

const db = new DatabaseSync(process.env.DB_FILE || 'lab3.db');

// SQLite mặc định KHÔNG kiểm tra khóa ngoại, phải bật bằng tay.
db.exec('PRAGMA foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
    locked        INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS led_boards (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    device_code TEXT NOT NULL UNIQUE,
    device_key  TEXT NOT NULL,              -- "mật khẩu" riêng của thiết bị
    name        TEXT NOT NULL,
    owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_seen   INTEGER                     -- lần cuối ESP32 gọi lên (ms)
  );

  CREATE TABLE IF NOT EXISTS ad_contents (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    board_id     INTEGER NOT NULL UNIQUE REFERENCES led_boards(id) ON DELETE CASCADE,
    message      TEXT NOT NULL,
    scroll_speed INTEGER NOT NULL DEFAULT 6,  -- 1 (chậm) .. 10 (nhanh)
    brightness   INTEGER NOT NULL DEFAULT 5,  -- 0 .. 15
    updated_at   INTEGER NOT NULL
  );
`);

function createBoard({ deviceCode, deviceKey, name, ownerId, message }) {
  const { lastInsertRowid } = db
    .prepare('INSERT INTO led_boards (device_code, device_key, name, owner_id) VALUES (?,?,?,?)')
    .run(deviceCode, deviceKey, name, ownerId);
  db.prepare('INSERT INTO ad_contents (board_id, message, updated_at) VALUES (?,?,?)')
    .run(lastInsertRowid, message, Date.now());
  return Number(lastInsertRowid);
}

// Dữ liệu demo, chỉ nạp khi bảng users còn trống.
if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0) {
  const addUser = (username, password, role) =>
    Number(db.prepare('INSERT INTO users (username, password_hash, role) VALUES (?,?,?)')
      .run(username, bcrypt.hashSync(password, 10), role).lastInsertRowid);

  addUser('admin', process.env.ADMIN_PASSWORD || 'admin123', 'admin');
  const a = addUser('userA', '123456', 'user');
  const b = addUser('userB', '123456', 'user');
  createBoard({ deviceCode: 'LED_001', deviceKey: 'demo-key-001', name: 'Quán cà phê A', ownerId: a, message: 'Xin chào từ quán A' });
  createBoard({ deviceCode: 'LED_002', deviceKey: 'demo-key-002', name: 'Cửa hàng B', ownerId: b, message: 'Giảm giá 50% tại B' });
}

module.exports = { db, createBoard };
