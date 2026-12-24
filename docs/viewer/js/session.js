function createSession(name, sensorId, startIso) {
    const id = (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function")
        ? globalThis.crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    return {
        id,
        name,
        startIso,
        endIso: null,
        sensorId,
        baselineCurrents: Array(10).fill(null),
        baselineReady: false,
        records: []
    };
}

// Sessions that are being recorded now (one for each device)
function getLiveSessions() {
    return [state.usbSession, ...wifiDevices.map((device) => device.session)]
        .filter((session) => session && !session.endIso);
}

function getRunningSession() {
    return getLiveSessions()[0] || null;
}

function joinSessionName(baseName, label) {
    return [baseName, label].filter(Boolean).join("_");
}

function notifySessionStarted(session) {
    enqueueBridgeEvent("session_started", {
        sessionId: session.id,
        name: session.name,
        sensorId: session.sensorId,
        startIso: session.startIso
    });
}

// A WiFi device that connects while the others are being recorded joins the recording
function joinRunningRecording(device) {
    if (getLiveSessions().length === 0 || (device.session && !device.session.endIso)) {
        return;
    }
    const startIso = nowIso();
    device.session = createSession(joinSessionName(state.recordingName, getWifiDeviceLabel(device)), device.sensorId, startIso);
    resetWifiChart(device, Date.parse(startIso));
    state.sessions.push(device.session);
    saveSessions();
    refreshSessionSelect();
    updateButtons();
    notifySessionStarted(device.session);
    setStatus(`${getWifiDeviceLabel(device)} joined the recording`);
}

// Start one session for each connected device (USB and WiFi) with the same start time
function startSession() {
    const wifiSources = getRecordableWifiDevices();
    if (!state.isConnected && wifiSources.length === 0) {
        setStatus("connect first");
        return;
    }
    const runningSession = getRunningSession();
    if (runningSession) {
        state.currentSession = runningSession;
        drawCurrentSession();
        updateSessionInfo();
        updateButtons();
        setStatus("session already running");
        return;
    }

    const baseName = (dom.sessionNameInput.value || "").trim();
    state.recordingName = baseName;
    const startIso = nowIso();
    const multiple = wifiSources.length + (state.isConnected ? 1 : 0) > 1;
    // The device name keeps the sessions (and their ZIP files) apart
    const sessionName = (label) => (multiple ? joinSessionName(baseName, label) : baseName);

    const started = [];
    if (state.isConnected) {
        state.usbSession = createSession(sessionName("USB"), state.sensorId, startIso);
        started.push(state.usbSession);
    }
    for (const device of wifiSources) {
        device.session = createSession(sessionName(getWifiDeviceLabel(device)), device.sensorId, startIso);
        resetWifiChart(device, Date.parse(startIso));
        started.push(device.session);
    }

    clearChartData();
    state.showSelectedSession = false;
    state.currentSession = started[0];
    state.sessions.push(...started);
    saveSessions();
    refreshSessionSelect();
    dom.sessionSelect.value = state.currentSession.id;
    updateSessionInfo();
    updateButtons();
    started.forEach(notifySessionStarted);
    setStatus(started.length > 1 ? `session started (${started.length} devices)` : "session started");
}

function endSessions(sessions) {
    const targets = sessions.filter((session) => session && !session.endIso);
    if (targets.length === 0) {
        return;
    }
    const endIso = nowIso();
    for (const session of targets) {
        session.endIso = endIso;
    }
    saveSessions();
    refreshSessionSelect();
    if (state.currentSession) {
        dom.sessionSelect.value = state.currentSession.id;
    }
    updateSessionInfo();
    updateButtons();
    for (const session of targets) {
        enqueueBridgeEvent("session_ended", {
            sessionId: session.id,
            name: session.name,
            sensorId: session.sensorId,
            startIso: session.startIso,
            endIso: session.endIso,
            records: session.records.length
        });
    }
    setStatus("session ended");
}

function stopSession() {
    endSessions(getLiveSessions());
}

// Add one measurement to a running session
function recordRow(session, row) {
    if (!session || session.endIso) {
        return;
    }
    const t = (Date.now() - Date.parse(session.startIso)) / 1000;

    if (session.baselineCurrents[row.ch] === null) {
        session.baselineCurrents[row.ch] = row.current;
    }
    if (!session.baselineReady) {
        session.baselineReady = session.baselineCurrents.every((v) => v !== null);
    }

    const record = {
        t,
        ch: row.ch,
        temp: row.temp,
        humidity: row.humidity,
        pressure: row.pressure,
        current: row.current
    };
    session.records.push(record);
    schedulePersist();
    enqueueBridgeEvent("data_record", {
        sessionId: session.id,
        sensorId: session.sensorId,
        record
    });

    if (session === state.currentSession) {
        updateSessionInfo();
        if (session.baselineReady) {
            appendChartPoint(mainView, row.ch, t, row.current - session.baselineCurrents[row.ch]);
        }
    }
}

function getSelectedSession() {
    const id = dom.sessionSelect.value;
    return state.sessions.find((s) => s.id === id) || null;
}

function getSessionById(sessionId) {
    return state.sessions.find((s) => s.id === sessionId) || null;
}

function escapeCsv(value) {
    const text = String(value ?? "");
    if (/[",\n]/.test(text)) {
        return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
}

function pad2(value) {
    return String(value).padStart(2, "0");
}

function pad3(value) {
    return String(value).padStart(3, "0");
}

function formatPythonDataTimestamp(date) {
    return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} `
        + `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${pad3(date.getMilliseconds())}`;
}

function formatFixed(value, digits) {
    const n = Number(value);
    return Number.isFinite(n) ? n.toFixed(digits) : "";
}

function buildRawSessionCsvText(session) {
    const lines = [
        "session_id,start_iso,end_iso,sensor_id,t,ch,temp,humidity,pressure,current"
    ];
    for (const r of session.records) {
        lines.push([
            session.id,
            session.startIso,
            session.endIso || "",
            session.sensorId || "",
            r.t.toFixed(3),
            r.ch,
            r.temp,
            r.humidity,
            r.pressure,
            r.current
        ].map(escapeCsv).join(","));
    }
    return lines.join("\n");
}

function buildPythonDataCsvText(session) {
    const rows = [
        "timestamp,temp,humidity,pressure,d0,d1,d2,d3,d4,d5,d6,d7,d8,d9,rel_d0,rel_d1,rel_d2,rel_d3,rel_d4,rel_d5,rel_d6,rel_d7,rel_d8,rel_d9"
    ];
    const currents = Array(10).fill(null);
    const seen = new Set();
    const sessionStartMs = Date.parse(session.startIso);
    let baselineCurrents = null;

    for (const r of session.records) {
        if (!Number.isInteger(r.ch) || r.ch < 0 || r.ch > 9) {
            continue;
        }
        currents[r.ch] = r.current;
        seen.add(r.ch);

        if (seen.size < 10) {
            continue;
        }

        const ts = new Date(sessionStartMs + Math.round(r.t * 1000));
        if (!baselineCurrents) {
            baselineCurrents = currents.map((v) => Number(v));
        }
        const relativeCurrents = currents.map((v, idx) => Number(v) - baselineCurrents[idx]);
        const line = [
            formatPythonDataTimestamp(ts),
            formatFixed(r.temp, 2),
            formatFixed(r.humidity, 2),
            formatFixed(r.pressure, 2),
            ...currents.map((v) => formatFixed(v, 3)),
            ...relativeCurrents.map((v) => formatFixed(v, 3))
        ].join(",");
        rows.push(line);
        seen.clear();
    }
    return rows.join("\n");
}

function getSessionFileStem(session) {
    const start = session.startIso.replace(/[:.]/g, "-");
    const rawName = (session.name || "").trim();
    const safeName = rawName
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
        .replace(/\s+/g, "_")
        .replace(/[. ]+$/g, "")
        .slice(0, 60);
    return safeName ? `scent_session_${safeName}_${start}` : `scent_session_${start}`;
}

async function downloadSessionZip(session) {
    if (!session) {
        alert("No session selected");
        return;
    }

    if (typeof JSZip === "undefined") {
        alert("ZIP library is not loaded.");
        return;
    }

    const stem = getSessionFileStem(session);
    const zipBlob = await buildSessionZipBlob(session);
    const url = URL.createObjectURL(zipBlob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${stem}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

async function buildSessionZipBlob(session) {
    const stem = getSessionFileStem(session);
    const rawCsv = buildRawSessionCsvText(session);
    const pythonDataCsv = buildPythonDataCsvText(session);

    const zip = new JSZip();
    zip.file(`${stem}_raw.csv`, rawCsv);
    zip.file(`${stem}_data.csv`, pythonDataCsv);
    return zip.generateAsync({ type: "blob" });
}

function openUploadSessionZipDialog() {
    if (!dom.uploadZipInput) {
        return;
    }
    dom.uploadZipInput.click();
}

function decodeImportedSessionName(fileName) {
    const base = String(fileName || "").replace(/\.zip$/i, "");
    if (!base.startsWith("scent_session_")) {
        return "";
    }
    const withoutPrefix = base.slice("scent_session_".length);
    const parts = withoutPrefix.split("_");
    if (parts.length < 2) {
        return "";
    }
    parts.pop();
    return parts.join(" ").trim();
}

function parseSimpleCsvLine(line) {
    const values = [];
    let current = "";
    let inQuotes = false;

    for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (ch === '"') {
            if (inQuotes && line[i + 1] === '"') {
                current += '"';
                i += 1;
                continue;
            }
            inQuotes = !inQuotes;
            continue;
        }
        if (ch === "," && !inQuotes) {
            values.push(current);
            current = "";
            continue;
        }
        current += ch;
    }
    values.push(current);
    return values;
}

function parseRawSessionCsvText(csvText) {
    const lines = String(csvText || "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);

    if (lines.length < 2) {
        throw new Error("raw CSV has no records");
    }

    const header = parseSimpleCsvLine(lines[0]);
    const requiredColumns = ["session_id", "start_iso", "end_iso", "sensor_id", "t", "ch", "temp", "humidity", "pressure", "current"];
    const indices = {};
    for (const column of requiredColumns) {
        const index = header.indexOf(column);
        if (index < 0) {
            throw new Error(`raw CSV missing column: ${column}`);
        }
        indices[column] = index;
    }

    const records = [];
    let sourceSessionId = "";
    let startIso = "";
    let endIso = "";
    let sensorId = "";

    for (let i = 1; i < lines.length; i += 1) {
        const cols = parseSimpleCsvLine(lines[i]);
        const get = (key) => cols[indices[key]] ?? "";
        if (!sourceSessionId) sourceSessionId = get("session_id").trim();
        if (!startIso) startIso = get("start_iso").trim();
        if (!endIso) endIso = get("end_iso").trim();
        if (!sensorId) sensorId = get("sensor_id").trim();

        const t = Number(get("t"));
        const ch = Number(get("ch"));
        const temp = Number(get("temp"));
        const humidity = Number(get("humidity"));
        const pressure = Number(get("pressure"));
        const current = Number(get("current"));

        if (!Number.isFinite(t) || !Number.isFinite(ch) || !Number.isFinite(current)) {
            continue;
        }

        records.push({
            t,
            ch,
            temp: Number.isFinite(temp) ? temp : 0,
            humidity: Number.isFinite(humidity) ? humidity : 0,
            pressure: Number.isFinite(pressure) ? pressure : 0,
            current
        });
    }

    if (records.length === 0) {
        throw new Error("raw CSV has no valid records");
    }

    return {
        sourceSessionId,
        startIso: startIso || nowIso(),
        endIso: endIso || null,
        sensorId: sensorId || "-",
        records
    };
}

function ensureUniqueSessionId(candidateId) {
    const fallbackId = (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function")
        ? globalThis.crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const baseId = (candidateId || "").trim() || fallbackId;
    if (!state.sessions.some((s) => s.id === baseId)) {
        return baseId;
    }

    let suffix = 1;
    while (state.sessions.some((s) => s.id === `${baseId}-imported-${suffix}`)) {
        suffix += 1;
    }
    return `${baseId}-imported-${suffix}`;
}

async function importSessionZip(file) {
    if (!file) {
        return;
    }
    if (typeof JSZip === "undefined") {
        throw new Error("ZIP library is not loaded");
    }

    const zip = await JSZip.loadAsync(file);
    const rawCsvEntry = Object.values(zip.files).find((entry) => !entry.dir && /_raw\.csv$/i.test(entry.name));
    if (!rawCsvEntry) {
        throw new Error("ZIP does not contain *_raw.csv");
    }

    const rawCsvText = await rawCsvEntry.async("text");
    const parsed = parseRawSessionCsvText(rawCsvText);
    const importedName = decodeImportedSessionName(file.name);

    const session = {
        id: ensureUniqueSessionId(parsed.sourceSessionId),
        name: importedName,
        startIso: parsed.startIso,
        endIso: parsed.endIso,
        sensorId: parsed.sensorId,
        baselineCurrents: Array(10).fill(null),
        baselineReady: false,
        records: parsed.records
    };

    state.sessions.push(session);
    state.currentSession = session;
    state.showSelectedSession = true;
    saveSessions();
    refreshSessionSelect();
    dom.sessionSelect.value = session.id;
    drawCurrentSession();
    updateSessionInfo();
    updateButtons();
    setStatus(`session imported (${session.records.length} rows)`);
}

function deleteSelectedSession() {
    const session = getSelectedSession();
    if (!session) {
        return;
    }
    const yes = window.confirm("Delete selected session from local storage?");
    if (!yes) return;

    if (!session.endIso) {
        session.endIso = nowIso(); // stop recording into the deleted session
    }
    state.sessions = state.sessions.filter((s) => s.id !== session.id);
    saveSessions();
    refreshSessionSelect();

    if (state.currentSession && state.currentSession.id === session.id) {
        state.currentSession = null;
        state.showSelectedSession = false;
        clearChartData();
        updateSessionInfo();
    }
    updateButtons();
}

function deleteAllSessions() {
    if (state.sessions.length === 0) {
        setStatus("no sessions to delete");
        return;
    }

    const yes = window.confirm(`Delete ALL ${state.sessions.length} sessions from local storage?`);
    if (!yes) return;

    const token = window.prompt("Type DELETE to confirm deleting all sessions", "");
    if (token !== "DELETE") {
        setStatus("delete all canceled");
        return;
    }

    for (const session of getLiveSessions()) {
        session.endIso = nowIso(); // stop recording into the deleted sessions
    }
    state.sessions = [];
    state.currentSession = null;
    state.showSelectedSession = false;
    clearChartData();
    saveSessions();
    refreshSessionSelect();
    updateSessionInfo();
    updateButtons();
    setStatus("all sessions deleted");
}

