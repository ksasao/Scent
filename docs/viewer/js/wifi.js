// ===== WiFi devices (WebSocket) =====
// Each device runs a WebSocket server at ws://<address>/ws and sends the same lines as
// the serial port. Any number of devices can be connected at the same time.

const WIFI_DEVICES_STORAGE_KEY = "scent.wifi.devices.v1";
const WIFI_CONNECT_TIMEOUT_MS = 10000;
const WIFI_PROMPT_TIMEOUT_MS = 60000;   // while the browser asks for the permission
const WIFI_SILENCE_TIMEOUT_MS = 20000;  // the longest interval between lines is about 5s
const WIFI_RETRY_MIN_MS = 3000;
const WIFI_RETRY_MAX_MS = 15000;

const wifiDevices = [];

// "http://Scent-AB12/" -> "scent-ab12.local". Returns null if it is not an address.
function normalizeWifiAddress(text) {
    let address = String(text || "").trim().replace(/^(wss?|https?):\/\//i, "").replace(/[/?#].*$/, "");
    if (!address || /[\s@\\]/.test(address)) return null;
    try {
        const url = new URL(`http://${address}/`);
        if (!url.hostname.includes(".") && !url.hostname.startsWith("[") && url.hostname !== "localhost") {
            url.hostname = `${url.hostname}.local`;
        }
        return url.host;
    } catch (err) {
        return null;
    }
}

function getWifiDeviceLabel(device) {
    return device.name || device.address;
}

function getOpenWifiDevices() {
    return wifiDevices.filter((device) => device.status === "connected");
}

function getRecordableWifiDevices() {
    return getOpenWifiDevices().filter((device) => device.sensorId !== "-");
}

function saveWifiDevices() {
    try {
        localStorage.setItem(WIFI_DEVICES_STORAGE_KEY, JSON.stringify(
            wifiDevices.map(({ address, name, enabled }) => ({ address, name, enabled }))
        ));
    } catch (err) {
        console.warn("Failed to save WiFi devices", err);
    }
}

function loadWifiDevices() {
    try {
        const parsed = JSON.parse(localStorage.getItem(WIFI_DEVICES_STORAGE_KEY) || "[]");
        return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
        console.warn("Failed to load WiFi devices", err);
        return [];
    }
}

// Chrome lets an https:// page connect to a device in the local network after the user
// allows it. The request must follow a click, so the state is checked at page load.
async function getLocalNetworkPermission() {
    if (window.location.protocol !== "https:" || !navigator.permissions) return "unknown";
    for (const name of ["local-network", "local-network-access"]) {
        try {
            return (await navigator.permissions.query({ name })).state;
        } catch (err) {
            // This browser does not know the name
        }
    }
    return "unknown";
}

function createWifiCard(device) {
    const element = (tag, className, text = "") => {
        const node = document.createElement(tag);
        node.className = className;
        node.textContent = text;
        return node;
    };
    const card = element("section", "chart-card");
    const head = element("div", "chart-card-head");
    const dot = element("span", "dot");
    const title = element("strong", "chart-card-title");
    const status = element("span", "chart-card-status");
    const values = element("span", "chart-card-values");
    const toggleBtn = element("button", "btn small");
    const removeBtn = element("button", "btn small", "Remove");
    toggleBtn.type = "button";
    removeBtn.type = "button";
    head.append(dot, title, status, values, toggleBtn, removeBtn);

    const wrap = element("div", "chart-wrap");
    const canvas = document.createElement("canvas");
    wrap.append(canvas);
    card.append(head, wrap);
    dom.chartGrid.append(card);

    device.ui = { card, dot, title, status, values, toggleBtn };
    device.view = createChartView(canvas);
    bindChartView(device.view);

    toggleBtn.addEventListener("click", () => {
        if (device.enabled) {
            disconnectWifiDevice(device);
        } else {
            connectWifiDevice(device);
        }
    });
    removeBtn.addEventListener("click", () => {
        const recording = device.session && !device.session.endIso;
        if (recording && !window.confirm(`Stop recording and remove ${getWifiDeviceLabel(device)}?`)) return;
        removeWifiDevice(device);
    });
}

function updateWifiUi(device) {
    const { dot, title, status, toggleBtn } = device.ui;
    dot.classList.toggle("ok", device.status === "connected");
    title.textContent = getWifiDeviceLabel(device);
    title.title = device.address;
    const idText = device.sensorId !== "-" ? ` 0x${device.sensorId}` : "";
    const recording = device.session && !device.session.endIso ? " ● REC" : "";
    status.textContent = device.message || `${device.status}${idText}${recording}`;
    status.classList.toggle("error", !!device.message);
    toggleBtn.textContent = device.enabled ? "Disconnect" : "Connect";
}

function updateWifiSummary() {
    dom.wifiInfo.textContent = wifiDevices.length === 0
        ? "no devices"
        : `${getOpenWifiDevices().length} / ${wifiDevices.length} connected`;
}

function setWifiStatus(device, status, message = "") {
    device.status = status;
    device.message = message;
    updateWifiSummary();
    updateButtons();
}

function resetWifiChart(device, startMs = Date.now()) {
    device.chartStartMs = startMs;
    device.baseline = Array(10).fill(null);
    clearChartData(device.view);
    updateWifiUi(device);
}

function addWifiDevice(address, { name = "", enabled = true } = {}) {
    const existing = wifiDevices.find((device) => device.address === address);
    if (existing) return existing;
    const device = {
        address,
        name,
        enabled,
        status: "disconnected",
        message: "",
        sensorId: "-",
        socket: null,
        connectStartMs: 0,
        lastRxMs: 0,
        retryMs: WIFI_RETRY_MIN_MS,
        retryTimer: null,
        permission: "unknown",
        session: null,
        chartStartMs: 0,
        baseline: [],
        view: null,
        ui: null
    };
    createWifiCard(device);
    resetWifiChart(device);
    wifiDevices.push(device);
    saveWifiDevices();
    updateWifiSummary();
    updateButtons();
    return device;
}

function removeWifiDevice(device) {
    disconnectWifiDevice(device);
    device.view.chart.destroy();
    device.ui.card.remove();
    wifiDevices.splice(wifiDevices.indexOf(device), 1);
    saveWifiDevices();
    updateWifiSummary();
    updateButtons();
}

function closeWifiSocket(device) {
    clearTimeout(device.retryTimer);
    device.retryTimer = null;
    const socket = device.socket;
    device.socket = null; // events of the old socket are ignored from here on
    if (socket) socket.close();
}

function notifyWifiDisconnected(device) {
    if (device.status !== "connected") return;
    enqueueBridgeEvent("device_disconnected", { sensorId: device.sensorId, transport: "wifi", disconnectedAt: nowIso() });
}

// Stop using the device until the user connects it again
function disconnectWifiDevice(device) {
    device.enabled = false;
    closeWifiSocket(device);
    notifyWifiDisconnected(device);
    endSessions([device.session]);
    setWifiStatus(device, "disconnected");
    saveWifiDevices();
}

// The connection was lost: keep the session open and try again
function retryWifiDevice(device) {
    closeWifiSocket(device);
    notifyWifiDisconnected(device);
    const hint = device.permission === "denied"
        ? "local network access is blocked in the browser's site settings"
        : "not reachable, retrying...";
    setWifiStatus(device, "disconnected", hint);
    device.retryTimer = setTimeout(() => openWifiSocket(device), device.retryMs);
    device.retryMs = Math.min(device.retryMs * 2, WIFI_RETRY_MAX_MS);
}

async function openWifiSocket(device) {
    closeWifiSocket(device);
    device.permission = await getLocalNetworkPermission();
    if (!device.enabled || device.socket || !wifiDevices.includes(device)) return;
    if (device.status !== "disconnected" || !device.message) setWifiStatus(device, "connecting");

    let socket;
    try {
        socket = new WebSocket(`ws://${device.address}/ws`);
    } catch (err) {
        // Safari and Firefox do not allow ws:// from an https:// page
        console.warn(err);
        device.enabled = false;
        setWifiStatus(device, "disconnected", `this browser blocks the connection: open http://${device.address}/ instead`);
        return;
    }
    device.socket = socket;
    device.connectStartMs = Date.now();

    socket.addEventListener("open", () => {
        if (device.socket !== socket) return;
        device.lastRxMs = Date.now();
        device.retryMs = WIFI_RETRY_MIN_MS;
        setWifiStatus(device, "connected");
    });
    socket.addEventListener("message", (event) => {
        if (device.socket !== socket || typeof event.data !== "string") return;
        device.lastRxMs = Date.now();
        for (const line of event.data.split(/\r?\n/)) {
            handleWifiLine(device, line);
        }
    });
    socket.addEventListener("close", () => {
        if (device.socket === socket) retryWifiDevice(device);
    });
}

function connectWifiDevice(device) {
    device.enabled = true;
    device.message = "";
    device.retryMs = WIFI_RETRY_MIN_MS;
    saveWifiDevices();
    return openWifiSocket(device);
}

async function connectAllWifiDevices(timeoutMs) {
    for (const device of wifiDevices) {
        if (!device.enabled) connectWifiDevice(device);
    }
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && getRecordableWifiDevices().length < wifiDevices.length) {
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
}

function handleWifiLine(device, line) {
    if (!line) return;

    if (line.startsWith("ID,")) {
        const sensorId = line.slice(3).trim().toUpperCase().padStart(8, "0");
        device.sensorId = sensorId;
        enqueueBridgeEvent("device_connected", { sensorId, transport: "wifi", connectedAt: nowIso() });
        joinRunningRecording(device);
        updateButtons();
        return;
    }
    if (line.startsWith("NAME,")) {
        device.name = line.slice(5).trim();
        saveWifiDevices();
        updateWifiUi(device);
        return;
    }

    const row = parseSensorLine(line);
    if (!row) return;
    if (!row.crcOk) {
        onCrcError(line);
        if (STRICT_CRC) return;
    }

    device.ui.values.textContent = `${row.temp.toFixed(1)}℃ ${row.humidity.toFixed(1)}% ${(row.pressure / 100).toFixed(1)}hPa`;
    if (device.baseline[row.ch] === null) {
        device.baseline[row.ch] = row.current;
    }
    if (device.baseline.every((v) => v !== null)) {
        appendChartPoint(device.view, row.ch, (Date.now() - device.chartStartMs) / 1000, row.current - device.baseline[row.ch]);
    }
    recordRow(device.session, row);
}

// A device that lost power or left the network does not close the socket by itself
function checkWifiTimeouts() {
    const now = Date.now();
    for (const device of wifiDevices) {
        if (!device.socket) continue;
        const connectTimeout = device.permission === "prompt" ? WIFI_PROMPT_TIMEOUT_MS : WIFI_CONNECT_TIMEOUT_MS;
        const timedOut = device.status === "connected"
            ? now - device.lastRxMs > WIFI_SILENCE_TIMEOUT_MS
            : now - device.connectStartMs > connectTimeout;
        if (timedOut) retryWifiDevice(device);
    }
}

// Reply of the "wifi" serial command: WIFI,<state>,<ip>,<host name>
function onWifiInfoFromSerial(line) {
    const [, wifiState, ip, host] = line.split(",");
    if (wifiState !== "connected") return;
    const known = wifiDevices.some((device) => device.address === host || device.address === ip);
    if (!known && !dom.wifiAddressInput.value) {
        dom.wifiAddressInput.value = host || ip;
    }
}

function initializeWifiDevices() {
    dom.wifiForm.addEventListener("submit", (event) => {
        event.preventDefault();
        const address = normalizeWifiAddress(dom.wifiAddressInput.value);
        if (!address) {
            setStatus("enter the host name or IP address of the device");
            return;
        }
        dom.wifiAddressInput.value = "";
        const device = addWifiDevice(address);
        if (device.status !== "connected") connectWifiDevice(device);
    });

    for (const saved of loadWifiDevices()) {
        const address = normalizeWifiAddress(saved && saved.address);
        if (address) addWifiDevice(address, { name: String(saved.name || ""), enabled: saved.enabled !== false });
    }
    // Set by the page of the device (http://<device>/) that loads this viewer
    const hostDevice = normalizeWifiAddress(window.SCENT_DEVICE_HOST);
    if (hostDevice) addWifiDevice(hostDevice);

    void getLocalNetworkPermission().then((permission) => {
        for (const device of wifiDevices) {
            if (!device.enabled) continue;
            if (permission === "prompt") {
                device.enabled = false;
                setWifiStatus(device, "disconnected", "press Connect to allow local network access");
            } else {
                void openWifiSocket(device);
            }
        }
    });
    setInterval(checkWifiTimeouts, 2000);
}
