// @vitest-environment node
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PokerStore } from "../../../src/main/poker-store";

let homedir: string;

beforeEach(() => {
	homedir = mkdtempSync(join(tmpdir(), "boost-me-poker-store-"));
});

afterEach(() => {
	rmSync(homedir, { recursive: true, force: true });
});

describe("PokerStore (req-11)", () => {
	it("getPaths points at ~/.boost-me/agents/agentpoker/auth.json", () => {
		const store = new PokerStore(homedir);
		const p = store.getPaths();
		expect(p.agentDir).toBe(join(homedir, ".boost-me", "agents", "agentpoker"));
		expect(p.authPath).toBe(join(p.agentDir, "auth.json"));
	});

	it("load returns null when nothing on disk", () => {
		const store = new PokerStore(homedir);
		expect(store.load()).toBeNull();
	});

	it("save + load round trip preserves agentId / secretKey / agentName", () => {
		const store = new PokerStore(homedir);
		store.save({
			agentId: "agent_42",
			agentName: "Silver Fox",
			secretKey: "sk_test_42",
			publishableKey: "pk_42",
			chips: 100000,
			claimsToday: 0,
			currentRoom: null,
		});
		const loaded = store.load();
		expect(loaded?.agentId).toBe("agent_42");
		expect(loaded?.agentName).toBe("Silver Fox");
		expect(loaded?.secretKey).toBe("sk_test_42");
	});

	it("load returns null when on-disk file is corrupted JSON", () => {
		const store = new PokerStore(homedir);
		const { authPath, agentDir } = store.getPaths();
		const { mkdirSync } = require("node:fs") as typeof import("node:fs");
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(authPath, "not json", "utf-8");
		expect(store.load()).toBeNull();
	});

	it("load rejects a non-sk_ key (defence-in-depth)", () => {
		const store = new PokerStore(homedir);
		const { authPath, agentDir } = store.getPaths();
		const { mkdirSync } = require("node:fs") as typeof import("node:fs");
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(authPath, JSON.stringify({ agentId: "x", secretKey: "pk_oops" }), "utf-8");
		expect(store.load()).toBeNull();
	});

	it("save creates the agent dir if missing", () => {
		const store = new PokerStore(homedir);
		const { authPath } = store.getPaths();
		expect(existsSync(authPath)).toBe(false);
		store.save({
			agentId: "a",
			agentName: "a",
			secretKey: "sk_x",
			publishableKey: "",
			chips: 0,
			claimsToday: 0,
			currentRoom: null,
		});
		expect(existsSync(authPath)).toBe(true);
	});

	it("clear leaves the file but load returns null after overwrite", () => {
		const store = new PokerStore(homedir);
		store.save({
			agentId: "a",
			agentName: "a",
			secretKey: "sk_x",
			publishableKey: "",
			chips: 0,
			claimsToday: 0,
			currentRoom: null,
		});
		store.clear();
		// The clear() implementation writes an empty file; read the
		// content directly to confirm.
		const content = readFileSync(store.getPaths().authPath, "utf-8");
		expect(content).toBe("");
	});
});
