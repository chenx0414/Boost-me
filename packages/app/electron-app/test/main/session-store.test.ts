import { describe, expect, it } from "vitest";
import { SessionStore } from "../../src/main/session-store";
import type { PiClient } from "../../src/main/pi-client";
import type { ChatMessage, ChatUpdateEvent, PiStatus, SessionId, SessionInfo } from "../../src/shared/api";

class FakePiClient implements PiClient {
	public sessions: Map<SessionId, SessionInfo> = new Map();
	public history: Map<SessionId, ChatMessage[]> = new Map();
	public prompts: Array<{ id: SessionId; content: string }> = [];
	public observers: Set<(e: ChatUpdateEvent) => void> = new Set();
	public status: PiStatus = {
		provider: "fake",
		modelId: "fake-model",
		thinkingLevel: "medium",
		sessionId: null,
		sessionFile: null,
		hasCredential: true,
	};
	private counter = 0;

	async listSessions(): Promise<SessionInfo[]> {
		return [...this.sessions.values()].sort((a, b) => b.modifiedAt - a.modifiedAt);
	}

	async createSession(name?: string): Promise<SessionInfo> {
		this.counter += 1;
		const id = `sess-${this.counter}`;
		const info: SessionInfo = {
			id,
			name: name ?? "Untitled",
			cwd: "/test",
			createdAt: Date.now(),
			modifiedAt: Date.now(),
			messageCount: 0,
			firstMessage: "",
		};
		this.sessions.set(id, info);
		this.history.set(id, []);
		return info;
	}

	async openSession(id: SessionId): Promise<SessionInfo> {
		const s = this.sessions.get(id);
		if (!s) throw new Error("not found");
		this.status = { ...this.status, sessionId: id };
		return s;
	}

	async deleteSession(id: SessionId): Promise<void> {
		this.sessions.delete(id);
		this.history.delete(id);
	}

	async renameSession(id: SessionId, name: string): Promise<void> {
		const s = this.sessions.get(id);
		if (!s) throw new Error("not found");
		this.sessions.set(id, { ...s, name, modifiedAt: Date.now() });
	}

	getStatus(): PiStatus {
		return this.status;
	}

	async getHistory(id: SessionId): Promise<ChatMessage[]> {
		return [...(this.history.get(id) ?? [])];
	}

	async prompt(id: SessionId, content: string): Promise<void> {
		this.prompts.push({ id, content });
		const existing = this.history.get(id) ?? [];
		this.history.set(id, [
			...existing,
			{ id: `u-${existing.length + 1}`, role: "user", content, createdAt: Date.now() },
		]);
	}

	async abort(_id: SessionId): Promise<void> {
		// no-op
	}

	onUpdate(observer: (event: ChatUpdateEvent) => void): () => void {
		this.observers.add(observer);
		return () => {
			this.observers.delete(observer);
		};
	}

	async dispose(): Promise<void> {
		this.observers.clear();
	}
}

describe("SessionStore", () => {
	it("initialize creates a fallback session when none exist", async () => {
		const client = new FakePiClient();
		const store = new SessionStore(client, { cwd: "/test" });
		const first = await store.initialize();
		expect(first.id).toBeTruthy();
		expect(store.getActive()).toBe(first.id);
	});

	it("initialize picks the first existing session (sorted by modifiedAt desc)", async () => {
		const client = new FakePiClient();
		// Seed in a deterministic order with explicit modifiedAt to avoid
		// relying on Date.now() resolution.
		const now = Date.now();
		client.sessions.set("a", {
			id: "a",
			name: "alpha",
			cwd: "/t",
			createdAt: now - 100,
			modifiedAt: now - 100,
			messageCount: 0,
			firstMessage: "",
		});
		client.sessions.set("b", {
			id: "b",
			name: "beta",
			cwd: "/t",
			createdAt: now,
			modifiedAt: now,
			messageCount: 0,
			firstMessage: "",
		});
		const store = new SessionStore(client, { cwd: "/test" });
		const first = await store.initialize();
		expect(first.name).toBe("beta");
	});

	it("list returns sessions sorted by modifiedAt desc", async () => {
		const client = new FakePiClient();
		await client.createSession("a");
		await new Promise((r) => setTimeout(r, 5));
		await client.createSession("b");
		const store = new SessionStore(client, { cwd: "/test" });
		const list = await store.list();
		expect(list.map((s) => s.name)).toEqual(["b", "a"]);
	});

	it("setActive updates the active id", async () => {
		const client = new FakePiClient();
		const a = await client.createSession("a");
		const store = new SessionStore(client, { cwd: "/test" });
		await store.setActive(a.id);
		expect(store.getActive()).toBe(a.id);
	});

	it("create sets the new session as active", async () => {
		const client = new FakePiClient();
		const store = new SessionStore(client, { cwd: "/test" });
		const created = await store.create("My chat");
		expect(store.getActive()).toBe(created.id);
		expect(created.name).toBe("My chat");
	});

	it("delete on the last session creates a fallback", async () => {
		const client = new FakePiClient();
		const store = new SessionStore(client, { cwd: "/test" });
		const only = await store.create("only");
		const listBefore = await store.list();
		expect(listBefore).toHaveLength(1);
		await store.delete(only.id);
		const listAfter = await store.list();
		expect(listAfter).toHaveLength(1); // one fallback remains
		expect(store.getActive()).not.toBeNull();
		expect(listAfter[0]?.id).not.toBe(only.id);
	});

	it("rename updates the cached info", async () => {
		const client = new FakePiClient();
		const store = new SessionStore(client, { cwd: "/test" });
		const s = await store.create("old");
		const updated = await store.rename(s.id, "new");
		expect(updated.name).toBe("new");
		const list = await store.list();
		expect(list.find((x) => x.id === s.id)?.name).toBe("new");
	});

	it("send routes content to the client", async () => {
		const client = new FakePiClient();
		const store = new SessionStore(client, { cwd: "/test" });
		const s = await store.create("s");
		await store.send(s.id, "hello");
		expect(client.prompts).toEqual([{ id: s.id, content: "hello" }]);
	});

	it("send rejects empty content", async () => {
		const client = new FakePiClient();
		const store = new SessionStore(client, { cwd: "/test" });
		const s = await store.create("s");
		await expect(store.send(s.id, "   ")).rejects.toThrow();
	});
});
