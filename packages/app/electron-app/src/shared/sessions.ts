import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { SessionId, SessionInfo } from "./api";

/** In-memory representation of a session used by SessionStore. */
export interface InternalSession {
	id: SessionId;
	name: string;
	cwd: string;
	createdAt: number;
	modifiedAt: number;
	/**
	 * Absolute path to the on-disk JSONL session file. Set when the
	 * session is loaded from disk via scanSessionDir; remains undefined
	 * for sessions minted in the current process until they round-trip
	 * to disk (Pi handles that itself on the next prompt).
	 */
	sessionFile?: string;
}

/** Pure function used by tests; the store calls this then sorts. */
export function toSessionInfo(s: InternalSession, messageCount: number, firstMessage: string): SessionInfo {
	return {
		id: s.id,
		name: s.name,
		cwd: s.cwd,
		createdAt: s.createdAt,
		modifiedAt: s.modifiedAt,
		messageCount,
		firstMessage,
		sessionFile: s.sessionFile,
	};
}

/** Sort by modifiedAt desc - latest first. */
export function sortSessions(infos: SessionInfo[]): SessionInfo[] {
	return [...infos].sort((a, b) => b.modifiedAt - a.modifiedAt);
}

/**
 * Encode a cwd into Pi's default session directory name.
 *
 * Pi uses `--<cwd with leading slash + slashes + colons replaced by dashes>--`
 * (see `packages/coding-agent/src/core/session-manager.ts` `getDefaultSessionDirPath`).
 * Duplicated here so the Electron main process does not have to import the
 * ESM-only Pi packages.
 */
export function encodeProjectDir(cwd: string): string {
	const trimmed = cwd.startsWith("/") || cwd.startsWith("\\") ? cwd.slice(1) : cwd;
	return `--${trimmed.replace(/[/\\:]/g, "-")}--`;
}

/** Compute the absolute path of Pi's default session directory for `cwd`. */
export function defaultSessionDir(homedir: string, cwd: string): string {
	return join(homedir, ".pi", "agent", "sessions", encodeProjectDir(cwd));
}

// ---------------------------------------------------------------------------
// Disk scanning
// ---------------------------------------------------------------------------

interface RawSessionEntry {
	type?: string;
	id?: string;
	timestamp?: string;
	cwd?: string;
	/** session_info entries may set a name. */
	name?: string;
	/** message entries wrap a `message` payload. */
	message?: {
		role?: string;
		content?: string | Array<{ type?: string; text?: string }>;
	};
}

function extractText(message: RawSessionEntry["message"]): string {
	if (!message) return "";
	const content = message.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((c) => c.type === "text" && typeof c.text === "string")
		.map((c) => c.text ?? "")
		.join("");
}

function getMessageActivityTime(entry: RawSessionEntry): number | undefined {
	const ts = entry.timestamp;
	if (typeof ts !== "string") return undefined;
	const t = new Date(ts).getTime();
	return Number.isNaN(t) ? undefined : t;
}

interface ParsedContents {
	header: RawSessionEntry | null;
	name: string | undefined;
	messageCount: number;
	firstMessage: string;
	lastActivity: number | undefined;
	messages: ParsedHistoryEntry[];
}

function parseSessionContents(raw: string): ParsedContents {
	const lines = raw.split(/\r?\n/);
	let header: RawSessionEntry | null = null;
	let name: string | undefined;
	let messageCount = 0;
	let firstMessage = "";
	let lastActivity: number | undefined;
	const messages: ParsedHistoryEntry[] = [];

	for (const line of lines) {
		if (!line.trim()) continue;
		let entry: RawSessionEntry;
		try {
			entry = JSON.parse(line) as RawSessionEntry;
		} catch {
			// Corrupt line — skip and keep going so one bad entry doesn't
			// lose the entire session.
			continue;
		}
		if (!header) {
			if (entry.type !== "session" || typeof entry.id !== "string") {
				return { header: null, name: undefined, messageCount: 0, firstMessage: "", lastActivity: undefined, messages: [] };
			}
			header = entry;
			continue;
		}
		if (entry.type === "session_info") {
			const trimmed = entry.name?.trim();
			if (trimmed) name = trimmed;
		}
		if (entry.type !== "message") continue;
		messageCount += 1;
		const ts = getMessageActivityTime(entry);
		if (typeof ts === "number") {
			lastActivity = Math.max(lastActivity ?? 0, ts);
		}
		const text = extractText(entry.message);
		if (!text) continue;
		const role = entry.message?.role;
		if (!firstMessage && role === "user") {
			firstMessage = text;
		}
		if ((role === "user" || role === "assistant") && typeof entry.id === "string") {
			messages.push({ id: entry.id, role, content: text, timestamp: typeof ts === "number" ? ts : Date.now() });
		}
	}

	return { header, name, messageCount, firstMessage, lastActivity, messages };
}

/** Parse a single session JSONL file. Pure (reads from disk via `fs.readFileSync`). */
export function parseSessionFile(filePath: string): SessionInfo | null {
	let raw: string;
	try {
		raw = readFileSync(filePath, "utf8");
	} catch {
		return null;
	}
	const { header, name, messageCount, firstMessage, lastActivity } = parseSessionContents(raw);
	if (!header || typeof header.id !== "string") return null;
	const headerTime = typeof header.timestamp === "string" ? new Date(header.timestamp).getTime() : NaN;
	const createdAt = Number.isNaN(headerTime) ? 0 : headerTime;
	const modifiedAt = typeof lastActivity === "number" && lastActivity > 0 ? lastActivity : createdAt;

	return {
		id: header.id,
		name: name ?? "Untitled",
		cwd: typeof header.cwd === "string" ? header.cwd : "",
		createdAt,
		modifiedAt,
		messageCount,
		firstMessage: firstMessage || "",
		sessionFile: filePath,
	};
}

interface ParsedHistoryEntry {
	id: string;
	role: "user" | "assistant";
	content: string;
	timestamp: number;
}

/**
 * Read the message history of a session JSONL file. Returns
 * `user` / `assistant` messages in file order. Tolerant of corrupt
 * lines: a single bad entry does not lose the whole history.
 */
export function parseSessionHistory(filePath: string): ParsedHistoryEntry[] {
	let raw: string;
	try {
		raw = readFileSync(filePath, "utf8");
	} catch {
		return [];
	}
	const { messages } = parseSessionContents(raw);
	return messages;
}

/**
 * Scan a Pi session directory (e.g. `~/.pi/agent/sessions/--cwd--/`) and
 * return one `SessionInfo` per `.jsonl` file. Tolerant: missing dir /
 * corrupt files return empty / skip, never throw. Sorted by modifiedAt desc.
 */
export function scanSessionDir(dir: string): SessionInfo[] {
	let entries: string[];
	try {
		if (!existsSync(dir)) return [];
		entries = readdirSync(dir);
	} catch {
		return [];
	}
	const results: SessionInfo[] = [];
	for (const name of entries) {
		if (!name.endsWith(".jsonl")) continue;
		const filePath = join(dir, name);
		const info = parseSessionFile(filePath);
		if (info) results.push(info);
	}
	return results.sort((a, b) => b.modifiedAt - a.modifiedAt);
}
