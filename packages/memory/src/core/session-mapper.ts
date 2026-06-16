import { createHash } from "node:crypto";
import { relative, resolve } from "node:path";

export interface MemorySessionSource {
	getSessionFile(): string | undefined;
	getSessionId(): string;
}

export function mapSessionToMemoryKey(sessionManager: MemorySessionSource, cwd: string): string {
	const sessionFile = sessionManager.getSessionFile();
	const source = sessionFile ? relative(resolve(cwd), resolve(sessionFile)) : sessionManager.getSessionId();
	const normalized = source.replaceAll("\\", "/");
	const digest = createHash("sha256").update(normalized).digest("hex").slice(0, 16);
	return `pi_${digest}`;
}

export function getSessionId(sessionManager: MemorySessionSource): string {
	return sessionManager.getSessionId();
}
