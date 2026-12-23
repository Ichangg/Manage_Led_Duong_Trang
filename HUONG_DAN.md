# Lab 3.2 – Hướng dẫn hands-on: quản lý đèn LED quảng cáo từ xa

Làm lần lượt từng bước. Mỗi bước có **Checkpoint**: chưa đạt thì chưa đi tiếp, vì lỗi ở tầng dưới sẽ làm tầng trên hỏng theo.

## 0. Bức tranh tổng thể (the big picture)

```
Trình duyệt ──PUT nội dung──►  Server + Database  ◄──GET mỗi 3 giây──  ESP32 (Wokwi) ──► LED Matrix
```

Web và ESP32 không nói chuyện trực tiếp. Cả hai chỉ nói chuyện với server. ESP32 cứ 3 giây hỏi một lần "có gì mới không?", cách này gọi là **polling** (hỏi vòng), nên không cần MQTT broker.

| Thư mục / file | Vai trò |
| --- | --- |
| `server/db.js` | Tạo 3 bảng, nạp dữ liệu demo |
| `server/server.js` | REST API và phân quyền |
| `server/public/` | Giao diện web |
| `server/test.js` | 7 bài kiểm thử tự động |
| `wokwi/` | `sketch.ino`, `diagram.json`, `libraries.txt` |

Tài khoản demo: `admin / admin123`, `userA / 123456` (có LED_001), `userB / 123456` (có LED_002).

## 1. Chạy server trên máy

1. Cài Node.js bản 22.13 trở lên từ nodejs.org. Kiểm tra bằng `node -v`.
2. Mở terminal trong thư mục `server`:

```
npm install
npm test
npm start
```

`npm start` có thể in dòng `ExperimentalWarning: SQLite...`. Đó là cảnh báo, không phải lỗi.

**Checkpoint 1:** `npm test` báo `pass 7`, `fail 0`. Mở http://localhost:3000 và đăng nhập được bằng userA.

## 2. Hiểu database

Mở `db.js` và tìm 3 điểm:

- `password_hash`: lưu **hash** (chuỗi băm một chiều) bằng bcrypt, không lưu mật khẩu gốc.
- `owner_id ... REFERENCES users(id)`: **foreign key** (khóa ngoại), cho biết đèn của ai.
- `last_seen`: lần cuối ESP32 gọi lên. Khác với đề bài, mình không lưu cột Online/Offline: khi mất điện, thiết bị không thể tự báo "tôi offline". Server tính ra từ `last_seen`, quá 15 giây là Offline.

**Checkpoint 2:** bạn trả lời được: xóa một user thì đèn của họ ra sao? (Gợi ý: `ON DELETE CASCADE`.)

## 3. Đóng vai ESP32 bằng curl

Trước khi đụng tới phần cứng, hãy thử API bằng tay. Trên Windows gõ `curl.exe` thay cho `curl`.

```
curl -i -H "X-Device-Key: demo-key-001" http://localhost:3000/api/device/LED_001/content
curl -i -H "X-Device-Key: sai" http://localhost:3000/api/device/LED_001/content
```

**Checkpoint 3:** lệnh đầu trả về `200` kèm JSON, lệnh sau trả về `401`. Tải lại web thấy LED_001 chuyển sang Online trong 15 giây.

## 4. Hiểu phân quyền (phần dễ bị hỏi nhất)

Trong `server.js`, mỗi request đi qua các **middleware** (lớp kiểm tra đứng giữa):

1. `requireLogin` – *Who are you?* Sai thì trả về **401**. Đây là **authentication** (xác thực).
2. `requireAdmin` và `requireBoardOwner` – *Are you allowed to do this?* Sai thì trả về **403**. Đây là **authorization** (phân quyền).

Ẩn nút trên giao diện không phải bảo mật, vì ai cũng gọi thẳng API được. Kiểm tra phải nằm ở server.

Tự chứng minh: đăng nhập userA, bấm F12, mở tab Console rồi dán:

```js
fetch('/api/boards/2/content', {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json',
             Authorization: 'Bearer ' + JSON.parse(sessionStorage.session).token },
  body: JSON.stringify({ message: 'hack', scroll_speed: 5, brightness: 5 })
}).then(async r => console.log(r.status, await r.json()))
```

**Checkpoint 4:** Console in ra `403`. Chụp màn hình này cho báo cáo.

## 5. Đưa server lên Internet

Wokwi miễn phí chạy trên mạng của Wokwi nên không gọi được `localhost` trên máy bạn. Server cần một địa chỉ công khai.

### Cách A – Render (nên dùng để nộp bài)

1. Đẩy thư mục dự án lên một repo GitHub. File `.gitignore` đã loại `node_modules` và database.
2. Vào render.com, tạo **Web Service** mới và nối với repo.
3. Điền:
   - Root Directory: `server` (nếu repo chứa cả thư mục `lab3-led-ads` thì là `lab3-led-ads/server`)
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Instance type: Free
4. Thêm biến môi trường:
   - `JWT_SECRET`: một chuỗi ngẫu nhiên dài. Tạo bằng `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
   - `ADMIN_PASSWORD`: mật khẩu admin của riêng bạn, vì `admin123` ai cũng đoán được
5. Deploy và mở địa chỉ `https://....onrender.com`.

Hai giới hạn của gói miễn phí cần nhớ:

- Không có request trong 15 phút thì server ngủ, lần gọi sau mất khoảng 1 phút để thức dậy. Hãy mở web trước giờ demo.
- File trên server mất khi server ngủ, khởi động lại hoặc deploy lại, nên SQLite trở về dữ liệu demo. Đèn tạo thêm sẽ mất; LED_001 và LED_002 luôn có lại. Muốn giữ lâu dài thì chuyển sang PostgreSQL.

