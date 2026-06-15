import { useCallback, useEffect, useMemo, useReducer, useState, type JSX } from "react";
import type { ChatUpdateEvent, PiStatus, SessionId, SessionInfo } from "../shared/api";
import { chatReducer, initialChatState } from "../shared/message-reducer";
import { ChatView } from "./components/ChatView";
import { SessionList } from "./components/SessionList";
import { SettingsView } from "./components/SettingsView";

type ViewKey = "chat" | "settings";

export function App(): JSX.Element {
	const [sessions, setSessions] = useState<SessionInfo[]>([]);
	const [activeId, setActiveId] = useState<SessionId | null>(null);
	const [chat, dispatch] = useReducer(chatReducer, initialChatState);
	const [status, setStatus] = useState<PiStatus | null>(null);
	const [view, setView] = useState<ViewKey>("chat");
	const [error, setError] = useState<string | null>(null);

	const refreshSessions = useCallback(async () => {
		const result = await window.api.session.list();
		if (result.ok) {
			setSessions(result.data);
		} else {
			setError(result.error);
		}
	}, []);

	const loadStatus = useCallback(async () => {
		const result = await window.api.status();
		if (result.ok) setStatus(result.data);
	}, []);

	const loadHistory = useCallback(async (id: SessionId) => {
		const result = await window.api.chat.history(id);
		if (result.ok) {
			dispatch({ type: "hydrate", messages: result.data });
		} else {
			setError(result.error);
		}
	}, []);

	const handleSelect = useCallback(
		async (id: SessionId) => {
			setError(null);
			const result = await window.api.session.open(id);
			if (!result.ok) {
				setError(result.error);
				return;
			}
			setActiveId(id);
			await loadHistory(id);
		},
		[loadHistory],
	);

	const handleCreate = useCallback(async () => {
		setError(null);
		const result = await window.api.session.create();
		if (!result.ok) {
			setError(result.error);
			return;
		}
		setActiveId(result.data.id);
		dispatch({ type: "reset" });
		await refreshSessions();
	}, [refreshSessions]);

	const handleDelete = useCallback(
		async (id: SessionId) => {
			setError(null);
			const result = await window.api.session.delete(id);
			if (!result.ok) {
				setError(result.error);
				return;
			}
			if (activeId === id) {
				dispatch({ type: "reset" });
				setActiveId(null);
			}
			// Fetch the fresh list (do not rely on the stale `sessions`
			// closure) and pick the first remaining session.
			const fresh = await window.api.session.list();
			if (fresh.ok) {
				setSessions(fresh.data);
				const next = fresh.data[0];
				if (next) {
					await handleSelect(next.id);
				} else {
					await handleCreate();
				}
			} else {
				setError(fresh.error);
			}
		},
		[activeId, handleSelect, handleCreate],
	);

	const handleRename = useCallback(
		async (id: SessionId, name: string) => {
			setError(null);
			const trimmed = name.trim();
			if (trimmed.length === 0) return;
			const result = await window.api.session.rename(id, trimmed);
			if (!result.ok) {
				setError(result.error);
				return;
			}
			await refreshSessions();
		},
		[refreshSessions],
	);

	const handleSend = useCallback(
		async (content: string) => {
			if (!activeId) return;
			dispatch({ type: "send", content });
			const result = await window.api.chat.send(activeId, content);
			if (!result.ok) {
				setError(result.error);
			}
		},
		[activeId],
	);

	const handleAbort = useCallback(async () => {
		if (!activeId) return;
		const result = await window.api.chat.abort(activeId);
		if (!result.ok) {
			setError(result.error);
		}
	}, [activeId]);

	// Subscribe to streaming updates from the main process.
	useEffect(() => {
		const unsubscribe = window.api.chat.onUpdate((event: ChatUpdateEvent) => {
			dispatch({ type: "update", event });
		});
		return unsubscribe;
	}, []);

	// Bootstrap: load sessions and status once on mount.
	useEffect(() => {
		void (async () => {
			await refreshSessions();
			await loadStatus();
			// The main process guarantees at least one session exists.
			const list = await window.api.session.list();
			if (list.ok && list.data.length > 0) {
				const first = list.data[0];
				if (first) {
					await handleSelect(first.id);
				}
			}
		})();
		// Run once on mount.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	const activeSession = useMemo(
		() => sessions.find((s) => s.id === activeId) ?? null,
		[sessions, activeId],
	);

	return (
		<div className="app-shell">
			<aside className="sidebar">
				<header className="sidebar-header">
					<div className="brand">
						<span className="brand-mark" aria-hidden="true">B</span>
						<span className="brand-name">Boost-me</span>
					</div>
					<button type="button" className="new-chat" onClick={() => void handleCreate()}>
						+ New chat
					</button>
				</header>
				<SessionList
					sessions={sessions}
					activeId={activeId}
					onSelect={handleSelect}
					onDelete={handleDelete}
					onRename={handleRename}
				/>
			</aside>
			<main className="main">
				<nav className="topbar" aria-label="Views">
					<button
						type="button"
						className={view === "chat" ? "tab active" : "tab"}
						onClick={() => setView("chat")}
					>
						Chat
					</button>
					<button
						type="button"
						className={view === "settings" ? "tab active" : "tab"}
						onClick={() => setView("settings")}
					>
						Settings
					</button>
					{error ? <span className="error-pill" role="alert">{error}</span> : null}
				</nav>
				{view === "chat" ? (
					<ChatView
						messages={chat.messages}
						isStreaming={chat.isStreaming}
						session={activeSession}
						onSend={handleSend}
						onAbort={handleAbort}
					/>
				) : (
					<SettingsView status={status} sessions={sessions} />
				)}
			</main>
		</div>
	);
}
