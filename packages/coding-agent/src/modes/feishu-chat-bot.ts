/**
 * Feishu chat bot mode.
 *
 * Long-lived CLI mode that opens a Feishu WebSocket, receives user
 * messages, runs them through the agent session (`session.prompt`),
 * and replies via the Feishu REST API.
 *
 * MVP scope (intentionally narrow):
 *   - WebSocket long-connection, tenant_access_token caching, ping
 *   - On each `im.message.receive_v1` event:
 *     - If text is `/setMain` or `/cancelMain`, update the feishu config
 *     - Otherwise: serialize per-chatId, call `session.prompt(text)`,
 *       extract the assistant reply from the agent state, and post it
 *       back via the REST API.
 *   - On SIGTERM / SIGINT: graceful shutdown — close WS, dispose runtime.
 *
 * Out of scope for this MVP (intentionally deferred; see
 * docs/implementation-notes.html):
 *   - Student-reply packaging, dispatcher, escalate_to_main_chat tool
 *   - writer/allowWrite/allowWriteDir permission commands
 *   - better-sqlite3-backed ChatStore / EscalationTask persistence
 *
 * The MVP keeps the same surface shape (single persistent session per
 * process) so it's straightforward to layer the boost-me behaviors on
 * top in a follow-up PR.
 */

import { createFeishuSocket, type FeishuInboundMessage, type FeishuSocket } from "./feishu-socket.ts";
import { readFeishuConfig, writeFeishuConfig } from "../feishu-config.ts";

interface AgentMessageLike {
	role: string;
	content: unknown;
}

/** Minimal AgentSession shape we depend on. Avoids importing the
 *  full AgentSession type from the heavy pi SDK bundle. */
export interface AgentSessionLike {
	subscribe(listener: (event: { type: string; [k: string]: unknown }) => void): () => void;
	prompt(text: string, options?: { source?: string }): Promise<void>;
	dispose(): void;
	readonly state: { messages: ReadonlyArray<AgentMessageLike> };
}

/** Minimal AgentSessionRuntime shape we depend on. */
export interface AgentSessionRuntimeLike {
	readonly session: AgentSessionLike;
	dispose(): Promise<void>;
}

export interface FeishuChatBotOptions {
	/** Build the socket; defaults to `createFeishuSocket` (real impl). */
	createSocket?: (creds: { appId: string; appSecret: string }) => FeishuSocket;
	/** Logger; defaults to console.error. */
	log?: (message: string) => void;
	/** Per-chatId lock map seed; tests inject to avoid races. */
	locks?: Map<string, Promise<unknown>>;
}

const SET_MAIN_RE = /^\/setMain\b/;
const CANCEL_MAIN_RE = /^\/cancelMain\b/;

/** Public entry point matching the existing `runRpcMode(runtime): Promise<never>`
 *  signature — the process never resolves on its own; SIGTERM/SIGINT are
 *  the only ways out. */
export async function runFeishuChatBotMode(
	runtime: AgentSessionRuntimeLike,
	options: FeishuChatBotOptions = {},
): Promise<never> {
	const log = options.log ?? ((m: string) => process.stderr.write(`[feishu] ${m}\n`));
	const createSocket = options.createSocket ?? createFeishuSocket;
	const locks = options.locks ?? new Map<string, Promise<unknown>>();

	// 1. Resolve credentials (env first, then ~/.pi/agent/feishu.json).
	const envAppId = process.env.FEISHU_APP_ID;
	const envAppSecret = process.env.FEISHU_APP_SECRET;
	const fileConfig = readFeishuConfig();
	const appId = envAppId ?? fileConfig?.appId;
	const appSecret = envAppSecret ?? fileConfig?.appSecret;

	if (!appId || !appSecret) {
		log(
			"missing credentials: set FEISHU_APP_ID and FEISHU_APP_SECRET, or write ~/.pi/agent/feishu.json",
		);
		// Exit so the supervisor can observe the failure and restart us.
		process.exit(1);
		return new Promise<never>(() => {});
	}

	log(`starting feishu chat bot (appId=${appId})`);

	// 2. Open the WebSocket. If connect fails (token fetch, WS upgrade,
	// network), tear down everything we started and exit 1 so the
	// gateway-runner supervisor can observe the failure and restart us.
	const socket = createSocket({ appId, appSecret });
	socket.onState((state, errorMessage) => {
		log(`socket state=${state}${errorMessage ? ` (${errorMessage})` : ""}`);
	});

	// 3. Wire message handler.
	socket.onMessage((msg) => {
		void handleMessage(runtime, socket, msg, locks, log).catch((err: unknown) => {
			const m = err instanceof Error ? err.message : String(err);
			log(`handleMessage failed: ${m}`);
		});
	});

	try {
		await socket.connect();
	} catch (err) {
		const m = err instanceof Error ? err.message : String(err);
		log(`connect failed: ${m}`);
		socket.disconnect();
		await runtime.dispose();
		process.exit(1);
		return new Promise<never>(() => {});
	}

	// 4. Park on SIGTERM/SIGINT.
	await new Promise<void>((resolve) => {
		const handler = (sig: NodeJS.Signals) => {
			log(`received ${sig}, shutting down...`);
			resolve();
		};
		process.once("SIGTERM", handler);
		process.once("SIGINT", handler);
	});

	socket.disconnect();
	await runtime.dispose();
	process.exit(0);
}