### Cách B – Cloudflare Tunnel (nhanh, để thử)

Cài `cloudflared`, giữ server đang chạy rồi mở terminal khác:

```
cloudflared tunnel --url http://localhost:3000
```

Lệnh in ra một địa chỉ `https://....trycloudflare.com`. Địa chỉ đổi mỗi lần chạy lại.

**Checkpoint 5:** điện thoại dùng 4G mở được địa chỉ đó và đăng nhập được.

## 6. Chạy ESP32 trên Wokwi

1. Mở https://wokwi.com/projects/new/esp32
2. Tab `sketch.ino`: xóa hết, dán nội dung `wokwi/sketch.ino`.
3. Tab `diagram.json`: xóa hết, dán nội dung `wokwi/diagram.json`.
4. Tab **Library Manager**: bấm dấu +, thêm `MD_Parola`, `MD_MAX72XX`, `ArduinoJson`.
5. Trên web, đăng nhập userA, mở **Cấu hình cho ESP32** ở LED_001, copy 3 dòng và dán đè lên 3 dòng đầu `sketch.ino`. Nhớ mở web bằng địa chỉ công khai, không phải localhost.
6. Bấm nút Play màu xanh. Lần đầu biên dịch có thể lâu.

| LED Matrix | ESP32 | Ý nghĩa |
| --- | --- | --- |
| V+ | 5V | Nguồn |
| GND | GND | Đất |
| DIN | 23 | Dữ liệu (MOSI) |
| CS | 5 | Chọn chip |
| CLK | 18 | Xung nhịp (SCK) |

**Checkpoint 6:** Serial Monitor in `[HTTP] 200 -> Xin chao tu quan A`, chữ chạy trên LED, web hiện Online.

### Ba điểm đáng chú ý trong firmware

- **Hai task:** một task gọi mạng, `loop()` chỉ lo hiển thị. Nếu gộp chung, chữ sẽ khựng mỗi lần gọi HTTPS.
- **Queue 1 chỗ:** "hộp thư" để hai task trao đổi dữ liệu an toàn, tránh **race condition** (hai bên cùng đọc và ghi một biến).
- **Bỏ dấu tiếng Việt:** font của LED không có chữ có dấu nên server chuyển "Giảm giá" thành "Giam gia" trước khi gửi.

## 7. Demo toàn trình (end-to-end)

1. Mở 2 tab: tab 1 đăng nhập userA, tab 2 đăng nhập userB. Mỗi tab giữ phiên riêng.
2. Mỗi tab chỉ thấy đèn của mình.
3. userA gửi "Giảm giá 50% hôm nay". Sau vài giây chữ trên Wokwi đổi theo.
4. Chạy đoạn code ở bước 4 để cho thấy A bị chặn với mã 403.
5. Đăng nhập admin: thấy mọi đèn, khóa userB. Tab của userB bị đẩy ra trang đăng nhập.
6. Dừng Wokwi, chờ 15 giây: đèn chuyển Offline.

## 8. Khi gặp lỗi: khoanh vùng theo tầng

| Triệu chứng | Nguyên nhân thường gặp | Cách xử lý |
| --- | --- | --- |
| `No such built-in module: node:sqlite` | Node.js quá cũ | Cài bản 22.13 trở lên |
| `[WiFi] dang ket noi...` lặp mãi | Mạng mô phỏng chậm | Chờ khoảng 20 giây rồi chạy lại |
| `[HTTP] khong ket noi duoc` | Sai địa chỉ hoặc server đang ngủ | Mở địa chỉ đó bằng trình duyệt trước |
| `[HTTP] server tra ve ma loi 401` | Sai mã hoặc khóa thiết bị | Copy lại 3 dòng cấu hình |
| `[HTTP] server tra ve ma loi 404` | Thừa dấu `/` cuối địa chỉ hoặc sai server | Sửa `SERVER_URL` |
| `[JSON] loi` | Server trả HTML thay vì JSON | Thường là trang chờ khi Render thức dậy, đợi 1 phút |
| `Task watchdog got triggered` | Task mạng chạy ở core 0 | Giữ số cuối của `xTaskCreatePinnedToCore` là 1 |

## 9. Câu hỏi bảo vệ dễ gặp

- **Vì sao dùng HTTP polling mà không dùng MQTT?** Đơn giản, chỉ cần một server. Đổi lại có độ trễ tối đa khoảng 3 giây và tốn request kể cả khi không có gì mới. Nhiều thiết bị hoặc cần tức thời thì MQTT hợp hơn.
- **JWT là gì?** Token có chữ ký của server. Client gửi kèm mỗi request, server kiểm tra chữ ký để biết là ai.
- **Vì sao thiết bị cần `device_key`?** Không có khóa thì bất kỳ ai đoán được `LED_001` cũng đọc được nội dung và giả làm thiết bị.
- **Hệ thống còn hạn chế gì?** `setInsecure()` bỏ qua kiểm tra chứng chỉ; chưa giới hạn số lần thử mật khẩu; SQLite trên Render miễn phí không bền.

## 10. Tự nâng cấp để hiểu sâu

1. Dễ: thêm cột `color` cho đèn và hiển thị trên web.
2. Vừa: lưu lịch sử nội dung (bỏ `UNIQUE` ở `board_id`, lấy bản mới nhất).
3. Khó: hẹn giờ hiển thị quảng cáo, hoặc chuyển sang PostgreSQL.

Với mỗi tính năng, đi theo cùng một thứ tự: **bảng dữ liệu → API → thử bằng curl → giao diện → firmware**.
