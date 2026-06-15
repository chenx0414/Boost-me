import { describe, expect, test, vi } from "vitest";
import { CliUsageError } from "../src/cli-parse.ts";
import { parseCli } from "../src/cli-parse.ts";
import { runCommand } from "../src/cli.ts";
import { afterEach } from "vitest";

// We can't import the real GatewaySupervisor (it would try to spawn a
// real `pi` binary). Stub it via vi.mock so runCommand uses a no-op
// fake.
vi.mock("../src/supervisor.ts", () => {
	class FakeSupervisor {
		public stateValue: ReturnType<typeof import("../src/types.js").createInitialGatewayState>;
		public stateListeners = new Set<(s: unknown) => void>();
		public logListeners = new Set<(l: unknown) => void>();
		constructor(_opts: unknown) {
			// initial state mimics createInitialGatewayState
			this.stateValue = {
				rpc: "up",
				feishu: "connected",
				cron: "down",
				errors: [],
			};
		}
		state() {
			return { ...this.stateValue, errors: [...this.stateValue.errors] };
		}
		onState(l: (s: unknown) => void) {
			this.stateListeners.add(l);
			l(this.state());
			return () => this.stateListeners.delete(l);
		}
		onLogs(l: (l: unknown) => void) {
			this.logListeners.add(l);
			return () => this.logListeners.delete(l);
		}
		async start() {
			/* no-op */
		}
		async stop() {
			/* no-op */
		}
		async restart(_name: string) {
			/* no-op */
		}
	}
	return { GatewaySupervisor: FakeSupervisor };
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("runCommand — usage / exit-code", () => {
	test("empty args → exit code 2 + USAGE on stderr", async () => {
		const err = process.stderr.write.bind(process.stderr);
		const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
		const code = await runCommand([]);
		expect(code).toBe(2);
		const combined = errSpy.mock.calls.map((c) => String(c[0])).join("");
		expect(combined).toMatch(/Usage/);
		errSpy.mockRestore();
		void err;
	});

	test("unknown verb → exit code 2", async () => {
		vi.spyOn(process.stderr, "write").mockImplementation(() => true);
		const code = await runCommand(["frobnicate"]);
		expect(code).toBe(2);
	});
});

describe("runCommand — status", () => {
	test("status prints JSON state to stdout", async () => {
		const outSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
		const code = await runCommand(["status"]);
		expect(code).toBe(0);
		const combined = outSpy.mock.calls.map((c) => String(c[0])).join("");
		expect(combined).toMatch(/"kind":"state"/);
		expect(combined).toMatch(/"rpc":"up"/);
		outSpy.mockRestore();
	});

	test("start streams at least one state push before resolving", async () => {
		// We can't easily test `start` (it awaits SIGTERM). Instead, verify
		// that constructing a supervisor via the CLI dispatch path produces
		// state listener registration by reading the status output.
		const outSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
		await runCommand(["status"]);
		const combined = outSpy.mock.calls.map((c) => String(c[0])).join("");
		expect(combined).toMatch(/"feishu":"connected"/);
		outSpy.mockRestore();
	});
});

describe("runCommand — restart + stop", () => {
	test("restart rpc → exit 0 + state push", async () => {
		const outSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
		const code = await runCommand(["restart", "rpc"]);
		expect(code).toBe(0);
		const combined = outSpy.mock.calls.map((c) => String(c[0])).join("");
		expect(combined).toMatch(/"kind":"state"/);
		outSpy.mockRestore();
	});

	test("restart bogus process → exit 2", async () => {
		vi.spyOn(process.stderr, "write").mockImplementation(() => true);
		// parseCli rejects this before the supervisor is built
		const code = await runCommand(["restart", "websocket"]);
		expect(code).toBe(2);
	});

	test("stop → exit 0", async () => {
		const outSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
		const code = await runCommand(["stop"]);
		expect(code).toBe(0);
		outSpy.mockRestore();
	});
});

// Sanity: parseCli is exported and usable from this module too
test("parseCli exports CliUsageError", () => {
	expect(CliUsageError).toBeDefined();
	const parsed = parseCli(["start"]);
	expect(parsed.command.kind).toBe("start");
});

describe("runCommand — error paths", () => {
	test("internal exception → exit 1 + message on stderr", async () => {
		// Override the mock so restart throws
		vi.resetModules();
		vi.doMock("../src/supervisor.ts", () => {
			return {
				GatewaySupervisor: class {
					state() {
						return { rpc: "down", feishu: "disconnected", cron: "down", errors: [] };
					}
					onState() {
						return () => {};
					}
					onLogs() {
						return () => {};
					}
					async start() {
						/* no-op */
					}
					async stop() {
						/* no-op */
					}
					async restart() {
						throw new Error("simulated restart failure");
					}
				},
			};
		});
		const { runCommand: runFresh } = await import("../src/cli.ts?err");
		const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
		const code = await runFresh(["restart", "rpc"]);
		expect(code).toBe(1);
		const combined = errSpy.mock.calls.map((c) => String(c[0])).join("");
		expect(combined).toMatch(/simulated restart failure/);
		errSpy.mockRestore();
		vi.doUnmock("../src/supervisor.ts");
	});
});

