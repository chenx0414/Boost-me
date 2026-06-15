/**
 * @earendil-works/pi-gateway-runner
 *
 * Supervises the three Boost-me gateway child processes
 * (rpc-mode, feishu-chat-bot, cron daemon) by shelling out to the
 * `pi` CLI. The supervisor exposes push-based state + log streams
 * for the Electron desktop shell.
 *
 * @see docs/spec/2026-06-15-boost-me-rebuild-design.md section 4
 */

export { GatewaySupervisor } from "./supervisor.ts";
export type {
	ChildHandle,
	CronState,
	FeishuState,
	GatewayProcessName,
	GatewayState,
	GatewaySupervisorOptions,
	LogLine,
	RpcState,
	SpawnSpec,
	Unsubscribe,
} from "./types.ts";
export { createInitialGatewayState } from "./types.ts";
