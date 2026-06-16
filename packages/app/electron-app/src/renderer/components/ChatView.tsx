import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type JSX } from "react";
import { ArrowUp, Square as Stop, Paperclip } from "lucide-react";
import type { ChatMessage, SessionInfo } from "../../shared/api";
import { ChatEmptyState } from "./ChatEmptyState";

export interface ChatViewHandle {
	/** Set the composer text (e.g. from clicking a Hero suggestion pill). */
	setText: (text: string) => void;
}

export interface ChatViewProps {
	messages: ChatMessage[];
	isStreaming: boolean;
	session: SessionInfo | null;
	onSend: (content: string) => void;
	onAbort: () => void;
}

export const ChatView = forwardRef<ChatViewHandle, ChatViewProps>(function ChatView(
	props,
	ref,
): JSX.Element {
	const { messages, isStreaming, session, onSend, onAbort } = props;
	const [draft, setDraft] = useState<string>("");
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);
	// rAF id for the focus-and-resize callback fired from setText /
	// handleSuggestion. Tracked so we can cancel the rAF if the component
	// unmounts before the next frame.
	const rafRef = useRef<number | null>(null);

	const autoResize = (): void => {
		const el = textareaRef.current;
		if (!el) return;
		el.style.height = "auto";
		el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
	};

	useImperativeHandle(
		ref,
		() => ({
			setText(text: string) {
				setDraft(text);
				if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
				rafRef.current = requestAnimationFrame(() => {
					rafRef.current = null;
					autoResize();
					const el = textareaRef.current;
					if (el) {
						el.setSelectionRange(text.length, text.length);
						el.focus();
					}
				});
			},
		}),
		[],
	);

	// Cancel any pending rAF on unmount to avoid focusing a detached node.
	useEffect(() => {
		return () => {
			if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
		};
	}, []);

	useEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		el.scrollTop = el.scrollHeight;
	}, [messages]);

	const submit = () => {
		const trimmed = draft.trim();
		if (trimmed.length === 0 || isStreaming) return;
		setDraft("");
		onSend(trimmed);
		// Reset textarea height after the empty draft applies.
		if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
		rafRef.current = requestAnimationFrame(() => {
			rafRef.current = null;
			autoResize();
		});
	};

	const handleSuggestion = (text: string) => {
		setDraft(text);
		if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
		rafRef.current = requestAnimationFrame(() => {
			rafRef.current = null;
			autoResize();
			textareaRef.current?.focus();
		});
	};

	const canSend = !isStreaming && draft.trim().length > 0;
	const placeholder = isStreaming
		? "正在生成回复…"
		: "输入消息…（Shift+Enter 换行）";

	return (
		<section className="chat" data-testid="chat-view">
			<header className="chat-header">
				<h2>{session?.name ?? "新对话"}</h2>
				<span className="chat-header-meta">
					{messages.length.toString().padStart(2, "0")} turns · {isStreaming ? "streaming" : "idle"}
				</span>
			</header>
			<div className="chat-scroll" ref={scrollRef} data-testid="chat-scroll">
				{messages.length === 0 ? (
					<ChatEmptyState onSelectSuggestion={handleSuggestion} />
				) : (
					<ul className="messages">
						{messages.map((m, idx) => {
							const isLastAssistant = idx === messages.length - 1 && m.role === "assistant";
							const showCursor = isStreaming && isLastAssistant && (m.content?.length ?? 0) === 0;
							return (
								<li
									key={m.id}
									className={`message message-${m.role}`}
									data-testid="message"
								>
									<div className="message-meta">
										<span className="message-index" aria-hidden="true" />
										<span className="message-role">{m.role}</span>
									</div>
									<div className="message-body">
										<pre className="message-content">
											{m.content || (showCursor ? "" : "")}
											{isStreaming && isLastAssistant ? <span className="streaming-cursor" aria-hidden="true" /> : null}
										</pre>
										{m.toolCalls && m.toolCalls.length > 0 ? (
											<ul className="tool-calls">
												{m.toolCalls.map((t) => (
													<li key={t.id} className="tool-call">
														<span className="tool-prefix">›</span>
														<span className="tool-name">{t.name}</span>
													</li>
												))}
											</ul>
										) : null}
									</div>
								</li>
							);
						})}
					</ul>
				)}
			</div>
			<footer className="chat-input-area">
				<div className="chat-input-wrapper">
					<span className="chat-input-prompt">
						{isStreaming ? "▌ generating" : "▌ prompt"}
					</span>
					<textarea
						ref={textareaRef}
						className="chat-input"
						placeholder={placeholder}
						value={draft}
						rows={1}
						onChange={(e) => {
							setDraft(e.target.value);
							autoResize();
						}}
						onKeyDown={(e) => {
							if (e.key === "Enter" && !e.shiftKey) {
								e.preventDefault();
								submit();
							}
						}}
						disabled={isStreaming}
						data-testid="composer"
					/>
					<div className="chat-input-toolbar">
						<button
							type="button"
							className="chat-attach-btn"
							title="附件"
							aria-label="附件"
							disabled
							data-testid="attach-button"
						>
							<Paperclip size={14} />
						</button>
						<span className="chat-input-hint">
							{isStreaming ? "ESC to stop" : "Enter to send · Shift+Enter newline"}
						</span>
						<div className="chat-input-toolbar-spacer" />
						{isStreaming ? (
							<button
								type="button"
								className="chat-send-btn chat-stop-btn"
								onClick={onAbort}
								title="停止"
								aria-label="停止"
								data-testid="stop-button"
							>
								<Stop size={12} />
								<span>Stop</span>
							</button>
						) : (
							<button
								type="button"
								className="chat-send-btn"
								onClick={submit}
								disabled={!canSend}
								title="发送"
								aria-label="发送"
								data-testid="send-button"
							>
								<span>Send</span>
								<ArrowUp size={14} />
							</button>
						)}
					</div>
				</div>
			</footer>
		</section>
	);
});
