#include "ScentNetwork.h"

#include <CaptivePortalSettings.h>   // https://github.com/ksasao/CaptivePortalSettings
#include <ESPmDNS.h>
#include <WiFi.h>

// Page of the viewer that is opened from http://<device>/
#ifndef SCENT_VIEWER_URL
#define SCENT_VIEWER_URL "https://ksasao.github.io/Scent/viewer/"
#endif

#define SETTINGS_BUTTON_PIN 39          // front button of M5Atom
#define WIFI_RETRY_MS 20000UL           // start over if the router was not found
#define WS_CLEANUP_MS 1000UL
#define WS_KEEPALIVE_S 10

static CaptivePortalSettings portal("scent");
static AsyncWebSocket ws("/ws");

static String deviceId;                 // last 3 bytes of the MAC address (hex)
static String deviceName;
static String hostName;
static char sensorId[9] = "";           // written by loop(), read by the web server task
static bool wifiEnabled = false;
static bool wasConnected = false;
static bool mdnsStarted = false;
static uint32_t lastWifiAttemptMs = 0;
static uint32_t lastCleanupMs = 0;

// The viewer is opened through this page because a page on https:// cannot connect to
// ws:// in Safari and Firefox. A page that comes from the device itself (http://) can.
static const char VIEWER_LOADER[] PROGMEM = R"HTML(<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Scent</title></head>
<body><p id="msg">ビューアを読み込んでいます…</p><script>
(function(){
  var base = ")HTML" SCENT_VIEWER_URL R"HTML(";
  window.SCENT_DEVICE_HOST = location.host;
  fetch(base, {cache: "no-cache"}).then(function(r){
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.text();
  }).then(function(html){
    html = html.replace("<head>", '<head><base href="' + base + '">');
    document.open(); document.write(html); document.close();
  }).catch(function(e){
    document.getElementById("msg").textContent =
      "ビューアを読み込めませんでした。インターネット接続を確認してください。(" + e.message + ")";
  });
})();
</script></body></html>)HTML";

// Keep only the characters allowed in a host name
static String toHostName(String s)
{
  String out;
  s.toLowerCase();
  if (s.endsWith(".local")) s.remove(s.length() - 6);
  for (size_t i = 0; i < s.length() && out.length() < 32; i++)
  {
    const char c = s[i];
    if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) out += c;
    else if (out.length() > 0 && !out.endsWith("-")) out += '-';
  }
  while (out.endsWith("-")) out.remove(out.length() - 1);
  return out;
}

static String wifiLine()
{
  if (!wifiEnabled) return "WIFI,disabled,,";
  if (WiFi.status() != WL_CONNECTED) return "WIFI,connecting,,";
  return "WIFI,connected," + WiFi.localIP().toString() + "," + hostName + ".local";
}

static void onWsEvent(AsyncWebSocket *, AsyncWebSocketClient *client, AwsEventType type,
                      void *arg, uint8_t *data, size_t len)
{
  if (type == WS_EVT_CONNECT)
  {
    client->keepAlivePeriod(WS_KEEPALIVE_S);
    client->text("NAME," + deviceName);
    if (sensorId[0]) client->text(String("ID,") + sensorId);
    return;
  }
  if (type != WS_EVT_DATA) return;

  // Only short text commands in one frame are accepted
  const AwsFrameInfo *info = (const AwsFrameInfo *)arg;
  if (!info->final || info->index != 0 || info->len != len || info->opcode != WS_TEXT || len > 16) return;
  String cmd;
  for (size_t i = 0; i < len; i++) cmd += (char)data[i];
  cmd.trim();
  if (cmd == "id" && sensorId[0]) client->text(String("ID,") + sensorId);
  else if (cmd == "name") client->text("NAME," + deviceName);
}

static void connectWifi()
{
  lastWifiAttemptMs = millis();
  WiFi.begin(portal.getString("ssid").c_str(), portal.getString("pass").c_str());
}

