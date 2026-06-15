import { useEffect, useRef, useState, type JSX } from "react";
import type { ChatMessage, SessionInfo } from "../../shared/api";

export interface ChatViewProps {
	messages: ChatMessage[];
	isStreaming: boolean;
	session: SessionInfo | null;
	onSend: (content: string) => void;
	onAbort: () => void;
}

export function ChatView(props: ChatViewProps): JSX.Element {
	const { messages, isStreaming, session, onSend, onAbort } = props;
	const [draft, setDraft] = useState<string>("");
	// Ref guard against double-submit within a single React batch (React 19
	// batches the setDraft("") + onSend so the second click before re-render
	// would otherwise see the old draft and fire again).
	const submittingRef = useRef<boolean>(false);
	const scrollRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		el.scrollTop = el.scrollHeight;
	}, [messages]);

	const submit = () => {
		if (submittingRef.current) return;
		const trimmed = draft.trim();
		if (trimmed.length === 0 || isStreaming) return;
		submittingRef.current = true;
		setDraft("");
		try {
			onSend(trimmed);
		} finally {
			// Release the guard on the next tick so subsequent re-renders
			// pick up the new isStreaming state.
			queueMicrotask(() => {
				submittingRef.current = false;
			});
		}
	};

	return (
		<section className="chat" data-testid="chat-view">
			<header className="chat-header">
				<h2>{session?.name ?? "Boost-me"}</h2>
				{isStreaming ? (
					<button type="button" className="abort" onClick={onAbort}>
						Stop
					</button>
				) : null}
			</header>
			<div className="chat-scroll" ref={scrollRef} data-testid="chat-scroll">
				{messages.length === 0 ? (
					<div className="empty-state">
						<p>Start a conversation with the Pi agent.</p>
						<p className="hint">Tip: configure credentials in <code>~/.pi/agent/auth.json</code> first.</p>
					</div>
				) : (
					<ul className="messages">
						{messages.map((m) => (
							<li key={m.id} className={`message message-${m.role}`} data-testid="message">
								<div className="message-role">{m.role}</div>
								<pre className="message-content">{m.content || (isStreaming && m.role === "assistant" ? "..." : "")}</pre>
								{m.toolCalls && m.toolCalls.length > 0 ? (
									<ul className="tool-calls">
										{m.toolCalls.map((t) => (
											<li key={t.id} className="tool-call">
												<span className="tool-name">{t.name}</span>
											</li>
										))}
									</ul>
								) : null}
							</li>
						))}
					</ul>
				)}
			</div>
			<footer className="chat-input">
				<textarea
					className="composer"
					placeholder={isStreaming ? "Generating..." : "Send a message..."}
					value={draft}
					rows={3}
					onChange={(e) => setDraft(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.shiftKey) {
							e.preventDefault();
							submit();
						}
					}}
					disabled={isStreaming}
					data-testid="composer"
				/>
				<button
					type="button"
					className="send"
					onClick={submit}
					disabled={isStreaming || draft.trim().length === 0}
					data-testid="send-button"
				>
					Send
				</button>
			</footer>
		</section>
	);
}
