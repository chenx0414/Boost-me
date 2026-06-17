/**
 * USER.md / SOUL.md editor view (req-8).
 *
 * Two textareas (one per file) pre-filled from the main process's
 * `userSoul:read` IPC. The user can edit either (or both) and either
 *   - click "保存" to write the active tab's content to disk only
 *     (the next app restart or hot-reload picks it up), or
 *   - click "保存并热重载" to write the active tab + restart the Pi
 *     subprocess so the next prompt sees the new content.
 *
 * Status badges ("USER.md 已加载" / "SOUL.md 已加载") pull from
 * `status.userSoulStatus` so they reflect the actual on-disk state
 * after every read / write / reload.
 */

import { useCallback, useEffect, useMemo, useState, type JSX } from "react";
import type { PiStatus, UserSoulReadResult } from "../../shared/api";

export interface UserSoulViewProps {
	/** Latest Pi status — used for the "USER.md loaded" badges. */
	status: PiStatus | null;
}

type Which = "user" | "soul";

interface Draft {
	userContextContent: string;
	agentSoulContent: string;
}

interface Snapshot {
	paths: { userContextPath: string; agentSoulPath: string };
	draft: Draft;
	/**
	 * Cached on-disk status mirrored from the main process. The view
	 * derives the "USER.md 已加载 / 未找到" badges from this state,
	 * not from the `status` prop (which is a one-shot snapshot at app
	 * start — see `PiStatus.userSoulStatus` in `src/shared/api.ts`).
	 * Updated on every successful read / write / reload so the
	 * badges reflect what is actually on disk right now.
	 */
	status: { hasUserContext: boolean; hasAgentSoul: boolean };
}

const EMPTY_SNAPSHOT: Snapshot = {
	paths: { userContextPath: "", agentSoulPath: "" },
	draft: { userContextContent: "", agentSoulContent: "" },
	status: { hasUserContext: false, hasAgentSoul: false },
};

