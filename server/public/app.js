// app.js - Giao diện. Luồng: đọc form -> gọi API -> vẽ lại màn hình.
const $ = (id) => document.getElementById(id);

// sessionStorage tách riêng theo từng tab => mở 2 tab đăng nhập 2 user khác nhau được.
let session = JSON.parse(sessionStorage.getItem('session') || 'null');

function toast(msg, isError = false) {
  $('toast').textContent = msg;
  $('toast').className = isError ? 'err' : '';
  $('toast').hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { $('toast').hidden = true; }, 3000);
}

async function api(method, url, body) {
  const res = await fetch('/api' + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(session && { Authorization: 'Bearer ' + session.token }) },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session) setSession(null); // hết hạn hoặc bị khóa
  if (!res.ok) throw new Error(data.error || 'Lỗi ' + res.status);
  return data;
}

// Chạy một thao tác, báo kết quả, rồi tải lại dữ liệu.
async function run(action, okMsg) {
  try {
    await action();
    if (okMsg) toast(okMsg);
    await refresh();
  } catch (e) { toast(e.message, true); }
}

function setSession(s) {
  session = s;
  if (s) sessionStorage.setItem('session', JSON.stringify(s)); else sessionStorage.removeItem('session');
  $('authView').hidden = Boolean(s);
  $('appView').hidden = !s;
  $('boards').replaceChildren();
  $('users').replaceChildren();
  if (s) {
    $('who').textContent = `${s.user.username} (${s.user.role})`;
    $('adminView').hidden = s.user.role !== 'admin';
  }
}

// ---------- Đăng nhập / đăng ký ----------
$('authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.target));
  try {
    if (e.submitter?.value === 'register') await api('POST', '/auth/register', body);
    setSession(await api('POST', '/auth/login', body));
    e.target.reset();
    refresh();
  } catch (err) { toast(err.message, true); }
});
$('logout').addEventListener('click', () => setSession(null));

// ---------- Danh sách đèn ----------
function createCard(b) {
  const el = $('boardTpl').content.firstElementChild.cloneNode(true);
  el.dataset.id = b.id;
  const form = el.querySelector('form');
  form.message.value = b.message;
  form.scroll_speed.value = b.scroll_speed;
  form.brightness.value = b.brightness;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    run(() => api('PUT', `/boards/${b.id}/content`, {
      message: form.message.value,
      scroll_speed: Number(form.scroll_speed.value),
      brightness: Number(form.brightness.value),
    }), 'Đã lưu. Đèn sẽ đổi chữ ở lần hỏi kế tiếp.');
  });
  el.querySelector('.del').addEventListener('click', () => {
    if (confirm(`Xóa đèn ${b.device_code}?`)) run(() => api('DELETE', `/boards/${b.id}`), 'Đã xóa đèn');
  });
  return el;
}

function drawBoards(boards) {
  const box = $('boards');
  const old = new Map([...box.children].map((el) => [el.dataset.id, el]));
  // Giữ lại thẻ cũ để không xóa mất chữ người dùng đang gõ dở.
  const cards = boards.map((b) => {
    const el = old.get(String(b.id)) || createCard(b);
    old.delete(String(b.id));
    // Luôn dùng textContent (không dùng innerHTML) để chống XSS.
    el.querySelector('h3').textContent = b.name;
    el.querySelector('.meta').textContent = `${b.device_code} · chủ: ${b.owner} · sửa lúc ${new Date(b.updated_at).toLocaleString('vi-VN')}`;
    el.querySelector('.led').textContent = b.display;
    const st = el.querySelector('.status');
    st.textContent = b.online ? '● Online' : '○ Offline';
    st.classList.toggle('on', b.online);
    el.querySelector('pre').textContent =
      `const char* SERVER_URL  = "${location.origin}";\nconst char* DEVICE_CODE = "${b.device_code}";\nconst char* DEVICE_KEY  = "${b.device_key}";`;
    if (!el.isConnected) box.append(el);
    return el;
  });
  old.forEach((el) => el.remove());
  if (!cards.length) box.textContent = 'Chưa có đèn nào. Thêm đèn đầu tiên bên dưới.';
  else [...box.childNodes].forEach((n) => { if (n.nodeType === 3) n.remove(); });
}

$('addBoard').addEventListener('submit', (e) => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.target));
  run(async () => { await api('POST', '/boards', body); e.target.reset(); }, 'Đã thêm đèn');
});

// ---------- Admin ----------
function drawUsers(users) {
  $('users').replaceChildren(...users.map((u) => {
    const tr = document.createElement('tr');
    for (const v of [u.username, u.role, u.boards, u.locked ? 'Bị khóa' : 'Hoạt động']) tr.insertCell().textContent = v;
    const cell = tr.insertCell();
    if (u.id !== session.user.id) {
      const btn = (label, fn) => {
        const x = document.createElement('button');
        x.textContent = label;
        x.addEventListener('click', fn);
        cell.append(x);
      };
      btn(u.locked ? 'Mở khóa' : 'Khóa', () => run(() => api('PATCH', `/users/${u.id}`, { locked: !u.locked }), 'Đã cập nhật'));
      btn(u.role === 'admin' ? 'Hạ xuống user' : 'Cấp quyền admin', () =>
        run(() => api('PATCH', `/users/${u.id}`, { role: u.role === 'admin' ? 'user' : 'admin' }), 'Đã cập nhật'));
      btn('Xóa', () => {
        if (confirm(`Xóa ${u.username} và toàn bộ đèn của họ?`)) run(() => api('DELETE', `/users/${u.id}`), 'Đã xóa');
      });
    }
    return tr;
  }));
}

async function refresh() {
  if (!session) return;
  const token = session.token;
  const isAdmin = session.user.role === 'admin';
  const [boards, users] = await Promise.all([api('GET', '/boards'), isAdmin ? api('GET', '/users') : null]);
  if (session?.token !== token) return; // đã đăng xuất trong lúc chờ
  drawBoards(boards);
  if (users) drawUsers(users);
}

setSession(session);
refresh().catch((e) => toast(e.message, true));
setInterval(() => refresh().catch(() => {}), 3000); // cập nhật Online/Offline
