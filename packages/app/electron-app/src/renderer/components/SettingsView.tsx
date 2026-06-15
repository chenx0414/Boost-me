import type { JSX } from "react";
import type { PiStatus, SessionInfo } from "../../shared/api";

export interface SettingsViewProps {
	status: PiStatus | null;
	sessions: SessionInfo[];
}

export function SettingsView({ status, sessions }: SettingsViewProps): JSX.Element {
	return (
		<section className="settings" data-testid="settings-view">
			<h2>Settings</h2>
			<div className="settings-section">
				<h3>Pi status</h3>
				<dl>
					<dt>Provider</dt>
					<dd>{status?.provider ?? "(not connected)"}</dd>
					<dt>Model</dt>
					<dd>{status?.modelId ?? "(not selected)"}</dd>
					<dt>Thinking</dt>
					<dd>{status?.thinkingLevel ?? "(default)"}</dd>
					<dt>Active session</dt>
					<dd>{status?.sessionId ?? "(none)"}</dd>
					<dt>Session file</dt>
					<dd>{status?.sessionFile ?? "(no file)"}</dd>
					<dt>Has credential</dt>
					<dd>{status?.hasCredential ? "yes" : "no"}</dd>
				</dl>
			</div>
			<div className="settings-section">
				<h3>Sessions ({sessions.length})</h3>
				<ul>
					{sessions.map((s) => (
						<li key={s.id}>
							<strong>{s.name}</strong> — {s.messageCount} messages
						</li>
					))}
				</ul>
			</div>
			<div className="settings-section">
				<h3>Notes</h3>
				<p>Boost-me embeds the Pi coding-agent runtime directly. To authenticate, set <code>ANTHROPIC_API_KEY</code> or run <code>pi /login</code> in a terminal to populate <code>~/.pi/agent/auth.json</code>.</p>
			</div>
		</section>
	);
}
