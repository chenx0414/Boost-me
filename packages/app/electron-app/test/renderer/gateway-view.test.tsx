// @vitest-environment happy-dom
import { describe, expect, it, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { GatewayView } from "../../src/renderer/components/GatewayView";
import { installFakeApi, type FakeApi } from "./fake-api";

const SAMPLE_STATE = {
	rpc: { status: "running", pid: 1234, startedAt: 1700000000 },
	feishu: { status: "stopped" },
	cron: { status: "stopped" },
};

function makeFakeStatus() {
	return vi.fn(async () => ({ ok: true as const, data: SAMPLE_STATE }));
}

describe("GatewayView", () => {
	let fake: FakeApi;

	beforeEach(() => {
		fake = installFakeApi({
			gateway: {
				status: makeFakeStatus(),
				start: vi.fn(async () => ({ ok: true as const, data: undefined })),
				stop: vi.fn(async () => ({ ok: true as const, data: undefined })),
				restart: vi.fn(async () => ({ ok: true as const, data: undefined })),
				onState: vi.fn(() => () => {}),
				onLogs: vi.fn(() => () => {}),
			},
		});
	});

	it("renders 3 process cards with status badges", async () => {
		render(<GatewayView />);
		expect(await screen.findByTestId("gateway-card-rpc")).toBeTruthy();
		expect(screen.getByTestId("gateway-card-feishu")).toBeTruthy();
		expect(screen.getByTestId("gateway-card-cron")).toBeTruthy();
		expect(screen.getByTestId("gateway-status-rpc").textContent).toMatch(/running/i);
		expect(screen.getByTestId("gateway-status-feishu").textContent).toMatch(/stopped/i);
	});

	it("calls window.api.gateway.start when Start-all clicked", async () => {
		render(<GatewayView />);
		const btn = await screen.findByTestId("gateway-start-all");
		fireEvent.click(btn);
		await waitFor(() => expect(fake._fired.gatewayStart).toBe(1));
	});

	it("calls window.api.gateway.stop when Stop-all clicked", async () => {
		render(<GatewayView />);
		const btn = await screen.findByTestId("gateway-stop-all");
		fireEvent.click(btn);
		await waitFor(() => expect(fake._fired.gatewayStop).toBe(1));
	});

	it("calls window.api.gateway.restart with the process name on per-card Restart", async () => {
		render(<GatewayView />);
		const rpcRestart = await screen.findByTestId("gateway-restart-rpc");
		fireEvent.click(rpcRestart);
		await waitFor(() => expect(fake._fired.gatewayRestart).toEqual(["rpc"]));
	});

	it("subscribes to onState and onLogs on mount, unsubscribes on unmount", async () => {
		const offState = vi.fn();
		const offLogs = vi.fn();
		const onState = vi.fn(() => offState);
		const onLogs = vi.fn(() => offLogs);
		installFakeApi({
			gateway: {
				status: makeFakeStatus(),
				start: vi.fn(async () => ({ ok: true as const, data: undefined })),
				stop: vi.fn(async () => ({ ok: true as const, data: undefined })),
				restart: vi.fn(async () => ({ ok: true as const, data: undefined })),
				onState,
				onLogs,
			},
		});
		const { unmount } = render(<GatewayView />);
		await screen.findByTestId("gateway-view");
		expect(onState).toHaveBeenCalledTimes(1);
		expect(onLogs).toHaveBeenCalledTimes(1);
		unmount();
		expect(offState).toHaveBeenCalledTimes(1);
		expect(offLogs).toHaveBeenCalledTimes(1);
	});

	it("appends log line on push from onLogs and caps to MAX_LOG_LINES", async () => {
		let logsListener: ((l: unknown) => void) | null = null;
		installFakeApi({
			gateway: {
				status: makeFakeStatus(),
				start: vi.fn(async () => ({ ok: true as const, data: undefined })),
				stop: vi.fn(async () => ({ ok: true as const, data: undefined })),
				restart: vi.fn(async () => ({ ok: true as const, data: undefined })),
				onState: vi.fn(() => () => {}),
				onLogs: (cb) => {
					logsListener = cb as (l: unknown) => void;
					return () => {
						logsListener = null;
					};
				},
			},
		});
		render(<GatewayView />);
		await screen.findByTestId("gateway-view");
		// Push 55 lines — only the last 50 should remain.
		for (let i = 0; i < 55; i++) {
			logsListener?.({
				ts: 1_700_000_000 + i,
				level: "info",
				source: "rpc",
				message: `line-${i}`,
			});
		}
		const items = await screen.findAllByText(/line-/);
		expect(items.length).toBe(50);
		expect(items[0]?.textContent).toMatch(/line-5/);
		expect(items[49]?.textContent).toMatch(/line-54/);
	});

	it("updates state when onState pushes a new snapshot", async () => {
		let stateListener: ((s: unknown) => void) | null = null;
		installFakeApi({
			gateway: {
				status: makeFakeStatus(),
				start: vi.fn(async () => ({ ok: true as const, data: undefined })),
				stop: vi.fn(async () => ({ ok: true as const, data: undefined })),
				restart: vi.fn(async () => ({ ok: true as const, data: undefined })),
				onState: (cb) => {
					stateListener = cb as (s: unknown) => void;
					return () => {
						stateListener = null;
					};
				},
				onLogs: vi.fn(() => () => {}),
			},
		});
		render(<GatewayView />);
		await screen.findByTestId("gateway-status-rpc");
		stateListener?.({
			rpc: { status: "crashed", pid: 9999 },
			feishu: { status: "running" },
			cron: { status: "stopped" },
		});
		await waitFor(() => {
			expect(screen.getByTestId("gateway-status-rpc").textContent).toMatch(/crashed/i);
			expect(screen.getByTestId("gateway-status-feishu").textContent).toMatch(/running/i);
		});
	});

	it("renders error envelope from status() when the service is not configured", async () => {
		installFakeApi({
			gateway: {
				status: vi.fn(async () => ({ ok: false as const, error: "GatewaySupervisorBridge is not configured" })),
				start: vi.fn(async () => ({ ok: false as const, error: "x" })),
				stop: vi.fn(async () => ({ ok: false as const, error: "x" })),
				restart: vi.fn(async () => ({ ok: false as const, error: "x" })),
				onState: vi.fn(() => () => {}),
				onLogs: vi.fn(() => () => {}),
			},
		});
		render(<GatewayView />);
		expect(await screen.findByTestId("gateway-error")).toBeTruthy();
	});
});
