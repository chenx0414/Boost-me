/**
 * Electron main entry.
 *
 * Boots PiRpcClient (which spawns `pi --mode rpc` in a child process),
 * wraps it in SessionStore, registers IPC handlers, and creates the
 * BrowserWindow. The observer wired to PiClient.onUpdate pushes
 * streaming events to the renderer via webContents.send.
 */

import { app, BrowserWindow, ipcMain } from "electron";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PiRpcClient } from "./pi-client";
import { SessionStore } from "./session-store";
import { broadcastChatUpdate, handleIpc } from "./ipc";
import { createMainWindow } from "./window";

const __dirname = fileURLToPath(new URL(".", import.meta.url));

let mainWindow: BrowserWindow | null = null;

async function bootstrap(): Promise<void> {
	await app.whenReady();

	const cwd = process.env.BOOST_ME_CWD ?? process.cwd();
	const pi = new PiRpcClient({ cwd });
	const store = new SessionStore(pi, { cwd, fallbackName: "New chat" });

	mainWindow = createMainWindow({
		preloadPath: join(__dirname, "../preload/index.js"),
		rendererDistPath: join(__dirname, "../renderer"),
	});

	handleIpc({
		store,
		client: pi,
		ipc: {
			handle: (channel, listener) => ipcMain.handle(channel, listener),
		},
	});

	pi.onUpdate((event) => {
		broadcastChatUpdate(mainWindow, event);
	});

	await store.initialize();

	app.on("activate", () => {
		if (BrowserWindow.getAllWindows().length === 0) {
			mainWindow = createMainWindow({
				preloadPath: join(__dirname, "../preload/index.js"),
				rendererDistPath: join(__dirname, "../renderer"),
			});
		}
	});

	app.on("window-all-closed", () => {
		if (process.platform !== "darwin") {
			void app.quit();
		}
	});

	let isQuitting = false;
	app.on("before-quit", (event) => {
		if (isQuitting) return;
		event.preventDefault();
		isQuitting = true;
		void (async () => {
			try {
				await pi.dispose();
			} finally {
				app.exit(0);
			}
		})();
	});
}

bootstrap().catch((err) => {
	console.error("Failed to start Boost-me:", err);
	app.exit(1);
});
