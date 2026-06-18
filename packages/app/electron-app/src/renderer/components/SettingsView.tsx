import { useState, type JSX } from "react";
import type { PiStatus, SessionInfo } from "../../shared/api";
import { LlmConfigView } from "./LlmConfigView";
import { GatewayView } from "./GatewayView";

export interface SettingsViewProps {
	status: PiStatus | null;
	sessions: SessionInfo[];
}

type Tab = "status" | "llm" | "gateway" | "about";

/**
 * SettingsView — 4-tab layout (backlog-1 added gateway tab):
 *   - "状态" : existing Pi runtime status + session list (default).
 *   - "模型" : LLM config panel (list / ping / activate / add / delete).
 *   - "网关" : gateway supervisor status (rpc + feishu + cron).
 *   - "关于" : Boost-me / Pi auth hints, including the terminal `pi /login`
 *              OAuth flow (Claude Pro/Max, ChatGPT Plus, GitHub Copilot).
 *
 * The tab state is local — `App.tsx` doesn't need to know about it.
 */
export function SettingsView({ status, sessions }: SettingsViewProps): JSX.Element {
	const [tab, setTab] = useState<Tab>("status");
	return (
		<section className="settings" data-testid="settings-view">
			<div className="settings-eyebrow">03 — Settings · runtime & auth</div>
			<h2>设置</h2>

			<div className="settings-tabs" role="tablist" aria-label="设置子页">
				<button
					type="button"
					role="tab"
					aria-selected={tab === "status"}
					className={tab === "status" ? "settings-tab active" : "settings-tab"}
					data-testid="settings-tab-status"
					onClick={() => setTab("status")}
				>
					状态
				</button>
				<button
					type="button"
					role="tab"
					aria-selected={tab === "llm"}
					className={tab === "llm" ? "settings-tab active" : "settings-tab"}
					data-testid="settings-tab-llm"
					onClick={() => setTab("llm")}
				>
					模型
				</button>
				<button
					type="button"
					role="tab"
					aria-selected={tab === "gateway"}
					className={tab === "gateway" ? "settings-tab active" : "settings-tab"}
					data-testid="settings-tab-gateway"
					onClick={() => setTab("gateway")}
				>
					网关
				</button>
				<button
					type="button"
					role="tab"
					aria-selected={tab === "about"}
					className={tab === "about" ? "settings-tab active" : "settings-tab"}
					data-testid="settings-tab-about"
					onClick={() => setTab("about")}
				>
					关于
				</button>
			</div>

			{tab === "status" ? (
				<>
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
							<dt>Pi 已连接</dt>
							<dd>{status?.hasCredential ? "是" : "否"}</dd>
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
				</>
			) : null}

			{tab === "llm" ? <LlmConfigView status={status} /> : null}

			{tab === "gateway" ? <GatewayView /> : null}

			{tab === "about" ? (
				<div className="settings-section">
					<h3>关于 / About</h3>
					<p>
						Boost-me 直接内嵌 Pi coding-agent 运行时。要进行认证，请设置 <code>ANTHROPIC_API_KEY</code> 环境变量，或在终端运行 <code>pi /login</code>，把凭据写入 <code>~/.pi/agent/auth.json</code>。
					</p>
					<p>OAuth 订阅登录（Claude Pro/Max、ChatGPT Plus、GitHub Copilot）也走 <code>pi /login</code>。</p>
				</div>
			) : null}
		</section>
	);
}