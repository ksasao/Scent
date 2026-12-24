// Wi-Fi connection, WebSocket server and captive portal settings for the Scent firmware
#pragma once
#include <Arduino.h>

// Load the settings, then start either the settings portal or the Wi-Fi connection.
// Returns true in settings mode (the sensor must not be used in that case).
bool networkBegin();

// Call from every loop(). Returns true in settings mode.
bool networkLoop();

// true while the device is connected to the router
bool networkConnected();

// Send one line to the serial port and to every WebSocket client
void publishLine(const String &line);

// Tell the network side the unique ID of the sensor ("XXXXXXXX")
void networkSetSensorId(const char *id);

// Handle a serial command (wifi / setup). Returns false if the command is unknown.
bool networkHandleCommand(const String &cmd);

// LED brightness from the settings (0-100)
uint8_t ledBrightness();
