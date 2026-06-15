import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { runFeishuChatBotMode, extractReplyText } from "./feishu-chat-bot.ts";
import { makeFakeFeishuSocket, makeFakeSession } from "./feishu-chat-bot.fakes.ts";

const ENV_KEY = "PI_CODING_AGENT_DIR";
let tmpDir: string;

beforeEach(() => {
	tmpDir = mkdtempSync(join(tmpdir(), "feishu-chatbot-test-"));
	process.env[ENV_KEY] = tmpDir;
	// default creds
	process.env.FEISHU_APP_ID = "cli_test";
	process.env.FEISHU_APP_SECRET = "sec_test";
});

afterEach(() => {
	rmSync(tmpDir, { recursive: true, force: true });
	delete process.env[ENV_KEY];
	delete process.env.FEISHU_APP_ID;
	delete process.env.FEISHU_APP_SECRET;
});

describe("runFeishuChatBotMode — credential loading", () => {
	test("missing creds → exits 1 with error log", async () => {
		delete process.env.FEISHU_APP_ID;
		delete process.env.FEISHU_APP_SECRET;
		const logs: string[] = [];
		const fake = makeFakeFeishuSocket();
		const session = makeFakeSession([]);
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation(((code?: number) => {
				throw new Error(`__exit__${code ?? ""}`);
			}) as never);

		await expect(
			runFeishuChatBotMode(session.runtime as never, {
				createSocket: (() => fake) as never,
				log: (m) => logs.push(m),
			}),
		).rejects.toThrow(/__exit__1/);
		expect(logs.join("\n")).toMatch(/missing credentials/);
		exitSpy.mockRestore();
	});
});

