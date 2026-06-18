/**
 * GatewayView — SettingsView's "gateway" sub-tab.
 *
 * Shows 3 process cards (rpc / feishu / cron) with their current
 * status, individual restart buttons, a global start-all / stop-all
 * pair, and a tail of the most recent 50 supervisor log lines.
 *
 * State and logs are pushed by the main process via
 * `window.api.gateway.onState` / `onLogs` (backlog-1 bridge). On
 * mount the view also calls `status()` once for an initial snapshot.
 */

import { useEffect, useState, type JSX } from "react";

type GatewayStatus = { status: string; pid?: number; startedAt?: number };
type GatewayState = { rpc: GatewayStatus; feishu: GatewayStatus; cron: GatewayStatus };
type GatewayLogLine = {
	ts: number;
	level: "info" | "warn" | "error";
	source: string;
	message: string;
};

const PROCESS_NAMES = ["rpc", "feishu", "cron"] as const;
type ProcessName = (typeof PROCESS_NAMES)[number];

const MAX_LOG_LINES = 50;

export function GatewayView(): JSX.Element {
	const [state, setState] = useState<GatewayState | null>(null);
	const [logs, setLogs] = useState<GatewayLogLine[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState<string | null>(null);

	useEffect(() => {
		void window.api.gateway.status().then((r) => {
			if (r.ok) setState(r.data);
			else setError(r.error);
		});
		const offState = window.api.gateway.onState((s) => setState(s));
		const offLogs = window.api.gateway.onLogs((l) => {
			setLogs((prev) => {
				const next = prev.length >= MAX_LOG_LINES ? prev.slice(prev.length - MAX_LOG_LINES + 1) : prev;
				return [...next, l];
			});
		});
		return () => {
			offState();
			offLogs();
		};
	}, []);

	const runAction = async (label: string, fn: () => Promise<{ ok: boolean; error?: string }>) => {
		setPending(label);
		setError(null);
		try {
			const r = await fn();
			if (!r.ok) setError(r.error ?? `${label} failed`);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setPending(null);
		}
	};

	const handleStartAll = () => runAction("start", () => window.api.gateway.start());
	const handleStopAll = () => runAction("stop", () => window.api.gateway.stop());
	const handleRestart = (name: ProcessName) =>
		runAction(`restart-${name}`, () => window.api.gateway.restart(name));

	if (error) {
		return (
			<div data-testid="gateway-error" className="gateway-error" role="alert">
				{error}
			</div>
		);
	}
	if (!state) {
		return (
			<div data-testid="gateway-loading" className="gateway-loading">
				加载中…
			</div>
		);
	}

	const cards = PROCESS_NAMES.map((name) => ({ name, s: state[name] }));

	return (
		<div className="gateway-view" data-testid="gateway-view">
			<header className="gateway-view-header">
				<button
					data-testid="gateway-start-all"
					type="button"
					onClick={handleStartAll}
					disabled={pending !== null}
				>
					全部启动
				</button>
				<button
					data-testid="gateway-stop-all"
					type="button"
					onClick={handleStopAll}
					disabled={pending !== null}
				>
					全部停止
				</button>
			</header>
			<section className="gateway-cards">
				{cards.map(({ name, s }) => (
					<article key={name} data-testid={`gateway-card-${name}`} className="gateway-card">
						<h3>{name}</h3>
						<span
							data-testid={`gateway-status-${name}`}
							className={`gateway-status gateway-status-${s.status}`}
						>
							{s.status}
						</span>
						{s.pid !== undefined && <span className="gateway-pid">pid {s.pid}</span>}
						<button
							data-testid={`gateway-restart-${name}`}
							type="button"
							onClick={() => handleRestart(name)}
							disabled={pending !== null}
						>
							重启
						</button>
					</article>
				))}
			</section>
			<section className="gateway-logs" data-testid="gateway-logs">
				<h3>日志</h3>
				<ol>
					{logs.map((l, i) => (
						<li key={i} data-level={l.level} data-source={l.source}>
							[{new Date(l.ts).toISOString()}] [{l.source}] {l.message}
						</li>
					))}
				</ol>
			</section>
		</div>
	);
}
