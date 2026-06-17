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

describe("runFeishuChatBotMode — error handling", () => {
	test("sendText failure on normal reply → logged, bot does not crash, next message still works", async () => {
		const fake = makeFakeFeishuSocket();
		const session = makeFakeSession([]);
		const logs: string[] = [];
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation(((code?: number) => {
				throw new Error(`__exit__${code ?? ""}`);
			}) as never);

		// Drive scripted replies directly via the messages array; this
		// avoids the shift() consumption issue across two prompts.
		const replies = ["will fail to send", "again"];
		session.promptSpy.mockImplementation(async (text: string) => {
			const reply = replies.shift() ?? "(no scripted reply)";
			session.messages.push({ role: "user", content: text });
			session.messages.push({ role: "assistant", content: reply });
		});

		// First reply's sendText throws; second succeeds.
		fake.sendTextShouldFail = (_chatId, text) =>
			text === "will fail to send" ? "feishu: 99991663 token revoked" : null;

		const promise = runFeishuChatBotMode(session.runtime as never, {
			createSocket: (() => fake) as never,
			log: (m) => logs.push(m),
		});
		await new Promise((r) => setImmediate(r));

		// First message: sendText throws on the reply.
		fake.emitMessage({
			chatId: "oc_chat_err",
			chatType: "p2p",
			senderId: "ou_user1",
			messageId: "om_first",
			text: "hi",
		});
		await new Promise((r) => setTimeout(r, 20));

		// Second message: scripted reply succeeds.
		fake.emitMessage({
			chatId: "oc_chat_err",
			chatType: "p2p",
			senderId: "ou_user1",
			messageId: "om_second",
			text: "again",
		});
		await new Promise((r) => setTimeout(r, 20));

		// Bot must still be alive: prompt was called twice, only the
		// successful reply made it into sentTexts, and the failure was logged.
		expect(session.promptSpy).toHaveBeenCalledTimes(2);
		expect(fake.sentTexts.map((s) => s.text)).toEqual(["again"]);
		expect(logs.join("\n")).toMatch(/sendText failed for chatId=oc_chat_err.*99991663/);

		process.emit("SIGTERM" as NodeJS.Signals);
		await expect(promise).rejects.toThrow(/__exit__0/);
		exitSpy.mockRestore();
	});

	test("sendText failure on /setMain → logged, mainChatId was already persisted, reply skipped", async () => {
		writeFileSync(join(tmpDir, "feishu.json"), JSON.stringify({ appId: "a", appSecret: "b" }));
		const fake = makeFakeFeishuSocket();
		const session = makeFakeSession([]);
		const logs: string[] = [];
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation(((code?: number) => {
				throw new Error(`__exit__${code ?? ""}`);
			}) as never);

		// Confirmation reply fails; setMain write itself succeeds.
		fake.sendTextShouldFail = () => "feishu: network timeout";

		const promise = runFeishuChatBotMode(session.runtime as never, {
			createSocket: (() => fake) as never,
			log: (m) => logs.push(m),
		});
		await new Promise((r) => setImmediate(r));

		fake.emitMessage({
			chatId: "oc_admin",
			chatType: "p2p",
			senderId: "ou_admin",
			messageId: "om_set_fail",
			text: "/setMain",
		});
		await new Promise((r) => setTimeout(r, 20));

		const updated = JSON.parse(
			require("node:fs").readFileSync(join(tmpDir, "feishu.json"), "utf-8"),
		);
		// The persistence already happened (the spec says /setMain should
		// not be rolled back if the reply fails — mainChatId is the source
		// of truth, the reply is just for UX).
		expect(updated.mainChatId).toBe("oc_admin");
		expect(session.promptSpy).not.toHaveBeenCalled();
		expect(fake.sentTexts).toEqual([]);
		expect(logs.join("\n")).toMatch(/\/setMain failed.*network timeout/);

		process.emit("SIGTERM" as NodeJS.Signals);
		await expect(promise).rejects.toThrow(/__exit__0/);
		exitSpy.mockRestore();
	});

	test("session.prompt failure → logged via handleMessage catch, bot keeps running", async () => {
		const fake = makeFakeFeishuSocket();
		// First prompt throws; second (same session.scriptedReplies) still works
		// because we use the options-form to scope the throw to a single message.
		const session = makeFakeSession(["ok"]);
		const logs: string[] = [];
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation(((code?: number) => {
				throw new Error(`__exit__${code ?? ""}`);
			}) as never);

		let promptCalls = 0;
		const originalPrompt = session.promptSpy.getMockImplementation();
		session.promptSpy.mockImplementation(async (text: string) => {
			promptCalls++;
			if (promptCalls === 1) throw new Error("LLM upstream 503");
			if (originalPrompt) return originalPrompt(text);
		});

		const promise = runFeishuChatBotMode(session.runtime as never, {
			createSocket: (() => fake) as never,
			log: (m) => logs.push(m),
		});
		await new Promise((r) => setImmediate(r));

		// First message: prompt throws → no reply expected.
		fake.emitMessage({
			chatId: "oc_prompt_err",
			chatType: "p2p",
			senderId: "ou_user1",
			messageId: "om_p1",
			text: "boom",
		});
		await new Promise((r) => setTimeout(r, 20));

		// Second message: prompt succeeds → reply sent.
		fake.emitMessage({
			chatId: "oc_prompt_err",
			chatType: "p2p",
			senderId: "ou_user1",
			messageId: "om_p2",
			text: "ok",
		});
		await new Promise((r) => setTimeout(r, 20));

		expect(session.promptSpy).toHaveBeenCalledTimes(2);
		expect(fake.sentTexts.map((s) => s.text)).toEqual(["ok"]);
		expect(logs.join("\n")).toMatch(/handleMessage failed.*LLM upstream 503/);

		process.emit("SIGTERM" as NodeJS.Signals);
		await expect(promise).rejects.toThrow(/__exit__0/);
		exitSpy.mockRestore();
	});

	test("empty assistant reply (extractReplyText returns '') → logged, no sendText called", async () => {
		const fake = makeFakeFeishuSocket();
		// No scripted reply → messages stays empty after prompt runs.
		const session = makeFakeSession([]);
		const logs: string[] = [];
		const exitSpy = vi
			.spyOn(process, "exit")
			.mockImplementation(((code?: number) => {
				throw new Error(`__exit__${code ?? ""}`);
			}) as never);

		// Force empty assistant content by stuffing an empty string as
		// the only assistant reply (extractReplyText trims and rejects empties).
		session.promptSpy.mockImplementation(async (text: string) => {
			session.messages.push({ role: "user", content: text });
			session.messages.push({ role: "assistant", content: "   " });
		});

		const promise = runFeishuChatBotMode(session.runtime as never, {
			createSocket: (() => fake) as never,
			log: (m) => logs.push(m),
		});
		await new Promise((r) => setImmediate(r));

		fake.emitMessage({
			chatId: "oc_empty",
			chatType: "p2p",
			senderId: "ou_user1",
			messageId: "om_empty",
			text: "are you there?",
		});
		await new Promise((r) => setTimeout(r, 20));

		expect(session.promptSpy).toHaveBeenCalledTimes(1);
		expect(fake.sentTexts).toEqual([]);
		expect(logs.join("\n")).toMatch(/no reply text for messageId=om_empty/);

		process.emit("SIGTERM" as NodeJS.Signals);
		await expect(promise).rejects.toThrow(/__exit__0/);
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