describe("runFeishuChatBotMode — message handling", () => {
	test("inbound text → session.prompt + reply text sent back", async () => {
		const fake = makeFakeFeishuSocket();
		const session = makeFakeSession(["Hello back!"]);
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation(((code?: number) => {
				throw new Error(`__exit__${code ?? ""}`);
			}) as never);

		const promise = runFeishuChatBotMode(session.runtime as never, {
			createSocket: (() => fake) as never,
		});

		// wait for the bot to wire up
		await new Promise((r) => setImmediate(r));
		fake.emitMessage({
			chatId: "oc_chat1",
			chatType: "p2p",
			senderId: "ou_user1",
			messageId: "om_msg1",
			text: "hello",
		});

		// Wait for the prompt+reply to complete
		await new Promise((r) => setTimeout(r, 20));

		expect(session.promptSpy).toHaveBeenCalledWith("hello", { source: "feishu" });
		expect(fake.sentTexts).toEqual([{ chatId: "oc_chat1", text: "Hello back!" }]);

		// Now trigger shutdown
		process.emit("SIGTERM" as NodeJS.Signals);
		await expect(promise).rejects.toThrow(/__exit__0/);
		expect(session.runtime.dispose).toHaveBeenCalled();
		expect(fake.stateListeners.length).toBeGreaterThan(0);
		exitSpy.mockRestore();
	});

	test("/setMain persists mainChatId to feishu config", async () => {
		writeFileSync(join(tmpDir, "feishu.json"), JSON.stringify({ appId: "a", appSecret: "b" }));
		const fake = makeFakeFeishuSocket();
		const session = makeFakeSession([]);
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation(((code?: number) => {
				throw new Error(`__exit__${code ?? ""}`);
			}) as never);
		const promise = runFeishuChatBotMode(session.runtime as never, {
			createSocket: (() => fake) as never,
		});
		await new Promise((r) => setImmediate(r));
		fake.emitMessage({
			chatId: "oc_main",
			chatType: "p2p",
			senderId: "ou_user1",
			messageId: "om_set",
			text: "/setMain",
		});
		await new Promise((r) => setTimeout(r, 20));

		const updated = JSON.parse(
			require("node:fs").readFileSync(join(tmpDir, "feishu.json"), "utf-8"),
		);
		expect(updated.mainChatId).toBe("oc_main");
		expect(session.promptSpy).not.toHaveBeenCalled();

		process.emit("SIGTERM" as NodeJS.Signals);
		await expect(promise).rejects.toThrow(/__exit__0/);
		exitSpy.mockRestore();
	});

	test("/cancelMain strips mainChatId from feishu config", async () => {
		writeFileSync(
			join(tmpDir, "feishu.json"),
			JSON.stringify({ appId: "a", appSecret: "b", mainChatId: "oc_old" }),
		);
		const fake = makeFakeFeishuSocket();
		const session = makeFakeSession([]);
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation(((code?: number) => {
				throw new Error(`__exit__${code ?? ""}`);
			}) as never);
		const promise = runFeishuChatBotMode(session.runtime as never, {
			createSocket: (() => fake) as never,
		});
		await new Promise((r) => setImmediate(r));
		fake.emitMessage({
			chatId: "oc_main",
			chatType: "p2p",
			senderId: "ou_user1",
			messageId: "om_cancel",
			text: "/cancelMain",
		});
		await new Promise((r) => setTimeout(r, 20));

		const updated = JSON.parse(
			require("node:fs").readFileSync(join(tmpDir, "feishu.json"), "utf-8"),
		);
		expect(updated.mainChatId).toBeUndefined();
		expect(session.promptSpy).not.toHaveBeenCalled();

		process.emit("SIGTERM" as NodeJS.Signals);
		await expect(promise).rejects.toThrow(/__exit__0/);
		exitSpy.mockRestore();
	});

	test("two messages in same chat processed serially (lock)", async () => {
		const fake = makeFakeFeishuSocket();
		// Two scripted replies (one per message)
		const session = makeFakeSession(["first reply", "second reply"]);
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation(((code?: number) => {
				throw new Error(`__exit__${code ?? ""}`);
			}) as never);

		const promise = runFeishuChatBotMode(session.runtime as never, {
			createSocket: (() => fake) as never,
		});
		await new Promise((r) => setImmediate(r));
		fake.emitMessage({
			chatId: "oc_chat_lock",
			chatType: "p2p",
			senderId: "ou_user1",
			messageId: "om_a",
			text: "first",
		});
		fake.emitMessage({
			chatId: "oc_chat_lock",
			chatType: "p2p",
			senderId: "ou_user1",
			messageId: "om_b",
			text: "second",
		});
		await new Promise((r) => setTimeout(r, 30));

		// Reply order matches the prompt order
		expect(session.promptSpy.mock.calls[0]?.[0]).toBe("first");
		expect(session.promptSpy.mock.calls[1]?.[0]).toBe("second");
		expect(fake.sentTexts.map((s) => s.text)).toEqual(["first reply", "second reply"]);

		process.emit("SIGTERM" as NodeJS.Signals);
		await expect(promise).rejects.toThrow(/__exit__0/);
		exitSpy.mockRestore();
	});

	test("empty inbound text is ignored (no prompt, no reply)", async () => {
		const fake = makeFakeFeishuSocket();
		const session = makeFakeSession([]);
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation(((code?: number) => {
				throw new Error(`__exit__${code ?? ""}`);
			}) as never);
		const promise = runFeishuChatBotMode(session.runtime as never, {
			createSocket: (() => fake) as never,
		});
		await new Promise((r) => setImmediate(r));
		fake.emitMessage({
			chatId: "oc_chat1",
			chatType: "p2p",
			senderId: "ou_user1",
			messageId: "om_blank",
			text: "   ",
		});
		await new Promise((r) => setTimeout(r, 10));
		expect(session.promptSpy).not.toHaveBeenCalled();
		expect(fake.sentTexts).toEqual([]);

		process.emit("SIGTERM" as NodeJS.Signals);
		await expect(promise).rejects.toThrow(/__exit__0/);
		exitSpy.mockRestore();
	});

	test("WS state transitions are logged (at minimum once on connect)", async () => {
		const fake = makeFakeFeishuSocket();
		const session = makeFakeSession([]);
		const logs: string[] = [];
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation(((code?: number) => {
				throw new Error(`__exit__${code ?? ""}`);
			}) as never);
		const promise = runFeishuChatBotMode(session.runtime as never, {
			createSocket: (() => fake) as never,
			log: (m) => logs.push(m),
		});
		await new Promise((r) => setImmediate(r));
		fake.emitState("connected");
		await new Promise((r) => setTimeout(r, 5));
		expect(logs.join("\n")).toMatch(/state=connected/);
		process.emit("SIGTERM" as NodeJS.Signals);
		await expect(promise).rejects.toThrow(/__exit__0/);
		exitSpy.mockRestore();
	});

	test("SIGTERM → runtime.dispose() + exit 0", async () => {
		const fake = makeFakeFeishuSocket();
		const session = makeFakeSession([]);
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation(((code?: number) => {
				throw new Error(`__exit__${code ?? ""}`);
			}) as never);
		const promise = runFeishuChatBotMode(session.runtime as never, {
			createSocket: (() => fake) as never,
		});
		await new Promise((r) => setImmediate(r));
		process.emit("SIGTERM" as NodeJS.Signals);
		await expect(promise).rejects.toThrow(/__exit__0/);
		expect(session.runtime.dispose).toHaveBeenCalled();
		exitSpy.mockRestore();
	});
});

describe("extractReplyText", () => {
	test("returns empty when no messages", () => {
		expect(extractReplyText([])).toBe("");
	});

	test("returns trailing assistant string content", () => {
		expect(
			extractReplyText([
				{ role: "user", content: "hi" },
				{ role: "assistant", content: "hello!" },
			]),
		).toBe("hello!");
	});

	test("joins assistant text parts when content is an array", () => {
		expect(
			extractReplyText([
				{ role: "assistant", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] },
			]),
		).toBe("ab");
	});

	test("ignores non-text parts in the array", () => {
		expect(
			extractReplyText([
				{
					role: "assistant",
					content: [
						{ type: "text", text: "ok " },
						{ type: "tool_use", text: "ignore me" },
					],
				},
			]),
		).toBe("ok ");
	});
});
