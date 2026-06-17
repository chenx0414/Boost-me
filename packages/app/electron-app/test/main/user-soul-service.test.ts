/**
 * Tests for UserSoulService (req-8).
 *
 * The service is the main-process owner of the editor pipeline: it
 * resolves file paths, reads / writes the raw content, refreshes the
 * status cache, and fires the Pi subprocess reload hook. The tests
 * inject a tmp agent dir + a `vi.fn()` reload hook to keep the
 * assertions focused on the service itself, not on the spawn logic.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UserSoulService } from "../../src/main/user-soul-service";

describe("UserSoulService", () => {
	let tempDir: string;
	let agentDir: string;
	let reloadHook: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "user-soul-service-"));
		agentDir = join(tempDir, ".pi", "agent");
		mkdirSync(agentDir, { recursive: true });
		reloadHook = vi.fn(async () => undefined);
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	function makeService(overrides: { reloadHook?: () => Promise<void> } = {}): UserSoulService {
		return new UserSoulService({
			homedir: tempDir,
			agentDir,
			reloadHook: overrides.reloadHook ?? reloadHook,
		});
	}

	it("returns the resolved paths via the path getters", () => {
		const svc = makeService();
		expect(svc.getUserContextPath()).toBe(join(agentDir, "USER.md"));
		expect(svc.getAgentSoulPath()).toBe(join(agentDir, "SOUL.md"));
	});

	it("starts with both-files-missing status when nothing is on disk", () => {
		const svc = makeService();
		expect(svc.getStatus()).toEqual({ hasUserContext: false, hasAgentSoul: false });
	});

	it("starts with the discovered status when one or both files exist", () => {
		writeFileSync(join(agentDir, "USER.md"), "user");
		const svc = makeService();
		expect(svc.getStatus()).toEqual({ hasUserContext: true, hasAgentSoul: false });
	});

	describe("read", () => {
		it("returns the raw content of both files (no XML wrapping)", async () => {
			writeFileSync(join(agentDir, "USER.md"), "raw user text");
			writeFileSync(join(agentDir, "SOUL.md"), "raw soul text");
			const svc = makeService();
			const result = await svc.read();
			expect(result.userContextPath).toBe(join(agentDir, "USER.md"));
			expect(result.userContextContent).toBe("raw user text");
			expect(result.agentSoulPath).toBe(join(agentDir, "SOUL.md"));
			expect(result.agentSoulContent).toBe("raw soul text");
		});

		it("returns empty content for missing files", async () => {
			const svc = makeService();
			const result = await svc.read();
			expect(result.userContextContent).toBe("");
			expect(result.agentSoulContent).toBe("");
		});

		it("refreshes the cached status from disk", async () => {
			const svc = makeService();
			expect(svc.getStatus().hasUserContext).toBe(false);
			// A file appears on disk between construction and read.
			writeFileSync(join(agentDir, "USER.md"), "late arrival");
			const result = await svc.read();
			expect(result.userSoulStatus.hasUserContext).toBe(true);
			expect(svc.getStatus().hasUserContext).toBe(true);
		});
	});

	describe("write", () => {
		it("persists userContextContent and agentSoulContent to disk", async () => {
			const svc = makeService();
			await svc.write({ userContextContent: "new user", agentSoulContent: "new soul" });
			expect(readFileSync(join(agentDir, "USER.md"), "utf-8")).toBe("new user");
			expect(readFileSync(join(agentDir, "SOUL.md"), "utf-8")).toBe("new soul");
		});

		it("leaves USER.md untouched when only agentSoulContent is provided", async () => {
			writeFileSync(join(agentDir, "USER.md"), "untouched");
			const svc = makeService();
			await svc.write({ agentSoulContent: "new soul" });
			expect(readFileSync(join(agentDir, "USER.md"), "utf-8")).toBe("untouched");
			expect(readFileSync(join(agentDir, "SOUL.md"), "utf-8")).toBe("new soul");
		});

		it("creates a missing file when the caller provides its content", async () => {
			const svc = makeService();
			await svc.write({ userContextContent: "first" });
			expect(readFileSync(join(agentDir, "USER.md"), "utf-8")).toBe("first");
		});

		it("returns the refreshed status after writing", async () => {
			const svc = makeService();
			expect(svc.getStatus().hasUserContext).toBe(false);
			const status = await svc.write({ userContextContent: "x" });
			expect(status.hasUserContext).toBe(true);
			expect(status.hasAgentSoul).toBe(false);
			expect(svc.getStatus()).toEqual(status);
		});
	});

	describe("reload", () => {
		it("invokes the reload hook exactly once", async () => {
			const svc = makeService();
			await svc.reload();
			expect(reloadHook).toHaveBeenCalledTimes(1);
		});

		it("does not throw when the hook rejects (best-effort reload)", async () => {
			const svc = makeService({
				reloadHook: vi.fn(async () => {
					throw new Error("subprocess gone");
				}),
			});
			await expect(svc.reload()).resolves.toBeDefined();
		});

		it("returns the refreshed status after the reload", async () => {
			writeFileSync(join(agentDir, "SOUL.md"), "soul");
			const svc = makeService();
			const status = await svc.reload();
			expect(status).toEqual({ hasUserContext: false, hasAgentSoul: true });
		});
	});

	it("omits the reloadHook entirely (no-op default) when not provided", async () => {
		const svc = new UserSoulService({ homedir: tempDir, agentDir });
		// Should not throw; the default hook is a no-op.
		await expect(svc.reload()).resolves.toBeDefined();
	});
});
