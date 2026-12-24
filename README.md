# Scent

Realtime gas sensing and visualization with **M5Atom Lite + ENV Pro (BME688)**.

This repository contains:
- Arduino firmware to read BME688 data (heater profile / gas index 0-9)
- A static browser viewer served from either localhost or GitHub Pages
- A local bridge service that connects the browser viewer, MCP server, and automation tools
- An MCP server that exposes bridge controls to VS Code / agent workflows

## Repository Layout

```
Arduino/
	Scent/
		Scent.ino                    # M5Atom Lite + BME688 firmware
		ScentNetwork.h / .cpp        # Wi-Fi, WebSocket server, captive portal settings
		build/                       # Compiled hex files

bridge/                              # Python FastAPI bridge service
	server.py                        # FastAPI on localhost:8001
	mcp_server.py                    # MCP adapter on localhost:8002 or stdio
	config.py                        # Configuration and env var loading
	requirements.txt                 # Python dependencies (FastAPI, uvicorn, mcp, etc.)
	README.md                        # Bridge API documentation

docs/
	index.html                       # Main documentation index
	viewer/                          # Static Web Serial viewer (localhost:8000 + GitHub Pages)
		index.html                   # Viewer app entry point
		js/
			core.js                  # State management, session persistence
			bridge.js                # Bridge connectivity & auto-detection
			serial.js                # Web Serial device handling
			wifi.js                  # WiFi (WebSocket) devices
			session.js               # Recording, ZIP export / import
			chart.js                 # Chart drawing, zoom and pan
		style.css                    # Viewer styles
	firmware/                        # Web firmware flasher for browser
		flasher.js                   # ESP32 flash download mode integration
		manifest.json                # Web app manifest
	architecture-overview.svg        # System architecture diagram (legacy)

Python/                              # Utility scripts
	make_icon.py                     # Icon generation utility
	sync_firmware_assets.py          # Sync firmware assets to docs/firmware/
	requirements.txt                 # (legacy/unused)
	README.md                        # Legacy setup notes
	venv/                            # Python virtual environment

WebFlasher/                          # Alternative firmware flasher (standalone)
	index.html                       # Flasher entry point
	flasher.js                       # Flash algorithm
	manifest.json                    # Web app manifest
	style.css                        # Flasher styles
	firmware/                        # Firmware binary directory

apps/
	latest/                          # App release artifacts
		download/                    # Latest executable downloads

LICENSE                              # Apache License 2.0
README.md                            # This file
```

## Current Architecture

The current browser + bridge + MCP topology is shown below.

```mermaid
flowchart LR
		D["Device<br/>M5Atom Lite + ENV Pro<br/>BME688 measurements"]

		subgraph B["Browser"]
			LV["Local Viewer<br/>localhost:8000/viewer<br/>Web Serial device control<br/>localhost localStorage sessions"]
			GV["GitHub Pages Viewer<br/>ksasao.github.io/Scent/viewer<br/>same app, different origin<br/>GitHub Pages localStorage sessions"]
			SR["Session source rule:<br/>Active bridge-connected viewer is session source"]
		end

		LB["Local Bridge<br/>FastAPI<br/>localhost:8001<br/>receives /event and /viewer-state<br/>exposes /sessions and ZIP download"]
		MS["MCP Server<br/>localhost:8002 or stdio<br/>bridge_health<br/>sessions_list<br/>session_download"]
		MC["MCP Client<br/>VS Code / Copilot Chat / Claude Desktop"]

		D -->|Web Serial| LV
		D -->|"WebSocket ws://device/ws<br/>(any number of devices)"| LV
		D -->|WebSocket| GV
		LV -->|HTTP /event, /viewer-state| LB
		GV -.->|HTTPS page uses HTTP fallback| LB
		LB -->|HTTP bridge API| MS
		MS -->|MCP transport| MC
		MS -. bridge commands .-> LB
		LB -. polled commands .-> LV
```

Key points:
- The browser viewer can be served from `http://localhost:8000/viewer/` or `https://ksasao.github.io/Scent/viewer/`.
- The device connects to the browser viewer by Web Serial or WiFi (WebSocket), not directly to the bridge.
- The bridge runs locally on `http://127.0.0.1:8001` and receives viewer events, commands, and viewer-state snapshots.
- The MCP server runs on `127.0.0.1:8002` (or stdio) and talks to the bridge, not to the browser directly.
- Viewer command execution also flows through the bridge: MCP Server -> Bridge -> Viewer polling `/commands/pending`.
- A session means the dataset created when the user presses `Start Session` in the viewer.
- When the viewer is connected to the bridge, the bridge uses the currently connected viewer's localStorage-backed session list as the source for `sessions_list` and session ZIP downloads.

### Port Map

- `8000`: local static viewer hosting
- `8001`: local bridge API / WebSocket endpoint
- `8002`: MCP server

### Session Source Rules

- If the active viewer is `localhost:8000/viewer`, downloads come from the localhost viewer's localStorage sessions.
- If the active viewer is GitHub Pages, downloads come from the GitHub Pages viewer's localStorage sessions.
- Switching the active bridge-connected viewer changes which session list MCP sees.
- The bridge reports the active source origin via `/health` as `viewer_state_origin`.

For bridge-specific setup and API details, see `bridge/README.md`.

## Features

