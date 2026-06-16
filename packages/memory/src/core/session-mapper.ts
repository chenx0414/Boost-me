import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve, sep } from "node:path";

export interface MemorySessionSource {
	getSessionFile(): string | undefined;
	getSessionId(): string;
}

export function mapSessionToMemoryKey(sessionManager: MemorySessionSource, cwd: string): string {
	const sessionFile = sessionManager.getSessionFile();
	let source: string;
	if (!sessionFile) {
		source = sessionManager.getSessionId();
	} else {
		try {
			const rel = relative(resolve(cwd), resolve(sessionFile));
			if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
				source = sessionManager.getSessionId();
			} else {
				source = rel;
			}
		} catch {
			// path.relative throws on Windows when the two paths are on different drives.
			source = sessionManager.getSessionId();
		}
	}
	const normalized = source.replaceAll("\\", "/").replaceAll(sep, "/");
	const digest = createHash("sha256").update(normalized).digest("hex").slice(0, 16);
	return `pi_${digest}`;
}

export function getSessionId(sessionManager: MemorySessionSource): string {
	return sessionManager.getSessionId();
}