bool networkBegin()
{
  const uint64_t mac = ESP.getEfuseMac();
  char id[7];
  snprintf(id, sizeof(id), "%02X%02X%02X",
           (uint8_t)(mac >> 24), (uint8_t)(mac >> 32), (uint8_t)(mac >> 40));
  deviceId = id;
  const String apName = "scent-setup-" + deviceId;
  const String defaultName = "Scent " + deviceId;
  const String defaultHost = toHostName("scent-" + deviceId);

  portal.setAccessPoint(apName.c_str());
  portal.setPageTitle("匂いセンサ 設定");
  portal.setLabels("保存して再起動", "保存せずに終了",
                   "保存しました。再起動して Wi-Fi に接続します。"
                   "PC やスマートフォンを同じ Wi-Fi に戻し、http://(ホスト名).local/ を開いてください。",
                   "保存せずに再起動します。");
  portal.addHeading("Wi-Fi (2.4GHz)");
  portal.addText("ssid", "SSID (空欄にすると Wi-Fi を使いません)", "", 32);
  portal.addPassword("pass", "パスワード", 63);
  portal.addHeading("デバイス");
  portal.addText("name", "表示名", defaultName.c_str(), 40);
  portal.addText("host", "ホスト名 (英数字とハイフン。台ごとに別の名前)", defaultHost.c_str(), 32);
  portal.addNumber("led", "LED の明るさ (0-100、0 で消灯)", 8, 0, 100);
  portal.setButton(SETTINGS_BUTTON_PIN);
  if (portal.begin()) return true;

  deviceName = portal.getString("name");
  if (deviceName.length() == 0) deviceName = defaultName;
  hostName = toHostName(portal.getString("host"));
  if (hostName.length() == 0) hostName = defaultHost;

  wifiEnabled = portal.getString("ssid").length() > 0;
  if (!wifiEnabled)
  {
    Serial.println("INFO,Wi-Fi is not configured. Hold the button for 1.5s and release it to open the settings.");
    return false;
  }

  WiFi.persistent(false);
  WiFi.setHostname(hostName.c_str());
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);                 // keep the latency low
  WiFi.setAutoReconnect(true);
  connectWifi();

  ws.onEvent(onWsEvent);
  portal.server().addHandler(&ws);
  portal.server().on("/", HTTP_GET, [](AsyncWebServerRequest *req) {
    req->send(200, "text/html; charset=utf-8", VIEWER_LOADER);
  });
  portal.server().onNotFound([](AsyncWebServerRequest *req) { req->send(404, "text/plain", "Not found"); });
  portal.server().begin();
  return false;
}

bool networkLoop()
{
  portal.loop();
  if (portal.isSettingsMode()) return true;
  if (!wifiEnabled) return false;

  const uint32_t now = millis();
  const bool connected = WiFi.status() == WL_CONNECTED;
  if (connected && !wasConnected)
  {
    if (!mdnsStarted)
    {
      mdnsStarted = MDNS.begin(hostName.c_str());
      if (mdnsStarted) MDNS.addService("http", "tcp", 80);
    }
    Serial.println(wifiLine());
  }
  else if (!connected && wasConnected)
  {
    Serial.println("WARN,Wi-Fi disconnected");
    lastWifiAttemptMs = now;
  }
  else if (!connected && now - lastWifiAttemptMs >= WIFI_RETRY_MS)
  {
    Serial.println("WARN,Wi-Fi connection failed. Retrying...");
    WiFi.disconnect();
    connectWifi();
  }
  wasConnected = connected;

  if (now - lastCleanupMs >= WS_CLEANUP_MS)
  {
    lastCleanupMs = now;
    ws.cleanupClients();
  }
  return false;
}

bool networkConnected() { return wasConnected; }

void publishLine(const String &line)
{
  Serial.println(line);
  if (wasConnected && ws.count() > 0) ws.textAll(line);
}

void networkSetSensorId(const char *id)
{
  if (strcmp(sensorId, id) == 0) return;
  strlcpy(sensorId, id, sizeof(sensorId));
  if (wasConnected && ws.count() > 0) ws.textAll(String("ID,") + sensorId);
}

bool networkHandleCommand(const String &cmd)
{
  if (cmd == "wifi") Serial.println(wifiLine());
  else if (cmd == "setup") portal.rebootIntoSettingsMode();   // does not return
  else return false;
  return true;
}

uint8_t ledBrightness() { return (uint8_t)portal.getInt("led"); }
