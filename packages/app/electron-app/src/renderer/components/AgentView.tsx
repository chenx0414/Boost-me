/**
 * AgentView — replaces the former USER.md / SOUL.md editor (req-10).
 *
 * Two-tier layout:
 *
 *   1. AGENT 列表 — the registry ships with one entry (德州扑克选手).
 *      Each card shows the agent's name, eyebrow, and description.
 *      Clicking a card opens its detail view.
 *
 *   2. AGENT 详情 — split into:
 *      - A per-AGENT USER.md / SOUL.md editor (the editor from
 *        req-8, reworked to write to
 *        `~/.boost-me/agents/<agentId>/{USER,SOUL}.md` instead of
 *        the global Pi agent dir). The user customizes the agent's
 *        persona here.
 *      - A launch button that spawns the agent's surface. For
 *        agentpoker this is the Vite dev server; the returned URL
 *        is embedded in an `<iframe>` below the editor. A "在系统
 *        浏览器中打开" link lets the user pop it out.
 *
 * "USER.md and SOUL.md are not removed — they're scoped to a
 * specific AGENT and become the inputs that customize that AGENT's
 * persona." (Per the goal that motivated this work.)
 */

import { useCallback, useEffect, useMemo, useState, type JSX } from "react";
import type { AgentFilesReadResult, AgentFilesWriteResult, PresetAgentInfo } from "../../shared/api";

export interface AgentViewProps {
	/** Optional override: pre-select an agent when the view mounts. */
	initialSelectedAgentId?: string | null;
	/** Called when the user clicks "进入德州扑克". App.tsx switches view to "poker". */
	onEnterPoker?: () => void;
}

type Which = "user" | "soul";

interface FilesSnapshot {
	agentDir: string;
	userContextPath: string;
	agentSoulPath: string;
	draft: { userContextContent: string; agentSoulContent: string };
	status: { hasUserContext: boolean; hasAgentSoul: boolean };
}

const EMPTY_SNAPSHOT: FilesSnapshot = {
	agentDir: "",
	userContextPath: "",
	agentSoulPath: "",
	draft: { userContextContent: "", agentSoulContent: "" },
	status: { hasUserContext: false, hasAgentSoul: false },
};

export function AgentView({ initialSelectedAgentId = null, onEnterPoker }: AgentViewProps): JSX.Element {
	const [agents, setAgents] = useState<PresetAgentInfo[] | null>(null);
	const [selectedId, setSelectedId] = useState<string | null>(initialSelectedAgentId);
	const [loadError, setLoadError] = useState<string | null>(null);

	// Initial load: pull the registry from the main process.
	useEffect(() => {
		void (async () => {
			const result = await window.api.agent.list();
			if (!result.ok) {
				setLoadError(result.error);
				return;
			}
			setAgents(result.data.agents);
		})();
	}, []);

	return (
		<section className="agent-view" data-testid="agent-view">
			<div className="agent-eyebrow">04 — AGENT · 预设的独立人格列表</div>
			<div className="agent-header">
				<h2>
					选择一个<em>AGENT</em>
					<span className="count">/ {agents ? agents.length.toString().padStart(2, "0") : "—"} 个已预设</span>
				</h2>
				{loadError ? (
					<span className="error-pill" role="alert" data-testid="agent-load-error">{loadError}</span>
				) : null}
			</div>

			{!selectedId ? (
				<div className="agent-grid" data-testid="agent-grid">
					{agents === null ? (
						<div className="agent-loading" data-testid="agent-loading">加载 AGENT 列表…</div>
					) : agents.length === 0 ? (
						<div className="agent-empty" data-testid="agent-empty">当前没有可用的 AGENT。</div>
					) : (
						agents.map((agent) => (
							<button
								type="button"
								key={agent.id}
								className="agent-card"
								data-testid={`agent-card-${agent.id}`}
								onClick={() => setSelectedId(agent.id)}
							>
								<div className="agent-card-eyebrow">{agent.eyebrow}</div>
								<div className="agent-card-name">{agent.name}</div>
								<p className="agent-card-desc">{agent.description}</p>
								<div className="agent-card-cta">配置 & 启动 →</div>
							</button>
						))
					)}
				</div>
			) : (
				<AgentDetail
					agentId={selectedId}
					agent={agents?.find((a) => a.id === selectedId) ?? null}
					onBack={() => setSelectedId(null)}
					onEnterPoker={onEnterPoker ?? (() => undefined)}
				/>
			)}
		</section>
	);
}

interface AgentDetailProps {
	agentId: string;
	agent: PresetAgentInfo | null;
	onBack: () => void;
	onEnterPoker: () => void;
}

