/**
 * BrowserWindow factory.
 *
 * Security baseline (Electron 33 recommended defaults):
 *   - contextIsolation: true  (default; required by contextBridge)
 *   - nodeIntegration: false
 *   - sandbox: true
 *   - webSecurity: true
 *
 * The preload is loaded via file:// in production; in dev we point at the
 * Vite dev server. The renderer always calls window.api.* instead of
 * touching ipcRenderer directly.
 */

import { BrowserWindow, shell } from "electron";
import { join } from "node:path";

export interface CreateWindowOptions {
	preloadPath: string;
	rendererDevUrl?: string;
	rendererDistPath: string;
}

export function createMainWindow(opts: CreateWindowOptions): BrowserWindow {
	const win = new BrowserWindow({
		width: 1180,
		height: 800,
		minWidth: 880,
		minHeight: 560,
		title: "Boost-me",
		backgroundColor: "#0f1115",
		webPreferences: {
			preload: opts.preloadPath,
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true, // sandboxed preloads can still use contextBridge + ipcRenderer
			webSecurity: true,
			spellcheck: false,
		},
	});

	win.on("ready-to-show", () => {
		win.show();
	});

	// Open external links in the OS browser, never inside the app.
	win.webContents.setWindowOpenHandler(({ url }) => {
		if (/^https?:\/\//.test(url)) {
			void shell.openExternal(url);
		}
		return { action: "deny" };
	});

	if (opts.rendererDevUrl) {
		void win.loadURL(opts.rendererDevUrl);
	} else {
		void win.loadFile(join(opts.rendererDistPath, "index.html"));
	}

	return win;
}
