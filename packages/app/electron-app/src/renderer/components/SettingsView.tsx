import type { JSX } from "react";
import type { PiStatus, SessionInfo } from "../../shared/api";

export interface SettingsViewProps {
	status: PiStatus | null;
	sessions: SessionInfo[];
}

export function SettingsView({ status, sessions }: SettingsViewProps): JSX.Element {
	return (
		<section className="settings" data-testid="settings-view">
			<div className="settings-eyebrow">03 — Settings · runtime & auth</div>
			<h2>设置</h2>
			<div className="settings-section">
				<h3>Pi 运行状态</h3>
				<dl>
					<dt>提供方 / Provider</dt>
					<dd>{status?.provider ?? "（未连接）"}</dd>
					<dt>模型 / Model</dt>
					<dd>{status?.modelId ?? "（未选择）"}</dd>
					<dt>思考强度 / Thinking</dt>
					<dd>{status?.thinkingLevel ?? "（默认）"}</dd>
					<dt>当前会话 / Session</dt>
					<dd>{status?.sessionId ?? "（无）"}</dd>
					<dt>会话文件 / File</dt>
					<dd>{status?.sessionFile ?? "（无文件）"}</dd>
					<dt>已配置凭据</dt>
					<dd>
						{status?.hasCredential ? "是" : "否"}
					</dd>
				</dl>
			</div>
			<div className="settings-section">
				<h3>会话（{sessions.length}）</h3>
				{sessions.length === 0 ? (
					<p>还没有任何会话。</p>
				) : (
					<ul className="settings-session-list">
						{sessions.map((s, idx) => (
							<li key={s.id}>
								<span className="session-item-index">
									{String(idx + 1).padStart(3, "0")}
								</span>{" "}
								<strong>{s.name}</strong>
								<span className="session-count">— {s.messageCount} 条消息</span>
							</li>
						))}
					</ul>
				)}
			</div>
			<div className="settings-section">
				<h3>关于 / About</h3>
				<p>
					Boost-me 直接内嵌 Pi coding-agent 运行时。要进行认证，请设置 <code>ANTHROPIC_API_KEY</code>
					环境变量，或在终端运行 <code>pi /login</code>，把凭据写入 <code>~/.pi/agent/auth.json</code>。
				</p>
			</div>
		</section>
	);
}
