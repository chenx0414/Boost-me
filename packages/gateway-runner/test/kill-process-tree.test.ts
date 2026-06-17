import { afterEach, describe, expect, test, vi } from "vitest";

// We mock node:child_process so we can verify the win32 path without
// actually spawning taskkill (and the non-win32 path never reaches it).
vi.mock("node:child_process", async () => {
	const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
	return {
		...actual,
		spawn: vi.fn(() => ({ unref: vi.fn() })),
	};
});

import { killProcessTree } from "../src/utils/kill-process-tree.ts";

afterEach(() => {
	vi.restoreAllMocks();
});

describe("killProcessTree", () => {
	test("non-win32: tries process.kill(-pid, 'SIGKILL') first (process group)", () => {
		const origPlatform = process.platform;
		Object.defineProperty(process, "platform", { value: "linux", configurable: true });
		try {
			const spy = vi.spyOn(process, "kill").mockImplementation(() => true);
			killProcessTree({ pid: 4242 });
			expect(spy).toHaveBeenCalledWith(-4242, "SIGKILL");
		} finally {
			Object.defineProperty(process, "platform", { value: origPlatform, configurable: true });
		}
	});

	test("non-win32: falls back to plain SIGKILL if group kill throws", () => {
		const origPlatform = process.platform;
		Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
		try {
			const spy = vi.spyOn(process, "kill")
				.mockImplementationOnce(() => {
					throw new Error("ESRCH");
				})
				.mockImplementationOnce(() => true);
			killProcessTree({ pid: 9999 });
			expect(spy).toHaveBeenNthCalledWith(1, -9999, "SIGKILL");
			expect(spy).toHaveBeenNthCalledWith(2, 9999, "SIGKILL");
		} finally {
			Object.defineProperty(process, "platform", { value: origPlatform, configurable: true });
		}
	});

	test("non-win32: swallows ESRCH on both group and direct kill (already-dead)", () => {
		const origPlatform = process.platform;
		Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
		try {
			vi.spyOn(process, "kill").mockImplementation(() => {
				throw new Error("ESRCH");
			});
			expect(() => killProcessTree({ pid: 1 })).not.toThrow();
		} finally {
			Object.defineProperty(process, "platform", { value: origPlatform, configurable: true });
		}
	});

	test("win32: shells out to taskkill /F /T /PID <pid>", async () => {
		const origPlatform = process.platform;
		Object.defineProperty(process, "platform", { value: "win32", configurable: true });
		try {
			const cp = await import("node:child_process");
			// The vi.mock above already replaced spawn with a vi.fn
			const spy = cp.spawn as unknown as ReturnType<typeof vi.fn>;
			spy.mockClear();
			killProcessTree({ pid: 12345 });
			expect(spy).toHaveBeenCalledWith(
				"taskkill",
				["/F", "/T", "/PID", "12345"],
				expect.objectContaining({ stdio: "ignore" }),
			);
		} finally {
			Object.defineProperty(process, "platform", { value: origPlatform, configurable: true });
		}
	});

	test("win32: swallows spawn errors", () => {
		const origPlatform = process.platform;
		Object.defineProperty(process, "platform", { value: "win32", configurable: true });
		try {
			// The vi.mock above uses vi.fn that returns a value; override
			// its implementation here.
			return import("node:child_process").then((cp) => {
				const spy = cp.spawn as unknown as ReturnType<typeof vi.fn>;
				spy.mockImplementationOnce(() => {
					throw new Error("taskkill not found");
				});
				expect(() => killProcessTree({ pid: 1 })).not.toThrow();
				Object.defineProperty(process, "platform", { value: origPlatform, configurable: true });
			});
		} catch (e) {
			Object.defineProperty(process, "platform", { value: origPlatform, configurable: true });
			throw e;
		}
	});

	test("no-op when pid is missing", () => {
		const spy = vi.spyOn(process, "kill");
		killProcessTree({ pid: undefined });
		expect(spy).not.toHaveBeenCalled();
	});
});
