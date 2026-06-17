import { useCallback, useEffect, useMemo, useReducer, useState, type JSX } from "react";
import { MessageSquare, ListTree, Settings as SettingsIcon, PanelLeftClose, PanelLeftOpen, Bot } from "lucide-react";
import type { ChatUpdateEvent, PiStatus, SessionId, SessionInfo } from "../shared/api";
import { chatReducer, initialChatState } from "../shared/message-reducer";
import { ChatView } from "./components/ChatView";
import { SessionList } from "./components/SessionList";
import { SettingsView } from "./components/SettingsView";
import { AgentView } from "./components/AgentView";
import { PokerView } from "./components/PokerView";

type ViewKey = "chat" | "sessions" | "settings" | "agent" | "poker";

interface NavItem {
	view: ViewKey;
	label: string;
	eyebrow: string;
	Icon: typeof MessageSquare;
}

const NAV: NavItem[] = [
	{ view: "chat", label: "聊天", eyebrow: "01 / Converse", Icon: MessageSquare },
	{ view: "sessions", label: "会话", eyebrow: "02 / Sessions", Icon: ListTree },
	{ view: "settings", label: "设置", eyebrow: "03 / Settings", Icon: SettingsIcon },
	{ view: "agent", label: "AGENT", eyebrow: "04 / Agents", Icon: Bot },
];

const SIDEBAR_COLLAPSED_KEY = "boost-me.sidebar.collapsed";

export function App(): JSX.Element {
	const [sessions, setSessions] = useState<SessionInfo[]>([]);
	const [activeId, setActiveId] = useState<SessionId | null>(null);
	const [chat, dispatch] = useReducer(chatReducer, initialChatState);
	const [status, setStatus] = useState<PiStatus | null>(null);
	const [view, setView] = useState<ViewKey>("chat");
	const [error, setError] = useState<string | null>(null);
	const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
		try {
			return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true";
		} catch {
			return false;
		}
	});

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

	const toggleSidebar = useCallback(() => {
		setSidebarCollapsed((prev) => {
			const next = !prev;
			try {
				localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
			} catch {
				/* localStorage may be unavailable; collapse state is best-effort */
			}
			return next;
		});
	}, []);

	const topbarTitle = useMemo<{ title: string; eyebrow: string }>(() => {
		if (view === "chat") {
			return {
				title: activeSession?.name ?? "新对话",
				eyebrow: "Conversation",
			};
		}
		if (view === "sessions") {
			return { title: "所有会话", eyebrow: "Sessions" };
		}
		if (view === "agent") {
			return { title: "AGENT 列表", eyebrow: "Agents" };
		}
		if (view === "poker") {
			return { title: "德州扑克", eyebrow: "Poker" };
		}
		return { title: "设置", eyebrow: "Settings" };
	}, [view, activeSession]);

	const activeIndex = useMemo(() => {
		const idx = NAV.findIndex((n) => n.view === view);
		return idx === -1 ? "00" : String(idx + 1).padStart(2, "0");
	}, [view]);

	const totalMessages = useMemo(
		() => sessions.reduce((sum, s) => sum + s.messageCount, 0),
		[sessions],
	);

	return (
		<div className="app-shell">
			<aside
				className={sidebarCollapsed ? "sidebar collapsed" : "sidebar"}
				data-testid="sidebar"
			>
				<div className="sidebar-brand">
					{!sidebarCollapsed ? (
						<div className="sidebar-brand-stack">
							<span className="sidebar-mark">№ 001</span>
							<span className="sidebar-logo" aria-label="Boost-me">
								boost<span className="accent">·</span>me
							</span>
						</div>
					) : (
						<span className="sidebar-logo" aria-label="Boost-me" style={{ fontSize: 16 }}>
							b<span className="accent">·</span>m
						</span>
					)}
					<button
						type="button"
						className="sidebar-collapse-toggle"
						onClick={toggleSidebar}
						aria-label={sidebarCollapsed ? "展开侧边栏" : "折叠侧边栏"}
						title={sidebarCollapsed ? "展开侧边栏" : "折叠侧边栏"}
						data-testid="sidebar-collapse-toggle"
					>
						{sidebarCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
					</button>
				</div>

				<nav className="sidebar-nav" aria-label="主导航">
					{!sidebarCollapsed ? <span className="sidebar-nav-section">Workspace</span> : null}
					{NAV.map(({ view: v, label, Icon }) => {
						const active = view === v;
						const meta = v === "chat" ? String(chat.messages.length).padStart(2, "0")
							: v === "sessions" ? String(sessions.length).padStart(2, "0")
							: v === "agent"
								? "●"
								: "—";
						return (
							<button
								key={v}
								type="button"
								className={active ? "sidebar-nav-item active" : "sidebar-nav-item"}
								onClick={() => setView(v)}
								title={label}
								aria-label={label}
								aria-current={active ? "page" : undefined}
								data-testid={`nav-${v}`}
							>
								<Icon size={15} aria-hidden="true" />
								<span className="sidebar-nav-label">{label}</span>
								<span className="sidebar-nav-meta">{meta}</span>
							</button>
						);
					})}
				</nav>

				<div className="sidebar-footer">
					<div className="sidebar-user" title="Boost-me Agent">
						<span className="sidebar-user-mark" aria-hidden="true">B</span>
						{!sidebarCollapsed ? (
							<div className="sidebar-user-stack">
								<span className="sidebar-user-label">Boost-me</span>
								<span className="sidebar-user-sub">{status?.modelId ?? "agent"}</span>
							</div>
						) : null}
					</div>
				</div>
			</aside>

			<main className="main">
				<nav className="topbar" aria-label="视图标题">
					<span className="topbar-breadcrumb">
						<span>Boost-me</span>
						<span className="sep">/</span>
						<span>{activeIndex}</span>
						<span className="sep">/</span>
						<span>{topbarTitle.eyebrow}</span>
					</span>
					<span className="topbar-title">{topbarTitle.title}</span>
					<div className="topbar-spacer" />
					{error ? (
						<span className="error-pill" role="alert">{error}</span>
					) : (
						<span className="topbar-meta">
							<span className="dot" aria-hidden="true" />
							<span>{totalMessages.toString().padStart(3, "0")} msgs · {sessions.length.toString().padStart(2, "0")} sessions</span>
						</span>
					)}
				</nav>
				{view === "chat" ? (
					<ChatView
						messages={chat.messages}
						isStreaming={chat.isStreaming}
						session={activeSession}
						onSend={handleSend}
						onAbort={handleAbort}
					/>
				) : view === "sessions" ? (
					<section className="sessions" data-testid="sessions-view">
						<div className="sessions-eyebrow">02 — Sessions · A running index</div>
						<div className="sessions-header">
							<h2>
								所有<em>会话</em>
								<span className="count">/ {sessions.length.toString().padStart(2, "0")} total</span>
							</h2>
							<button
								type="button"
								className="sessions-new"
								onClick={() => void handleCreate()}
								data-testid="sessions-new"
							>
								+ New
							</button>
						</div>
						<SessionList
							sessions={sessions}
							activeId={activeId}
							onSelect={handleSelect}
							onDelete={handleDelete}
							onRename={handleRename}
						/>
					</section>
				) : view === "agent" ? (
					<AgentView onEnterPoker={() => setView("poker")} />
				) : view === "poker" ? (
					<PokerView onBackToAgent={() => setView("agent")} />
				) : (
					<SettingsView status={status} sessions={sessions} />
				)}
			</main>
		</div>
	);
}