### Arduino (`Arduino/Scent/Scent.ino`)
- Reads BME688 in parallel mode with a 10-step heater profile
- Outputs channel data for gas index `0-9`
- Supports `id` command over serial and returns sensor unique ID (`ID,<8-hex>`) 
- Hot-plug recovery: retries BME688 reinitialization on communication errors
- Watchdog reset if no valid measurement is received for 10 seconds
- Appends **CRC-8** (AUTOSAR polynomial `0x31`) to each data line
- Sends the same lines to serial and, if Wi-Fi is configured, to every client of `ws://<device>/ws`
- Settings page on a captive portal ([CaptivePortalSettings](https://github.com/ksasao/CaptivePortalSettings))

### Viewer (`docs/viewer/`)
- Static HTML/JS viewer for Web Serial and WiFi (WebSocket)
- Shows any number of WiFi devices side by side, each with its own live chart
- `Start Session` records all connected devices at the same time, one session per device. A device that connects later joins the recording
- Served from `http://localhost:8000/viewer/` (local development) or `https://ksasao.github.io/Scent/viewer/` (GitHub Pages)
- Per-origin localStorage session storage (localhost sessions separate from GitHub Pages sessions)
- Auto-detects bridge URL from localhost:8001 candidates
- Syncs viewer state to bridge via `/viewer-state` POST
- Session lifecycle: created when user presses "Start Session", downloaded as ZIP via bridge

## Getting Started

### Prerequisites
- Arduino IDE with M5Atom Lite board support
- Python 3.8+ for bridge and utilities
- Modern web browser (Chrome/Edge 90+) for Web Serial API support

### Setup Bridge (FastAPI + MCP)

```powershell
cd bridge
python -m pip install -r requirements.txt
python server.py          # Runs on http://127.0.0.1:8001
```

In another terminal:

```powershell
cd bridge
python mcp_server.py --transport stdio     # Or --transport streamable-http --port 8002
```

### Setup Viewer

Local development (with live reload):

```powershell
cd docs/viewer
python -m http.server 8000
```

Then open `http://localhost:8000/viewer/` in your browser.

### Upload Firmware

**Option 1: Browser-based Web Flasher (Recommended, no Arduino IDE required)**

1. Connect M5Atom Lite via USB
2. Open https://ksasao.github.io/Scent/ in your browser
3. Use the Web Flasher to upload the firmware directly to the device

**Option 2: Arduino IDE**

1. Connect M5Atom Lite via USB
2. Open `Arduino/Scent/Scent.ino` in Arduino IDE
3. Select board: **M5Atom Lite**
4. Select COM port and upload

### Use the Viewer

1. Open https://ksasao.github.io/Scent/viewer/ in your browser (or `http://localhost:8000/viewer/` for local development)
2. Click "Connect" and select M5Atom Lite from Web Serial port list
3. Press "Start Session" to begin recording
4. Data saves to browser localStorage (separate per origin)
5. Download session as ZIP via the UI
- `GET /id` : request sensor unique ID over serial
- `GET /api/ports` : list available COM ports
- `POST /api/connect/<port>` : connect to specified COM port
- `POST /api/disconnect` : disconnect current COM port

## Using WiFi

USB works as before without any WiFi settings.

### 1. Configure the device

1. Hold the front button of the M5Atom for 1.5 seconds and release it. The LED blinks yellow (settings mode).
2. Join the Wi-Fi network `scent-setup-XXXXXX` from a phone or PC. The settings page opens. If it does not, open `http://192.168.4.1/`.
3. Fill in the fields and save. The device restarts and connects to the router.

| Field | Description |
| --- | --- |
| SSID / password | Router to connect to (2.4 GHz only). An empty SSID turns Wi-Fi off. |
| Display name | Name shown in the viewer |
| Host name | Address of the device: `<host name>.local`. Use a different one for each device. Default: `scent-xxxxxx` |
| LED brightness | 0 (off) to 100 |

Settings mode ends after 10 minutes without access. The settings network has no password and uses plain HTTP, so configure the device in a place you trust.

LED while measuring: blue = no Wi-Fi connection, light blue = connected to Wi-Fi, with a short flash for each measurement.

### 2. Connect from the viewer

Enter `scent-xxxxxx.local` or the IP address in **WiFi** and press **Add**. Repeat for each device. The devices are remembered and reconnected automatically. When the device is connected by USB, the viewer fills in its address.

| Browser | How to open the viewer |
| --- | --- |
| Chrome / Edge | https://ksasao.github.io/Scent/viewer/ (allow access to the local network when asked) |
| Safari / Firefox and others | `http://<device address>/` |

An `https://` page cannot connect to `ws://` in some browsers. `http://<device address>/` loads the same viewer through the device, so the restriction does not apply (Internet access is needed). Saved sessions are kept separately for each address of the viewer.

If `.local` cannot be resolved, use the IP address. It is printed to serial (115200 bps) as `WIFI,connected,<ip>,<host name>`.

### Protocol

Each text message of `ws://<device>/ws` is one line, the same as on serial:

| Line | Meaning |
| --- | --- |
| `NAME,<display name>` | Sent on connection |
| `ID,<8-hex>` | Unique ID of the sensor. Sent on connection |
| `<ch>,<temp>,<humidity>,<pressure>,<log(gas resistance)>,<crc8>` | Measurement |
| `INFO,...` / `WARN,...` | Messages |

Commands: `id` and `name` over WebSocket; `id`, `wifi` and `setup` (restart in settings mode) over serial. Up to 8 clients can be connected to one device. There is no authentication: anyone in the same network can read the measurements.

## Arduino Build Notes

Required libraries:
- `BME68x Sensor library` by Bosch Sensortec (`bme68xLibrary.h`)
- [CaptivePortalSettings](https://github.com/ksasao/CaptivePortalSettings)
- `ESP Async WebServer` and `Async TCP` by ESP32Async

Tested with ESP32 Arduino core 4.0.0, board **M5Atom**, partition scheme **Huge APP**. The `M5Atom` library is no longer used.

I2C pins used by firmware:
- `SDA = 26`
- `SCL = 32`
- BME688 I2C address: `0x77`

## License

See `LICENSE`.
