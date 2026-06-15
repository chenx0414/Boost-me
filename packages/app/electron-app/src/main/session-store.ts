/**
 * SessionStore - the renderer-facing session manager.
 *
 * Wraps a PiClient instance and adds:
 *   - a default "fallback" session that always exists, so the UI is never empty
 *   - caching of SessionInfo so list calls are cheap
 *   - in-memory chat history (delegated to PiClient)
 *
 * The store is process-local; persistence is delegated to Pi's SessionManager
 * on disk for the SDK-backed client.
 */

import type { PiClient } from "./pi-client";
import type { ChatMessage, SessionId, SessionInfo } from "../shared/api";

export interface SessionStoreOptions {
	fallbackName?: string;
	cwd: string;
}

export class SessionStore {
	private cache: Map<SessionId, SessionInfo> = new Map();
	private activeId: SessionId | null = null;
	private readonly client: PiClient;
	private readonly fallbackName: string;
	private readonly cwd: string;

	constructor(client: PiClient, options: SessionStoreOptions) {
		this.client = client;
		this.fallbackName = options.fallbackName ?? "New chat";
		this.cwd = options.cwd;
	}

	async initialize(): Promise<SessionInfo> {
		const existing = await this.client.listSessions();
		for (const info of existing) {
			this.cache.set(info.id, info);
		}
		if (existing.length === 0) {
			const created = await this.client.createSession(this.fallbackName);
			this.cache.set(created.id, created);
			this.activeId = created.id;
			return created;
		}
		const first = existing[0];
		if (!first) {
			throw new Error("SessionStore.initialize: empty session list");
		}
		this.activeId = first.id;
		return first;
	}

	async list(): Promise<SessionInfo[]> {
		// The client may also know about in-memory sessions (e.g. freshly
		// created fallbacks that haven't been persisted yet). Ask the
		// client for the full list — implementations are responsible for
		// merging persisted + in-memory state.
		const infos = await this.client.listSessions();
		this.cache.clear();
		for (const info of infos) {
			this.cache.set(info.id, info);
		}
		return [...infos].sort((a, b) => b.modifiedAt - a.modifiedAt);
	}

	getActive(): SessionId | null {
		return this.activeId;
	}

	async setActive(id: SessionId): Promise<SessionInfo> {
		const cached = this.cache.get(id);
		if (cached) {
			this.activeId = id;
			return cached;
		}
		const info = await this.client.openSession(id);
		this.cache.set(id, info);
		this.activeId = id;
		return info;
	}

	async create(name?: string): Promise<SessionInfo> {
		const info = await this.client.createSession(name ?? this.fallbackName);
		this.cache.set(info.id, info);
		this.activeId = info.id;
		return info;
	}

	async delete(id: SessionId): Promise<void> {
		await this.client.deleteSession(id);
		this.cache.delete(id);
		if (this.activeId === id) {
			this.activeId = null;
		}
		// Always keep at least one session alive for the UI.
		if (this.cache.size === 0) {
			const created = await this.client.createSession(this.fallbackName);
			this.cache.set(created.id, created);
			this.activeId = created.id;
		}
	}

	async rename(id: SessionId, name: string): Promise<SessionInfo> {
		await this.client.renameSession(id, name);
		const cached = this.cache.get(id);
		const updated: SessionInfo = {
			id,
			name,
			cwd: cached?.cwd ?? this.cwd,
			createdAt: cached?.createdAt ?? Date.now(),
			modifiedAt: Date.now(),
			messageCount: cached?.messageCount ?? 0,
			firstMessage: cached?.firstMessage ?? "",
		};
		this.cache.set(id, updated);
		return updated;
	}

	async history(id: SessionId): Promise<ChatMessage[]> {
		return this.client.getHistory(id);
	}

	async send(id: SessionId, content: string): Promise<void> {
		const trimmed = content.trim();
		if (trimmed.length === 0) {
			throw new Error("Cannot send an empty message");
		}
		if (this.activeId !== id) {
			await this.setActive(id);
		}
		await this.client.prompt(id, trimmed);
	}

	async abort(id: SessionId): Promise<void> {
		await this.client.abort(id);
	}
}
