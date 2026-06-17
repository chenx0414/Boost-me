import { useState, type JSX } from "react";
import type { SessionId, SessionInfo } from "../../shared/api";

export interface SessionListProps {
	sessions: SessionInfo[];
	activeId: SessionId | null;
	onSelect: (id: SessionId) => void;
	onDelete: (id: SessionId) => void;
	onRename: (id: SessionId, name: string) => void;
}

export function SessionList(props: SessionListProps): JSX.Element {
	const { sessions, activeId, onSelect, onDelete, onRename } = props;
	const [editingId, setEditingId] = useState<SessionId | null>(null);
	const [draft, setDraft] = useState<string>("");

	const beginEdit = (session: SessionInfo) => {
		setEditingId(session.id);
		setDraft(session.name);
	};

	const commitEdit = (id: SessionId) => {
		const trimmed = draft.trim();
		if (trimmed.length > 0) {
			onRename(id, trimmed);
		}
		setEditingId(null);
		setDraft("");
	};

	if (sessions.length === 0) {
		return (
			<div className="session-list empty" data-testid="session-list-empty">
				<p>还没有会话</p>
				<span className="hint">Click + New to start a conversation</span>
			</div>
		);
	}

	return (
		<ul className="session-list" data-testid="session-list">
			{sessions.map((s, idx) => {
				const isActive = s.id === activeId;
				const isEditing = editingId === s.id;
				return (
					<li
						key={s.id}
						className={isActive ? "session-item active" : "session-item"}
						data-testid="session-item"
					>
						<span className="session-item-index">
							{String(idx + 1).padStart(3, "0")}
						</span>
						{isEditing ? (
							<input
								type="text"
								className="rename-input"
								value={draft}
								autoFocus
								onChange={(e) => setDraft(e.target.value)}
								onBlur={() => commitEdit(s.id)}
								onKeyDown={(e) => {
									if (e.key === "Enter") {
										commitEdit(s.id);
									} else if (e.key === "Escape") {
										setEditingId(null);
										setDraft("");
									}
								}}
							/>
						) : (
							<button
								type="button"
								className="session-button"
								onClick={() => onSelect(s.id)}
								onDoubleClick={() => beginEdit(s)}
							>
								<span className="session-name">{s.name}</span>
								<span className="session-meta">
									{s.messageCount} 条消息
								</span>
							</button>
						)}
						{!isEditing ? (
							<span className="session-item-index">
								{s.messageCount.toString().padStart(3, "0")} m
							</span>
						) : (
							<span />
						)}
						<div className="session-actions">
							<button
								type="button"
								className="icon-button"
								aria-label={`重命名 ${s.name}`}
								title="重命名"
								onClick={() => beginEdit(s)}
							>
								重命名
							</button>
							<button
								type="button"
								className="icon-button danger"
								aria-label={`删除 ${s.name}`}
								title="删除"
								onClick={() => onDelete(s.id)}
							>
								删除
							</button>
						</div>
					</li>
				);
			})}
		</ul>
	);
}
