function maybeUpdateCommHealth() {
    if (!state.isConnected) {
        updateCommUi(false);
        return;
    }
    const ok = Date.now() - state.lastRxMs <= 10000;
    updateCommUi(ok);
}

function onSessionSelectChanged() {
    const selected = getSelectedSession();
    if (!selected) {
        return;
    }
    state.currentSession = selected;
    state.showSelectedSession = true;
    drawCurrentSession();
    updateSessionInfo();
    updateButtons();
    setStatus(selected.endIso ? "session loaded" : "running session loaded");
}

async function toggleConnection() {
    if (state.isConnected) {
        await disconnectDevice(false);
    } else {
        await connectDevice();
    }
    updateButtons();
}

function toggleSession() {
    if (getLiveSessions().length > 0) {
        stopSession();
    } else {
        startSession();
    }
    updateButtons();
}

dom.connectionToggleBtn.addEventListener("click", toggleConnection);
dom.sessionToggleBtn.addEventListener("click", toggleSession);
dom.downloadBtn.addEventListener("click", async () => {
    try {
        await downloadSessionZip(getSelectedSession());
    } catch (err) {
        console.error(err);
        setStatus(`download error: ${err.message || err}`);
    }
});
dom.uploadBtn.addEventListener("click", () => {
    if (typeof openUploadSessionZipDialog === "function") {
        openUploadSessionZipDialog();
    }
});
dom.uploadZipInput.addEventListener("change", async (event) => {
    const file = event.target && event.target.files ? event.target.files[0] : null;
    if (!file) {
        return;
    }

    try {
        await importSessionZip(file);
    } catch (err) {
        console.error(err);
        setStatus(`upload error: ${err.message || err}`);
        alert(`Upload failed: ${err.message || err}`);
    } finally {
        event.target.value = "";
    }
});
dom.deleteBtn.addEventListener("click", deleteSelectedSession);
dom.deleteAllBtn.addEventListener("click", deleteAllSessions);
dom.sessionSelect.addEventListener("change", onSessionSelectChanged);

dom.mainCardCloseBtn.addEventListener("click", () => {
    state.showSelectedSession = false;
    updateButtons();
});

bindChartView(mainView);
initializeWifiDevices();

if (typeof initializeBridgeControls === "function") {
    initializeBridgeControls();
}

// Sessions left open by a closed or crashed page are not recorded any more
for (const session of state.sessions) {
    if (!session.endIso) {
        const last = session.records[session.records.length - 1];
        session.endIso = new Date(Date.parse(session.startIso) + (last ? last.t * 1000 : 0)).toISOString();
    }
}

refreshSessionSelect();
if (state.sessions.length > 0) {
    dom.sessionSelect.value = state.sessions[state.sessions.length - 1].id;
    onSessionSelectChanged();
    state.showSelectedSession = wifiDevices.length === 0;
} else {
    updateSessionInfo();
}
updateButtons();
maybeUpdateCommHealth();

// Initialize serial port event listeners
if (typeof initializeSerialPortEventListeners === "function") {
    initializeSerialPortEventListeners();
}

void getAvailableComPorts().then((ports) => {
    setStatus(`${ports.length} serial port(s) available`);
});

if (dom.refreshPortsBtn) {
    dom.refreshPortsBtn.addEventListener("click", async () => {
        setStatus("refreshing COM ports...");
        // Web Serial は許可済みポートのみ getPorts() で列挙されるため、
        // 追加デバイスを出すにはユーザー操作で requestPort() が必要。
        let shouldAutoConnect = false;
        if (navigator.serial) {
            try {
                const selectedPort = await navigator.serial.requestPort();
                if (typeof setPreferredComPort === "function") {
                    setPreferredComPort(selectedPort);
                }
                if (typeof getPortDisplayName === "function") {
                    setStatus(`selected: ${getPortDisplayName(selectedPort)}`);
                }
                shouldAutoConnect = !state.isConnected;
            } catch (err) {
                // ユーザーがダイアログを閉じた場合は通常動作として扱う
                if (!err || err.name !== "NotFoundError") {
                    console.warn("Failed to request additional serial port permission", err);
                }
            }
        }
        const ports = await getAvailableComPorts();
        setStatus(`${ports.length} serial port(s) available`);

        // ポート選択ダイアログで「接続」が押された直後に、そのまま接続処理を開始する
        if (shouldAutoConnect) {
            setStatus("connecting...");
            await connectDevice();
            updateButtons();
        }
    });
}

setInterval(maybeUpdateCommHealth, 1000);

window.addEventListener("beforeunload", () => {
    for (const session of getLiveSessions()) {
        session.endIso = nowIso();
    }
    saveSessions();
});
