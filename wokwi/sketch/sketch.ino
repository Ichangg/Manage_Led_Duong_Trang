// Lab 3.2 - ESP32 + LED Matrix MAX7219: hỏi server mỗi 3 giây (HTTP polling) và chạy chữ.
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <SPI.h>
#include <MD_Parola.h>
#include <MD_MAX72xx.h>

// ====== SỬA 3 DÒNG NÀY (copy từ mục "Cấu hình cho ESP32" trên web) ======
const char* SERVER_URL  = "https://TEN-APP-CUA-BAN.onrender.com";  // không có dấu / ở cuối
const char* DEVICE_CODE = "LED_001";
const char* DEVICE_KEY  = "demo-key-001";
// =========================================================================

const char* WIFI_SSID = "Wokwi-GUEST";
const char* WIFI_PASS = "";
const uint32_t POLL_MS = 3000;

// MAX7219: DIN = 23 (MOSI), CLK = 18 (SCK), CS = 5; 4 module nối tiếp
const uint8_t CS_PIN = 5;
const uint8_t NUM_MODULES = 4;
MD_Parola led(MD_MAX72XX::PAROLA_HW, CS_PIN, NUM_MODULES);

struct Content {
  char message[128];
  int speed;       // 1..10
  int brightness;  // 0..15
};

// Hộp thư 1 chỗ: task mạng bỏ nội dung vào, loop() lấy ra để hiển thị.
QueueHandle_t mailbox;

// --- Task mạng ---
// Gọi HTTPS có thể mất vài giây; tách riêng để chữ không bị khựng khi đang chạy.
void networkTask(void*) {
  WiFiClient plain;
  WiFiClientSecure secure;
  secure.setInsecure();  // chỉ dùng cho lab: bỏ qua kiểm tra chứng chỉ của server

  const String url = String(SERVER_URL) + "/api/device/" + DEVICE_CODE + "/content";
  const bool isHttps = url.startsWith("https");
  HTTPClient http;
  http.setReuse(true);  // giữ kết nối, đỡ phải bắt tay TLS lại mỗi 3 giây

  for (;;) {
    if (WiFi.status() == WL_CONNECTED) {
      if (isHttps) http.begin(secure, url); else http.begin(plain, url);
      http.setConnectTimeout(15000);
      http.setTimeout(15000);
      http.addHeader("X-Device-Key", DEVICE_KEY);

      const int code = http.GET();
      if (code == 200) {
        JsonDocument doc;
        const DeserializationError err = deserializeJson(doc, http.getString());
        if (!err) {
          Content c = {};
          strlcpy(c.message, doc["message"] | "", sizeof(c.message));
          c.speed = constrain(doc["scroll_speed"] | 6, 1, 10);
          c.brightness = constrain(doc["brightness"] | 5, 0, 15);
          xQueueOverwrite(mailbox, &c);
          Serial.printf("[HTTP] 200 -> %s\n", c.message);
        } else {
          Serial.printf("[JSON] loi: %s\n", err.c_str());
        }
      } else if (code < 0) {
        Serial.printf("[HTTP] khong ket noi duoc: %s\n", http.errorToString(code).c_str());
      } else {
        Serial.printf("[HTTP] server tra ve ma loi %d\n", code);
      }
      http.end();
    } else {
      Serial.println("[WiFi] dang ket noi...");
    }
    vTaskDelay(pdMS_TO_TICKS(POLL_MS));
  }
}

Content current = {"Dang ket noi...", 6, 5};

void showCurrent() {
  led.setIntensity(current.brightness);
  led.displayClear();
  // speed 10 -> 10 ms/bước (nhanh), speed 1 -> 100 ms/bước (chậm)
  led.displayText(current.message, PA_LEFT, 110 - current.speed * 10, 0, PA_SCROLL_LEFT, PA_SCROLL_LEFT);
}

void setup() {
  Serial.begin(115200);
  led.begin();
  showCurrent();

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS, 6);  // kênh 6: Wokwi kết nối nhanh hơn

  mailbox = xQueueCreate(1, sizeof(Content));

  // Hai task cùng ở core 1, loop() ưu tiên cao hơn (2 > 1) nên chữ luôn chạy mượt.
  // KHÔNG đặt task mạng ở core 0: tính toán TLS chiếm CPU lâu sẽ làm watchdog reset ESP32.
  vTaskPrioritySet(nullptr, 2);
  xTaskCreatePinnedToCore(networkTask, "network", 12288, nullptr, 1, nullptr, 1);
}

// --- loop() chỉ lo hiển thị ---
void loop() {
  Content incoming;
  if (xQueueReceive(mailbox, &incoming, 0) == pdTRUE) {
    const bool changed = strcmp(incoming.message, current.message) != 0 ||
                         incoming.speed != current.speed ||
                         incoming.brightness != current.brightness;
    if (changed) {  // chỉ chạy lại từ đầu khi nội dung thật sự đổi
      current = incoming;
      showCurrent();
    }
  }
  if (led.displayAnimate()) led.displayReset();  // chạy hết chữ thì lặp lại
  delay(1);  // nhường CPU cho task mạng
}
