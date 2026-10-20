// Sandboxed, so CommonJS: a sandboxed preload cannot be an ES module.
const { contextBridge } = require("electron") as typeof import("electron");

// The shape is frontend/src/features/updates/desktop-bridge.ts's DesktopBridge, whose
// presence alone tells the web app it runs in the desktop app.
contextBridge.exposeInMainWorld("desktop", {});
