// Chạy: npm test  - kiểm thử toàn trình (end-to-end) với database tạm trong RAM.
process.env.DB_FILE = ':memory:';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const app = require('./server');

let server, base;
const tok = {};
async function call(method, url, { token, body, headers = {} } = {}) {
  const r = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers },
    body: body && JSON.stringify(body),
  });
  return { status: r.status, data: await r.json() };
}
const login = (username, password) => call('POST', '/api/auth/login', { body: { username, password } });
const device = (code, key) => call('GET', `/api/device/${code}/content`, { headers: { 'X-Device-Key': key } });

before(async () => {
  await new Promise((ok) => { server = app.listen(0, ok); });
  base = `http://localhost:${server.address().port}`;
  for (const [u, p] of [['admin', 'admin123'], ['userA', '123456'], ['userB', '123456']]) tok[u] = (await login(u, p)).data.token;
});
after(() => server.close());

test('chưa đăng nhập hoặc sai mật khẩu -> 401', async () => {
  assert.equal((await call('GET', '/api/boards')).status, 401);
  assert.equal((await login('userA', 'sai')).status, 401);
});

test('A chỉ thấy đèn của A, admin thấy tất cả', async () => {
  const a = (await call('GET', '/api/boards', { token: tok.userA })).data;
  assert.deepEqual(a.map((b) => b.device_code), ['LED_001']);
  assert.equal((await call('GET', '/api/boards', { token: tok.admin })).data.length, 2);
});

test('A không sửa/xóa được đèn của B -> 403', async () => {
  const body = { message: 'hack', scroll_speed: 5, brightness: 5 };
  assert.equal((await call('PUT', '/api/boards/2/content', { token: tok.userA, body })).status, 403);
  assert.equal((await call('DELETE', '/api/boards/2', { token: tok.userA })).status, 403);
  assert.equal((await device('LED_002', 'demo-key-002')).data.message, 'Giam gia 50% tai B');
});

test('A đổi chữ -> ESP32 nhận chữ mới đã bỏ dấu, đèn thành Online', async () => {
  assert.equal((await call('GET', '/api/boards', { token: tok.userA })).data[0].online, false);
  const body = { message: 'Đồ uống giảm 30%', scroll_speed: 9, brightness: 12 };
  assert.equal((await call('PUT', '/api/boards/1/content', { token: tok.userA, body })).status, 200);
  assert.deepEqual((await device('LED_001', 'demo-key-001')).data, { message: 'Do uong giam 30%', scroll_speed: 9, brightness: 12 });
  assert.equal((await call('GET', '/api/boards', { token: tok.userA })).data[0].online, true);
});

test('thiết bị sai khóa -> 401', async () => {
  assert.equal((await device('LED_001', 'sai')).status, 401);
});

test('dữ liệu sai bị từ chối', async () => {
  const put = (body) => call('PUT', '/api/boards/1/content', { token: tok.userA, body });
  assert.equal((await put({ message: '', scroll_speed: 5, brightness: 5 })).status, 400);
  assert.equal((await put({ message: 'x', scroll_speed: 99, brightness: 5 })).status, 400);
  assert.equal((await call('POST', '/api/boards', { token: tok.userA, body: { device_code: 'led_002', name: 'x' } })).status, 409);
});

test('user thường không vào được API admin; khóa user có hiệu lực ngay', async () => {
  assert.equal((await call('GET', '/api/users', { token: tok.userA })).status, 403);
  assert.equal((await call('POST', '/api/auth/register', { body: { username: 'userC', password: 'abcdef' } })).status, 201);
  const c = (await login('userC', 'abcdef')).data;
  assert.equal(c.user.role, 'user');
  const url = `/api/users/${c.user.id}`;
  assert.equal((await call('PATCH', url, { token: tok.admin, body: { locked: true } })).status, 200);
  assert.equal((await call('GET', '/api/boards', { token: c.token })).status, 401);
  assert.equal((await login('userC', 'abcdef')).status, 403);
  assert.equal((await call('DELETE', url, { token: tok.admin })).status, 200);
  assert.equal((await call('DELETE', '/api/users/1', { token: tok.admin })).status, 400);
});