function AgentDetail({ agentId, agent, onBack, onEnterPoker }: AgentDetailProps): JSX.Element {
	const [files, setFiles] = useState<FilesSnapshot>(EMPTY_SNAPSHOT);
	const [active, setActive] = useState<Which>("user");
	const [loadingFiles, setLoadingFiles] = useState(true);
	const [busy, setBusy] = useState<"idle" | "save">("idle");
	const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

	// Load the per-agent files on mount / agentId change.
	useEffect(() => {
		let cancelled = false;
		void (async () => {
			setLoadingFiles(true);
			const filesResult = await window.api.agent.readFiles(agentId);
			if (cancelled) return;
			if (filesResult.ok) {
				const d: AgentFilesReadResult = filesResult.data;
				setFiles({
					agentDir: d.agentDir,
					userContextPath: d.userContextPath,
					agentSoulPath: d.agentSoulPath,
					draft: { userContextContent: d.userContextContent, agentSoulContent: d.agentSoulContent },
					status: d.status,
				});
			} else {
				setFeedback({ kind: "err", text: filesResult.error });
			}
			setLoadingFiles(false);
		})();
		return () => {
			cancelled = true;
		};
	}, [agentId]);

	const activeDraft = useMemo(() => {
		if (active === "user") return files.draft.userContextContent;
		return files.draft.agentSoulContent;
	}, [active, files]);

	const activePath = useMemo(() => {
		if (active === "user") return files.userContextPath;
		return files.agentSoulPath;
	}, [active, files]);

	const updateActive = useCallback(
		(value: string) => {
			setFiles((prev) => ({
				...prev,
				draft: active === "user"
					? { ...prev.draft, userContextContent: value }
					: { ...prev.draft, agentSoulContent: value },
			}));
		},
		[active],
	);

	const save = useCallback(async () => {
		if (busy !== "idle") return;
		setBusy("save");
		setFeedback(null);
		const payload = active === "user"
			? { userContextContent: files.draft.userContextContent }
			: { agentSoulContent: files.draft.agentSoulContent };
		const result = await window.api.agent.writeFiles(agentId, payload);
		if (!result.ok) {
			setFeedback({ kind: "err", text: result.error });
			setBusy("idle");
			return;
		}
		const d: AgentFilesWriteResult = result.data;
		setFiles((prev) => ({ ...prev, status: d.status }));
		setFeedback({ kind: "ok", text: "已保存到磁盘" });
		setBusy("idle");
	}, [active, agentId, busy, files.draft]);

	// (launch / openInSystemBrowser removed in req-11 — the launcher now
	//  just hands off to the PokerView at the App level via onEnterPoker.)

	const hasUserContext = files.status.hasUserContext;
	const hasAgentSoul = files.status.hasAgentSoul;

	return (
		<div className="agent-detail" data-testid="agent-detail">
			<div className="agent-detail-bar">
				<button
					type="button"
					className="agent-back"
					data-testid="agent-back"
					onClick={onBack}
				>
					← 返回 AGENT 列表
				</button>
				<div className="agent-detail-meta" data-testid="agent-detail-meta">
					{agent?.eyebrow ?? agentId} · {agent?.name ?? ""}
				</div>
			</div>

			<div className="agent-detail-grid">
				<section className="agent-editor" data-testid="agent-editor">
					<div className="agent-editor-header">
						<h3>
							编辑<em>{agent?.name ?? "AGENT"}</em>的<em>人格</em>
						</h3>
						<div className="agent-editor-status" data-testid="agent-editor-status">
							<span className={hasUserContext ? "agent-badge on" : "agent-badge off"} data-testid="agent-badge-user">
								{hasUserContext ? "USER.md 已加载" : "USER.md 未找到"}
							</span>
							<span className={hasAgentSoul ? "agent-badge on" : "agent-badge off"} data-testid="agent-badge-soul">
								{hasAgentSoul ? "SOUL.md 已加载" : "SOUL.md 未找到"}
							</span>
						</div>
					</div>

					<div className="agent-editor-tabs" role="tablist" aria-label="USER.md / SOUL.md 切换">
						<button
							type="button"
							role="tab"
							aria-selected={active === "user"}
							className={active === "user" ? "agent-editor-tab active" : "agent-editor-tab"}
							data-testid="agent-editor-tab-user"
							onClick={() => setActive("user")}
						>
							USER.md
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={active === "soul"}
							className={active === "soul" ? "agent-editor-tab active" : "agent-editor-tab"}
							data-testid="agent-editor-tab-soul"
							onClick={() => setActive("soul")}
						>
							SOUL.md
						</button>
					</div>

					<div className="agent-editor-path" data-testid="agent-editor-path">
						{loadingFiles ? "加载中…" : activePath || "路径待定"}
					</div>

					<textarea
						className="agent-editor-textarea"
						data-testid="agent-editor-textarea"
						value={loadingFiles ? "" : activeDraft}
						onChange={(e) => updateActive(e.target.value)}
						placeholder={
							active === "user"
								? "# 关于这个 AGENT 我想强调的偏好 / 经历 / 经验…"
								: "# 这个 AGENT 的性格 / 策略 / 说话方式…"
						}
						disabled={loadingFiles}
					/>

					<div className="agent-editor-actions">
						<button
							type="button"
							className="agent-editor-save"
							data-testid="agent-editor-save"
							onClick={() => void save()}
							disabled={busy !== "idle" || loadingFiles}
						>
							{busy === "save" ? "保存中…" : "保存"}
						</button>
						{feedback ? (
							<span
								className={feedback.kind === "ok" ? "agent-feedback ok" : "agent-feedback err"}
								data-testid="agent-feedback"
								role={feedback.kind === "err" ? "alert" : undefined}
							>
								{feedback.text}
							</span>
						) : null}
					</div>
				</section>

				<section className="agent-launcher" data-testid="agent-launcher">
					<div className="agent-launcher-header">
						<h3>进入 {agent?.name ?? "AGENT"}</h3>
					</div>
					<div className="agent-launcher-idle" data-testid="agent-launcher-idle">
						<p>SOUL.md 编辑完成后，点击下方进入德州扑克牌桌。Boost-me 会连接 agentpoker 服务器并以本 AGENT 身份打牌。</p>
						<button
							type="button"
							className="agent-launch"
							data-testid="agent-launch"
							onClick={onEnterPoker}
						>
							进入德州扑克 →
						</button>
					</div>
				</section>
			</div>
		</div>
	);
}
