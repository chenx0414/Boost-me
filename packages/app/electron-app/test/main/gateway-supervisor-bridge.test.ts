import { describe, expect, it, vi } from "vitest";
import { GatewaySupervisorBridge } from "../../src/main/gateway-supervisor-bridge";

interface FakeSupervisor {
	onState: ReturnType<typeof vi.fn>;
	onLogs: ReturnType<typeof vi.fn>;
	start: ReturnType<typeof vi.fn>;
	stop: ReturnType<typeof vi.fn>;
	restart: ReturnType<typeof vi.fn>;
	getState: ReturnType<typeof vi.fn>;
	dispose: ReturnType<typeof vi.fn>;
}

function makeFakeSupervisor(): FakeSupervisor {
	return {
		onState: vi.fn(() => () => {}),
		onLogs: vi.fn(() => () => {}),
		start: vi.fn(async () => {}),
		stop: vi.fn(async () => {}),
		restart: vi.fn(async () => {}),
		getState: vi.fn(() => ({ rpc: { status: "stopped" }, feishu: { status: "stopped" }, cron: { status: "stopped" } })),
		dispose: vi.fn(),
	};
}

describe("GatewaySupervisorBridge", () => {
	it("forwards supervisor onState to push()", () => {
		let stateListener: ((s: unknown) => void) | null = null;
		const fakeSupervisor = makeFakeSupervisor();
		fakeSupervisor.onState = vi.fn((fn: (s: unknown) => void) => {
			stateListener = fn;
			return () => {};
		});
		const push = vi.fn();
		const bridge = new GatewaySupervisorBridge({ supervisor: fakeSupervisor as never, push });
		expect(stateListener).not.toBeNull();
		const sampleState = { rpc: { status: "running" }, feishu: { status: "stopped" }, cron: { status: "stopped" } };
		stateListener!(sampleState);
		expect(push).toHaveBeenCalledWith("gateway:state", sampleState);
		bridge.dispose();
	});

	it("forwards supervisor onLogs to push()", () => {
		let logsListener: ((l: unknown) => void) | null = null;
		const fakeSupervisor = makeFakeSupervisor();
		fakeSupervisor.onLogs = vi.fn((fn: (l: unknown) => void) => {
			logsListener = fn;
			return () => {};
		});
		const push = vi.fn();
		const bridge = new GatewaySupervisorBridge({ supervisor: fakeSupervisor as never, push });
		const line = { ts: 1, level: "info" as const, source: "rpc" as const, message: "ready" };
		logsListener!(line);
		expect(push).toHaveBeenCalledWith("gateway:logs", line);
		bridge.dispose();
	});

	it("delegates start/stop/restart to supervisor and returns their results", async () => {
		const fakeSupervisor = makeFakeSupervisor();
		const bridge = new GatewaySupervisorBridge({ supervisor: fakeSupervisor as never, push: vi.fn() });
		await bridge.start();
		await bridge.stop();
		await bridge.restart("rpc");
		expect(fakeSupervisor.start).toHaveBeenCalledTimes(1);
		expect(fakeSupervisor.stop).toHaveBeenCalledTimes(1);
		expect(fakeSupervisor.restart).toHaveBeenCalledWith("rpc");
		bridge.dispose();
	});

	it("getStatus delegates to supervisor.getState", () => {
		const fakeSupervisor = makeFakeSupervisor();
		const bridge = new GatewaySupervisorBridge({ supervisor: fakeSupervisor as never, push: vi.fn() });
		const result = bridge.getStatus();
		expect(result).toEqual({ rpc: { status: "stopped" }, feishu: { status: "stopped" }, cron: { status: "stopped" } });
		bridge.dispose();
	});

	it("dispose() unsubscribes both listeners and calls supervisor.dispose()", () => {
		const stateUnsub = vi.fn();
		const logsUnsub = vi.fn();
		const fakeSupervisor = makeFakeSupervisor();
		fakeSupervisor.onState = vi.fn(() => stateUnsub);
		fakeSupervisor.onLogs = vi.fn(() => logsUnsub);
		const bridge = new GatewaySupervisorBridge({ supervisor: fakeSupervisor as never, push: vi.fn() });
		bridge.dispose();
		expect(stateUnsub).toHaveBeenCalledTimes(1);
		expect(logsUnsub).toHaveBeenCalledTimes(1);
		expect(fakeSupervisor.dispose).toHaveBeenCalledTimes(1);
		// Idempotent — calling twice doesn't re-unsubscribe or re-dispose
		bridge.dispose();
		expect(stateUnsub).toHaveBeenCalledTimes(1);
		expect(logsUnsub).toHaveBeenCalledTimes(1);
		expect(fakeSupervisor.dispose).toHaveBeenCalledTimes(1);
	});
});
