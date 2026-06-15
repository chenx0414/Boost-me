import type { SessionId, SessionInfo } from "./api";

/** In-memory representation of a session used by SessionStore. */
export interface InternalSession {
	id: SessionId;
	name: string;
	cwd: string;
	createdAt: number;
	modifiedAt: number;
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
	};
}

/** Sort by modifiedAt desc - latest first. */
export function sortSessions(infos: SessionInfo[]): SessionInfo[] {
	return [...infos].sort((a, b) => b.modifiedAt - a.modifiedAt);
}