/** Handle a single inbound message: route /setMain /cancelMain to
 *  config writes; otherwise serialize per chatId and run a prompt. */
async function handleMessage(
	runtime: AgentSessionRuntimeLike,
	socket: FeishuSocket,
	msg: FeishuInboundMessage,
	locks: Map<string, Promise<unknown>>,
	log: (m: string) => void,
): Promise<void> {
	const text = msg.text.trim();
	if (!text) return;

	log(`recv chatId=${msg.chatId} messageId=${msg.messageId} text="${text.slice(0, 80)}"`);

	const lockKey = msg.chatId;
	const prevLock = locks.get(lockKey) ?? Promise.resolve();
	const currentLock = prevLock.then(() => processMessage(runtime, socket, msg, text, log));
	locks.set(lockKey, currentLock);
	try {
		await currentLock;
	} finally {
		// Only delete if we're still the latest in the map; otherwise
		// a newer message would have its own lock.
		if (locks.get(lockKey) === currentLock) locks.delete(lockKey);
	}
}

/** Process a single inbound message: either route /setMain /
 *  /cancelMain (which mutate the shared feishu.json file) OR run a
 *  session.prompt. The /setMain and /cancelMain paths run inside the
 *  per-chatId lock so concurrent admin commands from different chats
 *  can't lose writes. */
async function processMessage(
	runtime: AgentSessionRuntimeLike,
	socket: FeishuSocket,
	msg: FeishuInboundMessage,
	text: string,
	log: (m: string) => void,
): Promise<void> {
	// Admin commands persist to the shared feishu.json — wrap in their
	// own try/catch so a sendText failure doesn't leave the bot hanging.
	if (SET_MAIN_RE.test(text)) {
		try {
			setMainChatId(msg.chatId);
			await socket.sendText(msg.chatId, "已设置当前 chat 为 mainChatId。");
		} catch (err) {
			log(`/setMain failed: ${err instanceof Error ? err.message : String(err)}`);
		}
		return;
	}
	if (CANCEL_MAIN_RE.test(text)) {
		try {
			clearMainChatId();
			await socket.sendText(msg.chatId, "已取消当前 mainChatId 设置。");
		} catch (err) {
			log(`/cancelMain failed: ${err instanceof Error ? err.message : String(err)}`);
		}
		return;
	}

	const session = runtime.session;
	const unsubscribe = session.subscribe(() => {
		/* we just want agent_end; the state read happens after prompt resolves */
	});
	try {
		await session.prompt(text, { source: "feishu" });
	} finally {
		unsubscribe();
	}
	const reply = extractReplyText(session.state.messages);
	if (!reply) {
		log(`no reply text for messageId=${msg.messageId}`);
		return;
	}
	try {
		await socket.sendText(msg.chatId, reply);
	} catch (err) {
		log(`sendText failed for chatId=${msg.chatId}: ${err instanceof Error ? err.message : String(err)}`);
	}
}

function setMainChatId(chatId: string): void {
	const existing = readFeishuConfig();
	if (existing) {
		writeFeishuConfig({ ...existing, mainChatId: chatId });
	} else {
		// No existing config — we shouldn't have started without creds,
		// but be defensive and write a minimal one.
		writeFeishuConfig({ appId: "", appSecret: "", mainChatId: chatId });
	}
}

function clearMainChatId(): void {
	const existing = readFeishuConfig();
	if (!existing) return;
	const { mainChatId: _ignored, ...rest } = existing;
	writeFeishuConfig(rest);
}

/** Walk the trailing assistant messages and concatenate text parts. */
export function extractReplyText(messages: ReadonlyArray<AgentMessageLike> | AgentMessageLike[]): string {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (!m || m.role !== "assistant") continue;
		if (typeof m.content === "string" && m.content.trim()) return m.content;
		if (Array.isArray(m.content)) {
			const joined = m.content
				.filter(isTextPart)
				.map((p) => p.text)
				.join("");
			if (joined.trim()) return joined;
		}
	}
	return "";
}

/** Type guard: narrow an unknown array element to a text content part. */
function isTextPart(p: unknown): p is { type: "text"; text: string } {
	return (
		!!p &&
		typeof p === "object" &&
		(p as { type?: unknown }).type === "text" &&
		typeof (p as { text?: unknown }).text === "string"
	);
}
