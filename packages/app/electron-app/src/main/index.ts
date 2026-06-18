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
import { GatewaySupervisor } from "@earendil-works/pi-gateway-runner";
import { PiRpcClient } from "./pi-client";
import { SessionStore } from "./session-store";
import { broadcastChatUpdate, handleIpc } from "./ipc";
import { createMainWindow } from "./window";
import { defaultSessionDir } from "../shared/sessions";
import { resolveAgentDir } from "../shared/user-soul";
import { UserSoulService } from "./user-soul-service";
import { LlmConfigService } from "./llm-config-service";
import { PokerService } from "./poker-service";
import { GatewaySupervisorBridge } from "./gateway-supervisor-bridge";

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

	// req-11: poker client — Boost-me acts as a poker agent talking
	// to the remote agentpoker server. `setBroadcaster` is called
	// once the window is created so realtime state changes reach
	// the renderer via `webContents.send`. (req-10's AgentService
	// that spawned agentpoker's Vite dev server is gone — see
	// docs/superpowers/specs/2026-06-17-req-11-poker-agent-design.md
	// for the new architecture.)
	const pokerService = new PokerService({ homedir: homedir(), llmConfig });

	// backlog-1: spawn the gateway supervisor (rpc + feishu + cron)
	// at boot. The bridge pushes state + logs to the renderer via
	// `webContents.send`; the bridge also exposes start/stop/restart/
	// getStatus to IPC handlers. Disposed on `before-quit` so the
	// child processes don't outlive the desktop window.
	const gatewaySupervisor = new GatewaySupervisor({
		cwd,
		piBinary: process.env.PI_BINARY ?? "pi",
	});
	const gatewayBridge = new GatewaySupervisorBridge({
		supervisor: gatewaySupervisor,
		push: (channel, payload) => {
			if (mainWindow && !mainWindow.isDestroyed()) {
				mainWindow.webContents.send(channel, payload);
			}
		},
	});

	mainWindow = createMainWindow({
		preloadPath: join(__dirname, "../preload/index.js"),
		rendererDistPath: join(__dirname, "../renderer"),
	});
	pokerService.setBroadcaster(mainWindow);

	handleIpc({
		store,
		client: pi,
		ipc: {
			handle: (channel, listener) => ipcMain.handle(channel, listener),
		},
		userSoul,
		llmConfig,
		poker: pokerService,
		gateway: gatewayBridge,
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
				// req-11: stop the poker polling + heartbeat loops so
				// the timers don't keep the process alive past exit.
				pokerService.dispose();
				// backlog-1: kill the gateway supervisor's child
				// processes (rpc + feishu + cron) so they don't keep
				// the Electron process alive past exit.
				gatewayBridge.dispose();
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
