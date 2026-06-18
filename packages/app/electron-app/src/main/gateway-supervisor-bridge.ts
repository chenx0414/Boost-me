/**
 * GatewaySupervisorBridge — wraps the @earendil-works/pi-gateway-runner
 * `GatewaySupervisor` so the Electron main process can expose it via IPC.
 *
 * Responsibilities:
 *  - Subscribe to supervisor state + log streams and forward each event
 *    to the renderer's `webContents.send` via the `push` callback.
 *  - Expose synchronous start/stop/restart/getStatus methods that the
 *    IPC handlers call.
 *  - Track unsubscribe handles so `dispose()` (called from
 *    `before-quit`) cleans up both listeners and the supervisor itself
 *    exactly once (idempotent).
 *
 * The bridge is intentionally a thin wrapper: it does not own any
 * process state of its own and does not touch the renderer directly.
 * Tests can inject a fake supervisor (see
 * `test/main/gateway-supervisor-bridge.test.ts`).
 */

import type { GatewayState, LogLine, Unsubscribe } from "@earendil-works/pi-gateway-runner";
import { IPC } from "../shared/api";
import type { GatewayProcessName, GatewayStatusResult } from "../shared/api";

export type GatewayPush = (channel: string, payload: unknown) => void;

/** Minimal interface the bridge requires. The real `GatewaySupervisor`
 *  from `@earendil-works/pi-gateway-runner` does NOT currently implement
 *  `getState` or `dispose` — those are optional in this bridge (calls to
 *  them throw / no-op respectively). Tests that want to assert on
 *  `getStatus` / `dispose` should provide a fake that implements the
 *  full shape. */
export interface GatewaySupervisorLike {
	onState(listener: (state: GatewayState) => void): Unsubscribe;
	onLogs(listener: (line: LogLine) => void): Unsubscribe;
	start(): Promise<void>;
	stop(): Promise<void>;
	restart(name: GatewayProcessName): Promise<void>;
	getState?(): GatewayState;
	dispose?(): void;
}

export interface GatewaySupervisorBridgeDeps {
	supervisor: GatewaySupervisorLike;
	push: GatewayPush;
}

export class GatewaySupervisorBridge {
	private readonly deps: GatewaySupervisorBridgeDeps;
	private unsubscribeState: Unsubscribe | null;
	private unsubscribeLogs: Unsubscribe | null;
	private disposed = false;

	constructor(deps: GatewaySupervisorBridgeDeps) {
		this.deps = deps;
		this.unsubscribeState = deps.supervisor.onState((state) => {
			deps.push(IPC.GatewayState, state as unknown as GatewayStatusResult);
		});
		this.unsubscribeLogs = deps.supervisor.onLogs((line) => {
			deps.push(IPC.GatewayLogs, line);
		});
	}

	async start(): Promise<void> {
		await this.deps.supervisor.start();
	}

	async stop(): Promise<void> {
		await this.deps.supervisor.stop();
	}

	async restart(name: GatewayProcessName): Promise<void> {
		await this.deps.supervisor.restart(name);
	}

	getStatus(): GatewayStatusResult {
		if (!this.deps.supervisor.getState) {
			throw new Error("GatewaySupervisor.getState() is not implemented");
		}
		return this.deps.supervisor.getState() as unknown as GatewayStatusResult;
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.unsubscribeState?.();
		this.unsubscribeLogs?.();
		this.unsubscribeState = null;
		this.unsubscribeLogs = null;
		this.deps.supervisor.dispose?.();
	}
}
