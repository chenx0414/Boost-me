/**
 * Electron main entry.
 *
 * Boots PiRpcClient (which spawns `pi --mode rpc` in a child process),
 * wraps it in SessionStore, registers IPC handlers, and creates the
 * BrowserWindow. The observer wired to PiClient.onUpdate pushes
 * streaming events to the renderer via webContents.send.
 */

import { app, BrowserWindow, ipcMain } from "electron";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PiRpcClient } from "./pi-client";
import { SessionStore } from "./session-store";
import { broadcastChatUpdate, handleIpc } from "./ipc";
import { createMainWindow } from "./window";
import { defaultSessionDir } from "../shared/sessions";
import { resolveAgentDir } from "../shared/user-soul";
import { UserSoulService } from "./user-soul-service";
import { LlmConfigService } from "./llm-config-service";
import { AgentService } from "./agent-service";

const __dirname = fileURLToPath(new URL(".", import.meta.url));

let mainWindow: BrowserWindow | null = null;

async function bootstrap(): Promise<void> {
	await app.whenReady();

	const cwd = process.env.BOOST_ME_CWD ?? process.cwd();
	// Pi's per-cwd session dir. Resolved here (not inside PiRpcClient)
	// so the test suite can pass a tmp dir without touching the OS env.
	const sessionDir = defaultSessionDir(homedir(), cwd);
	// req-7: auto-load USER.md / SOUL.md (if present) and forward to Pi
	// as `--append-system-prompt` so every spawned session has the
	// user's profile and Pi's persona in its system prompt. See
	// `src/shared/user-soul.ts` for the discovery order.
	const pi = new PiRpcClient({
		cwd,
		sessionDir,
		userSoulConfig: { homedir: homedir() },
	});
	const store = new SessionStore(pi, { cwd, fallbackName: "New chat" });
	// req-8: USER.md / SOUL.md editor + hot reload. The service owns
	// the file paths and the editor pipeline; the reload hook is wired
	// to the Pi client so the next prompt picks up the new file
	// content via a fresh `--append-system-prompt` flag. The hook
	// returns void because the renderer doesn't need the active id
	// (it keeps its own state); the client preserves `activeId` anyway.
	const userSoul = new UserSoulService({
		homedir: homedir(),
		reloadHook: async () => {
			await pi.reloadUserSoul();
		},
	});

	// req-9: LLM config panel — owns `models.json` (read/write/validate
	// via shared/llm-config) and the `api_key` field of `auth.json`,
	// dispatches ping probes, and triggers a Pi subprocess reload via
	// `piClient.reloadModelsJson()` so the next `prompt` picks up the
	// new value. The service is constructed without a custom
	// `fetchImpl` — it falls back to Node 22's global `fetch` (the
	// 5s timeout still comes from the service's `pingTimeoutMs`
	// default).
	//
	// `agentDir` must be the resolved Pi agent dir (i.e. `<homedir>/.pi/agent`),
	// NOT the bare home — the service joins `auth.json` / `models.json`
	// directly under this path. `resolveAgentDir` is the same helper
	// `UserSoulService` uses internally, keeping both services pointed
	// at the same on-disk location.
	const agentDir = resolveAgentDir(homedir());
	const llmConfig = new LlmConfigService({
		agentDir,
		piClient: pi,
	});

	// req-10: AGENT page — owns the launch pipeline for preset agents.
	// The first AGENT is the 德州扑克选手 (agentpoker). The service
	// spawns the agentpoker Vite dev server as a child process when
	// the user opens the card; the returned URL is embedded in the
	// renderer. `stopAll` is wired into `before-quit` below so the
	// child dies with the app.
	const agentService = new AgentService();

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
		userSoul,
		llmConfig,
		agent: agentService,
		homedir: homedir(),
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
				// req-10: stop spawned AGENT child processes (agentpoker
				// dev server) before the app exits so we don't orphan
				// npm/vite processes.
				agentService.stopAll();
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