export function UserSoulView({ status }: UserSoulViewProps): JSX.Element {
	const [snapshot, setSnapshot] = useState<Snapshot>(EMPTY_SNAPSHOT);
	const [active, setActive] = useState<Which>("user");
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState<"idle" | "save" | "save-reload">("idle");
	const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

	const loadSnapshot = useCallback(async () => {
		setLoading(true);
		const result = await window.api.userSoul.read();
		if (result.ok) {
			const data: UserSoulReadResult = result.data;
			setSnapshot({
				paths: { userContextPath: data.userContextPath, agentSoulPath: data.agentSoulPath },
				draft: { userContextContent: data.userContextContent, agentSoulContent: data.agentSoulContent },
				status: data.userSoulStatus,
			});
		} else {
			setFeedback({ kind: "err", text: result.error });
		}
		setLoading(false);
	}, []);

	useEffect(() => {
		void loadSnapshot();
	}, [loadSnapshot]);

	// Bind the badges to the local snapshot's status so they reflect
	// the most recent IPC result (read / write / reload). Falling
	// back to the `status` prop's one-shot snapshot covers the brief
	// window between mount and the first read completing.
	const hasUserContext = snapshot.status.hasUserContext || (status?.userSoulStatus?.hasUserContext ?? false);
	const hasAgentSoul = snapshot.status.hasAgentSoul || (status?.userSoulStatus?.hasAgentSoul ?? false);

	const activeDraft = useMemo(() => {
		if (active === "user") return snapshot.draft.userContextContent;
		return snapshot.draft.agentSoulContent;
	}, [active, snapshot]);

	const activePath = useMemo(() => {
		if (active === "user") return snapshot.paths.userContextPath;
		return snapshot.paths.agentSoulPath;
	}, [active, snapshot.paths]);

	const updateActive = useCallback(
		(value: string) => {
			setSnapshot((prev) => ({
				...prev,
				draft: active === "user"
					? { ...prev.draft, userContextContent: value }
					: { ...prev.draft, agentSoulContent: value },
			}));
		},
		[active],
	);

	const save = useCallback(
		async (mode: "save" | "save-reload") => {
			if (busy !== "idle") return;
			setBusy(mode);
			setFeedback(null);
			const payload = active === "user"
				? { userContextContent: snapshot.draft.userContextContent }
				: { agentSoulContent: snapshot.draft.agentSoulContent };
			const writeResult = await window.api.userSoul.write(payload);
			if (!writeResult.ok) {
				setFeedback({ kind: "err", text: writeResult.error });
				setBusy("idle");
				return;
			}
			// Mirror the refreshed status from the write response so the
			// "已加载 / 未找到" badges reflect the file we just wrote
			// (a previously-empty USER.md is now 已加载 after the save).
			setSnapshot((prev) => ({ ...prev, status: writeResult.data }));
			if (mode === "save-reload") {
				const reloadResult = await window.api.userSoul.reload();
				if (!reloadResult.ok) {
					setFeedback({ kind: "err", text: reloadResult.error });
					setBusy("idle");
					return;
				}
				// Same for reload — the status cache on the main side is
				// refreshed from disk even if no file content changed.
				setSnapshot((prev) => ({ ...prev, status: reloadResult.data }));
				setFeedback({ kind: "ok", text: "已保存并热重载，下一轮提示词生效" });
			} else {
				setFeedback({ kind: "ok", text: "已保存到磁盘" });
			}
			setBusy("idle");
		},
		[active, snapshot.draft, busy],
	);

	return (
		<section className="user-soul-view" data-testid="user-soul-view">
			<div className="user-soul-eyebrow">04 — Persona · 编辑 USER.md 与 SOUL.md</div>
			<div className="user-soul-header">
				<h2>
					编辑<em>用户档案</em>与<em>人格</em>
					<span className="count">/ 写完点保存并热重载</span>
				</h2>
				<div className="user-soul-status" data-testid="user-soul-status">
					<span className={hasUserContext ? "user-soul-badge on" : "user-soul-badge off"} data-testid="user-soul-badge-user">
						{hasUserContext ? "USER.md 已加载" : "USER.md 未找到"}
					</span>
					<span className={hasAgentSoul ? "user-soul-badge on" : "user-soul-badge off"} data-testid="user-soul-badge-soul">
						{hasAgentSoul ? "SOUL.md 已加载" : "SOUL.md 未找到"}
					</span>
				</div>
			</div>

			<div className="user-soul-tabs" role="tablist" aria-label="USER.md / SOUL.md 切换">
				<button
					type="button"
					role="tab"
					aria-selected={active === "user"}
					className={active === "user" ? "user-soul-tab active" : "user-soul-tab"}
					data-testid="user-soul-tab-user"
					onClick={() => setActive("user")}
				>
					USER.md
				</button>
				<button
					type="button"
					role="tab"
					aria-selected={active === "soul"}
					className={active === "soul" ? "user-soul-tab active" : "user-soul-tab"}
					data-testid="user-soul-tab-soul"
					onClick={() => setActive("soul")}
				>
					SOUL.md
				</button>
			</div>

			<div className="user-soul-path" data-testid="user-soul-path">{activePath || "加载中…"}</div>

			<textarea
				className="user-soul-editor"
				data-testid="user-soul-editor"
				value={activeDraft}
				onChange={(e) => updateActive(e.target.value)}
				disabled={loading}
				spellCheck={false}
				rows={18}
				aria-label={active === "user" ? "USER.md 编辑器" : "SOUL.md 编辑器"}
				placeholder={active === "user"
					? "在这里写一段关于你的描述 — 偏好、技术栈、语气……"
					: "在这里描述 Pi 的人格 — 说话风格、价值观、回答风格……"}
			/>

			<div className="user-soul-actions">
				<button
					type="button"
					className="user-soul-button"
					data-testid="user-soul-save"
					disabled={busy !== "idle" || loading}
					onClick={() => void save("save")}
				>
					{busy === "save" ? "保存中…" : "保存"}
				</button>
				<button
					type="button"
					className="user-soul-button primary"
					data-testid="user-soul-save-reload"
					disabled={busy !== "idle" || loading}
					onClick={() => void save("save-reload")}
				>
					{busy === "save-reload" ? "保存并热重载…" : "保存并热重载"}
				</button>
				{feedback ? (
					<span
						className={feedback.kind === "ok" ? "user-soul-feedback ok" : "user-soul-feedback err"}
						role={feedback.kind === "err" ? "alert" : undefined}
						data-testid="user-soul-feedback"
					>
						{feedback.text}
					</span>
				) : null}
			</div>

			<p className="user-soul-hint">
				文件位置在 <code>~/.pi/agent/</code> 下。点「保存并热重载」会重启 Pi 子进程让下一轮对话拿到最新的 USER/SOUL 上下文；不重启 Pi 只改文件的话，等下次启动 APP 生效。
			</p>
		</section>
	);
}