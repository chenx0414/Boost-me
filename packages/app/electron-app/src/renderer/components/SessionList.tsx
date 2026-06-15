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
			<div className="session-list empty">
				<p>No sessions yet.</p>
				<p className="hint">Click "New chat" to begin.</p>
			</div>
		);
	}

	return (
		<ul className="session-list" data-testid="session-list">
			{sessions.map((s) => {
				const isActive = s.id === activeId;
				const isEditing = editingId === s.id;
				return (
					<li
						key={s.id}
						className={isActive ? "session-item active" : "session-item"}
						data-testid="session-item"
					>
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
									{s.messageCount} msg
								</span>
							</button>
						)}
						<div className="session-actions">
							<button
								type="button"
								className="icon-button"
								aria-label={`Rename ${s.name}`}
								onClick={() => beginEdit(s)}
							>
								edit
							</button>
							<button
								type="button"
								className="icon-button danger"
								aria-label={`Delete ${s.name}`}
								onClick={() => onDelete(s.id)}
							>
								del
							</button>
						</div>
					</li>
				);
			})}
		</ul>
	);
}
