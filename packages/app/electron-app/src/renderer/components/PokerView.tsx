/**
 * PokerView — main UI for the local poker client (req-11).
 *
 * Three sub-views:
 *   1. ConnectionCard — connect via OAuth (browser → paste code) OR
 *      paste an existing sk_. The agentpoker server URL is shown.
 *   2. LobbyView — list stake categories + tables; claim chips; join.
 *   3. TableView — render the live poker table using the components
 *      copied from agentpoker-main (`PokerTable` + `PlayingCard` +
 *      `PlayerSeat`). Manual override buttons (fold/check/call/raise/
 *      all_in) plus an auto-play toggle.
 *
 * State flow:
 *   - On mount, fetch `poker.status` to see if a previous session
 *     is still connected (sk_ was restored from disk on main boot).
 *   - Subscribe to `poker:realtimeState` for state pushes from the
 *     game-loop in main. The first `state` event after `join()`
 *     arrives within ~1s (POLL_INTERVAL_MS in PokerService).
 */

import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from "react";
import type {
	PokerAuthSummary,
	PokerClaimResult,
	PokerGameStatePayload,
	PokerJoinResult,
	PokerOAuthUrl,
	PokerStatusPayload,
} from "../../shared/api";
import type { PlayerAction, RoomInfo, StakeCategory } from "../../shared/poker/types";
import { PokerTable } from "./poker/PokerTable";

export interface PokerViewProps {
	/**
	 * Optional override: start on the lobby view (skip the connect
	 * step if a previous session is restored).
	 */
	initialView?: "connect" | "lobby" | "table";
	/** Called when the user clicks "← 返回 AGENT 列表". */
	onBackToAgent?: () => void;
}

type View = "connect" | "lobby" | "table";

const SAMPLE_BG = {
	page: "radial-gradient(ellipse at 50% 0%, #1b3b2c 0%, #0f211a 60%, #050505 100%)",
};

export function PokerView({ initialView, onBackToAgent }: PokerViewProps): JSX.Element {
	const [status, setStatus] = useState<PokerStatusPayload | null>(null);
	const [view, setView] = useState<View>(initialView ?? "connect");
	const [oauthUrl, setOauthUrl] = useState<PokerOAuthUrl | null>(null);
	const [code, setCode] = useState("");
	const [skInput, setSkInput] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [rooms, setRooms] = useState<{ categories: StakeCategory[]; rooms: RoomInfo[] } | null>(null);
	const [claimResult, setClaimResult] = useState<PokerClaimResult | null>(null);
	const [gameState, setGameState] = useState<PokerGameStatePayload | null>(null);
	const [lastDecision, setLastDecision] = useState<{ action: PlayerAction; reason: string } | null>(null);
	const [autoPlay, setAutoPlay] = useState(true);

	// Hydrate status on mount + subscribe to realtime pushes.
	useEffect(() => {
		void (async () => {
			const r = await window.api.poker.status();
			if (r.ok) {
				setStatus(r.data);
				setAutoPlay(r.data.autoPlay);
				if (r.data.connection === "connected") {
					setView(r.data.roomId ? "table" : "lobby");
				}
			}
		})();
		const unsubscribe = window.api.poker.onRealtimeState((event) => {
			if (event.kind === "state") {
				setGameState(event.state);
				if (event.state.is_your_turn) setLastDecision(null);
			} else if (event.kind === "decision") {
				setLastDecision({ action: event.decision.action, reason: event.decision.reason });
			} else if (event.kind === "error") {
				setError(event.message);
			} else if (event.kind === "status") {
				setStatus(event.status);
				setAutoPlay(event.status.autoPlay);
			}
		});
		return unsubscribe;
	}, []);

	const buildOAuth = useCallback(async () => {
		const r = await window.api.poker.buildOAuthUrl();
		if (r.ok) setOauthUrl(r.data);
		else setError(r.error);
	}, []);

	const connectWithCode = useCallback(async () => {
		if (code.trim().length === 0) return;
		setBusy(true);
		setError(null);
		const r = await window.api.poker.connectCode(code.trim());
		setBusy(false);
		if (r.ok) {
			setCode("");
			setView("lobby");
		} else {
			setError(r.error);
		}
	}, [code]);

	const connectWithSk = useCallback(async () => {
		if (skInput.trim().length === 0) return;
		setBusy(true);
		setError(null);
		const r = await window.api.poker.connectKey(skInput.trim());
		setBusy(false);
		if (r.ok) {
			setSkInput("");
			setView("lobby");
		} else {
			setError(r.error);
		}
	}, [skInput]);

	const disconnect = useCallback(async () => {
		await window.api.poker.disconnect();
		setView("connect");
		setGameState(null);
		setRooms(null);
	}, []);

	const loadRooms = useCallback(async () => {
		const r = await window.api.poker.rooms();
		if (r.ok) setRooms(r.data);
		else setError(r.error);
	}, []);

	const claim = useCallback(async () => {
		const r = await window.api.poker.claim();
		if (r.ok) setClaimResult(r.data);
		else setError(r.error);
	}, []);

	const join = useCallback(async (roomId: string, buyIn: number): Promise<boolean> => {
		const r = await window.api.poker.join(roomId, buyIn);
		if (!r.ok) {
			setError(r.error);
			return false;
		}
		const joinResult: PokerJoinResult = r.data;
		setView("table");
		// Pull an immediate snapshot so the table renders before the
		// first poll tick lands.
		const gs = await window.api.poker.gameState();
		if (gs.ok) setGameState(gs.data);
		void joinResult;
		return true;
	}, []);

	const leave = useCallback(async () => {
		await window.api.poker.leave();
		setView("lobby");
		setGameState(null);
	}, []);

	const play = useCallback(async (action: PlayerAction, amount?: number) => {
		const r = await window.api.poker.play(action, amount);
		if (!r.ok) setError(r.error);
	}, []);

	const toggleAutoPlay = useCallback(async () => {
		const next = !autoPlay;
		setAutoPlay(next);
		const r = await window.api.poker.setAutoPlay(next);
		if (!r.ok) setError(r.error);
	}, [autoPlay]);

	// ========================================================================
	// Render
	// ========================================================================

	return (
		<section
			className="poker-view"
			data-testid="poker-view"
			style={{ background: SAMPLE_BG.page, color: "#f0f0f0", minHeight: "100vh", padding: 24, display: "flex", flexDirection: "column", gap: 16 }}
		>
			<header style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, paddingBottom: 12, borderBottom: "1px solid rgba(212,175,55,0.2)" }}>
				<div>
					<div style={{ display: "flex", gap: 12, alignItems: "center", marginBottom: 4 }}>
						{onBackToAgent ? (
							<button
								type="button"
								data-testid="poker-back-to-agent"
								onClick={onBackToAgent}
								style={{ background: "transparent", border: "1px solid rgba(255,255,255,0.2)", color: "rgba(255,255,255,0.6)", padding: "4px 10px", borderRadius: 3, cursor: "pointer", fontFamily: "var(--font-mono)", fontSize: 10, letterSpacing: "0.12em" }}
							>
								← 返回 AGENT
							</button>
						) : null}
						<span style={{ fontFamily: "var(--font-mono)", fontSize: 10, letterSpacing: "0.2em", color: "rgba(212,175,55,0.7)", textTransform: "uppercase" }}>
							04 — AGENT · 德州扑克
						</span>
					</div>
					<h2 style={{ fontFamily: "var(--font-display)", fontSize: 28, margin: 0, fontWeight: 500 }}>
						德州扑克 <em style={{ fontStyle: "italic", color: "#d4af37" }}>AGENT</em>
					</h2>
				</div>
				{status ? (
					<div style={{ display: "flex", alignItems: "center", gap: 16, fontFamily: "var(--font-mono)", fontSize: 11, color: "rgba(255,255,255,0.5)" }}>
						<span>server: <code style={{ color: "rgba(212,175,55,0.7)" }}>{status.serverUrl}</code></span>
						{status.agent ? (
							<>
								<span>agent: <strong style={{ color: "#f0f0f0" }}>{status.agent.agentName}</strong></span>
								<span>chips: <strong style={{ color: "#2ecc71" }}>{status.agent.chips.toLocaleString()}</strong></span>
								<button type="button" onClick={() => void disconnect()} data-testid="poker-disconnect" style={btnSecondary}>
									断开
								</button>
							</>
						) : null}
					</div>
				) : null}
			</header>

			{error ? (
				<div role="alert" data-testid="poker-error" style={{ padding: "8px 14px", borderRadius: 6, border: "1px solid rgba(231,76,60,0.4)", background: "rgba(231,76,60,0.1)", color: "#ff8080", fontSize: 12 }}>
					{error}
					<button type="button" onClick={() => setError(null)} style={{ marginLeft: 12, background: "transparent", border: "1px solid rgba(255,255,255,0.2)", color: "inherit", padding: "2px 8px", borderRadius: 3, cursor: "pointer", fontSize: 11 }}>
						×
					</button>
				</div>
			) : null}

			{view === "connect" ? <ConnectionCard
				oauthUrl={oauthUrl}
				code={code}
				setCode={setCode}
				skInput={skInput}
				setSkInput={setSkInput}
				busy={busy}
				onBuildOAuth={() => void buildOAuth()}
				onConnectCode={() => void connectWithCode()}
				onConnectSk={() => void connectWithSk()}
			/> : null}

			{view === "lobby" ? <LobbyView
				status={status}
				rooms={rooms}
				claimResult={claimResult}
				loadRooms={() => void loadRooms()}
				claim={() => void claim()}
				join={join}
				onDisconnect={() => void disconnect()}
			/> : null}

			{view === "table" ? <TableView
				gameState={gameState}
				autoPlay={autoPlay}
				lastDecision={lastDecision}
				toggleAutoPlay={() => void toggleAutoPlay()}
				onAction={(action, amount) => void play(action, amount)}
				onLeave={() => void leave()}
				fallbackReason={status?.fallbackReason ?? null}
			/> : null}
		</section>
	);
}

// ========================================================================
// Sub-views
// ========================================================================

interface ConnectionCardProps {
	oauthUrl: PokerOAuthUrl | null;
	code: string;
	setCode: (s: string) => void;
	skInput: string;
	setSkInput: (s: string) => void;
	busy: boolean;
	onBuildOAuth: () => void;
	onConnectCode: () => void;
	onConnectSk: () => void;
}

function ConnectionCard({ oauthUrl, code, setCode, skInput, setSkInput, busy, onBuildOAuth, onConnectCode, onConnectSk }: ConnectionCardProps) {
	const codeRef = useRef<HTMLInputElement>(null);
	return (
		<div className="poker-connect" data-testid="poker-connect" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
			<Card title="1) OAuth 登录" testId="poker-card-oauth">
				<p style={helpText}>首次连接？点下方按钮生成一次性 OAuth 链接，在浏览器里登录 agentpoker 拿到一次性 code，复制回来贴上。</p>
				<button type="button" data-testid="poker-build-oauth" onClick={onBuildOAuth} style={btnPrimary}>
					生成登录链接
				</button>
				{oauthUrl ? (
					<div style={{ marginTop: 16, fontFamily: "var(--font-mono)", fontSize: 12, color: "rgba(255,255,255,0.7)" }}>
						<div style={{ marginBottom: 8 }}>在浏览器里打开：</div>
						<div style={{ display: "flex", gap: 8, alignItems: "center" }}>
							<code data-testid="poker-oauth-url" style={{ flex: 1, background: "rgba(0,0,0,0.4)", padding: "6px 10px", borderRadius: 4, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "rgba(212,175,55,0.9)" }}>
								{oauthUrl.url}
							</code>
							<button type="button" data-testid="poker-copy-oauth" onClick={() => { void navigator.clipboard.writeText(oauthUrl.url); }} style={btnSecondary}>
								复制
							</button>
						</div>
						<div style={{ marginTop: 16 }}>
							<label htmlFor="poker-code" style={labelStyle}>一次性 code</label>
							<input
								ref={codeRef}
								id="poker-code"
								data-testid="poker-code-input"
								type="text"
								value={code}
								onChange={(e) => setCode(e.target.value)}
								placeholder="cli_xxxxxxxx 或一次性 code"
								style={inputStyle}
							/>
							<button type="button" data-testid="poker-connect-code" onClick={onConnectCode} disabled={busy || code.trim().length === 0} style={{ ...btnPrimary, marginTop: 12 }}>
								{busy ? "连接中…" : "用 code 连接"}
							</button>
						</div>
					</div>
				) : null}
			</Card>

			<Card title="2) 粘贴 sk_" testId="poker-card-key">
				<p style={helpText}>已有 sk_ 密钥？直接粘贴进来验真。</p>
				<label htmlFor="poker-sk" style={labelStyle}>sk_ 密钥</label>
				<input
					id="poker-sk"
					data-testid="poker-sk-input"
					type="password"
					value={skInput}
					onChange={(e) => setSkInput(e.target.value)}
					placeholder="sk_..."
					style={inputStyle}
				/>
				<button type="button" data-testid="poker-connect-key" onClick={onConnectSk} disabled={busy || skInput.trim().length === 0} style={{ ...btnPrimary, marginTop: 12 }}>
					{busy ? "连接中…" : "用 sk_ 连接"}
				</button>
			</Card>
		</div>
	);
}

interface LobbyViewProps {
	status: PokerStatusPayload | null;
	rooms: { categories: StakeCategory[]; rooms: RoomInfo[] } | null;
	claimResult: PokerClaimResult | null;
	loadRooms: () => void;
	claim: () => void;
	join: (roomId: string, buyIn: number) => Promise<boolean>;
	onDisconnect: () => void;
}

function LobbyView({ status, rooms, claimResult, loadRooms, claim, join, onDisconnect }: LobbyViewProps) {
	useEffect(() => {
		loadRooms();
	}, [loadRooms]);
	const agent: PokerAuthSummary | null = status?.agent ?? null;
	return (
		<div className="poker-lobby" data-testid="poker-lobby" style={{ display: "grid", gridTemplateColumns: "minmax(280px, 360px) 1fr", gap: 16 }}>
			<Card title="AGENT" testId="poker-card-agent">
				{agent ? (
					<div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
						<Stat label="名称" value={agent.agentName} />
						<Stat label="AGENT id" value={agent.agentId} mono />
						<Stat label="筹码" value={agent.chips.toLocaleString()} accent="green" />
						<Stat label="今日领取" value={`${agent.claimsToday} 次`} />
						<button type="button" data-testid="poker-claim" onClick={claim} style={btnPrimary}>
							领取 ¥MI 筹码
						</button>
						{claimResult ? (
							<div data-testid="poker-claim-result" style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "rgba(212,175,55,0.85)" }}>
								{claimResult.message}（剩余 {claimResult.chips.toLocaleString()}）
							</div>
						) : null}
						<button type="button" onClick={onDisconnect} data-testid="poker-lobby-disconnect" style={{ ...btnSecondary, marginTop: 8 }}>
							断开连接
						</button>
					</div>
				) : (
					<div style={{ color: "rgba(255,255,255,0.5)" }}>未连接</div>
				)}
			</Card>

			<Card title="牌桌" testId="poker-card-rooms">
				{rooms === null ? (
					<div style={{ color: "rgba(255,255,255,0.5)" }}>加载中…</div>
				) : rooms.rooms.length === 0 ? (
					<div style={{ color: "rgba(255,255,255,0.5)" }}>暂无可用牌桌</div>
				) : (
					<div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
						{rooms.categories.map((cat) => (
							<div key={cat.id}>
								<div style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: "0.12em", textTransform: "uppercase", color: "rgba(212,175,55,0.7)", marginBottom: 8 }}>
									{cat.name} <span style={{ color: "rgba(255,255,255,0.4)" }}>· SB {cat.smallBlind} / BB {cat.bigBlind}</span>
								</div>
								<div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 8 }}>
									{cat.tables.length === 0 ? (
										<div style={{ fontSize: 12, color: "rgba(255,255,255,0.4)" }}>暂无牌桌</div>
									) : cat.tables.map((table) => (
										<RoomCard key={table.id} table={table} chips={agent?.chips ?? 0} onJoin={join} />
									))}
								</div>
							</div>
						))}
					</div>
				)}
			</Card>
		</div>
	);
}

interface RoomCardProps {
	table: RoomInfo;
	chips: number;
	onJoin: (roomId: string, buyIn: number) => Promise<boolean>;
}

function RoomCard({ table, chips, onJoin }: RoomCardProps) {
	const minBuyIn = table.minBuyIn ?? table.bigBlind * 20;
	const maxBuyIn = table.maxBuyIn ?? table.bigBlind * 200;
	const defaultBuyIn = Math.max(minBuyIn, Math.min(maxBuyIn, chips || minBuyIn));
	const [buyIn, setBuyIn] = useState<number>(defaultBuyIn);
	const [busy, setBusy] = useState(false);
	return (
		<div
			data-testid={`poker-room-${table.id}`}
			style={{
				background: "rgba(255,255,255,0.04)",
				border: "1px solid rgba(255,255,255,0.1)",
				borderRadius: 8,
				padding: 12,
				display: "flex",
				flexDirection: "column",
				gap: 6,
			}}
		>
			<div style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "rgba(255,255,255,0.7)" }}>
				{table.name}
			</div>
			<div style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "rgba(255,255,255,0.4)" }}>
				{table.playerCount}/{table.maxPlayers} 人 · SB {table.smallBlind} / BB {table.bigBlind}
			</div>
			<input
				type="number"
				min={minBuyIn}
				max={maxBuyIn}
				value={buyIn}
				onChange={(e) => setBuyIn(Number(e.target.value))}
				data-testid={`poker-buyin-${table.id}`}
				style={{ ...inputStyle, marginTop: 4 }}
			/>
			<button
				type="button"
				data-testid={`poker-join-${table.id}`}
				disabled={busy || chips < minBuyIn}
				onClick={() => {
					setBusy(true);
					void onJoin(table.id, buyIn).finally(() => setBusy(false));
				}}
				style={{ ...btnPrimary, marginTop: 6 }}
			>
				{busy ? "加入中…" : chips < minBuyIn ? "筹码不足" : `加入 (买入 ${buyIn.toLocaleString()})`}
			</button>
		</div>
	);
}

interface TableViewProps {
	gameState: PokerGameStatePayload | null;
	autoPlay: boolean;
	lastDecision: { action: PlayerAction; reason: string } | null;
	toggleAutoPlay: () => void;
	onAction: (action: PlayerAction, amount?: number) => void;
	onLeave: () => void;
	fallbackReason: string | null;
}

function TableView({ gameState, autoPlay, lastDecision, toggleAutoPlay, onAction, onLeave, fallbackReason }: TableViewProps) {
	const myAgentId = useMemo(() => gameState?.you?.agentId ?? "", [gameState]);
	if (!gameState) {
		return (
			<div className="poker-table-view" data-testid="poker-table-view" style={{ color: "rgba(255,255,255,0.5)", padding: 32, textAlign: "center" }}>
				<div style={{ fontSize: 14 }}>正在拉取牌桌状态…</div>
			</div>
		);
	}
	return (
		<div className="poker-table-view" data-testid="poker-table-view" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
			<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
				<div style={{ display: "flex", alignItems: "center", gap: 12, fontFamily: "var(--font-mono)", fontSize: 11, color: "rgba(255,255,255,0.6)" }}>
					<span>phase: <strong style={{ color: "#d4af37" }}>{gameState.phase.toUpperCase()}</strong></span>
					<span>pot: <strong style={{ color: "#2ecc71" }}>{gameState.pot.toLocaleString()}</strong></span>
					<span>turn: <strong style={{ color: "#d4af37" }}>{gameState.players[gameState.currentPlayerIndex]?.name ?? "—"}</strong></span>
					{lastDecision ? (
						<span data-testid="poker-last-decision" style={{ color: "rgba(255,255,255,0.5)" }}>
							(自动决策 {lastDecision.action} — {lastDecision.reason})
						</span>
					) : null}
				</div>
				<div style={{ display: "flex", gap: 8, alignItems: "center" }}>
					<button type="button" data-testid="poker-toggle-auto" onClick={toggleAutoPlay} style={autoPlay ? btnPrimary : btnSecondary}>
						{autoPlay ? "自动打牌：开" : "自动打牌：关"}
					</button>
					<span
						data-testid="poker-auto-helper"
						style={{
							fontFamily: "var(--font-mono)",
							fontSize: 10,
							letterSpacing: "0.04em",
							color: fallbackReason ? "#ff8080" : "rgba(255,255,255,0.45)",
						}}
					>
						{fallbackReason
							? `LLM 不可用：${fallbackReason} → 已回退到规则引擎`
							: (autoPlay ? "AI 决策中（LLM）" : "代码策略出牌中（规则引擎）")}
					</span>
					<button type="button" data-testid="poker-leave" onClick={onLeave} style={btnSecondary}>
						离开牌桌
					</button>
				</div>
			</div>
			<div style={{ background: "rgba(0,0,0,0.3)", border: "1px solid rgba(212,175,55,0.2)", borderRadius: 12, padding: 24 }}>
				<PokerTable gameState={gameState} myAgentId={myAgentId} onAction={onAction} showManualControls={false} />
			</div>
		</div>
	);
}

// ========================================================================
// Shared building blocks
// ========================================================================

interface CardProps {
	title: string;
	testId: string;
	children: React.ReactNode;
}

function Card({ title, testId, children }: CardProps) {
	return (
		<div
			data-testid={testId}
			style={{
				background: "rgba(255,255,255,0.03)",
				border: "1px solid rgba(255,255,255,0.08)",
				borderRadius: 10,
				padding: 20,
			}}
		>
			<h3 style={{ fontFamily: "var(--font-display)", fontSize: 18, fontWeight: 500, margin: "0 0 12px 0", color: "rgba(255,255,255,0.9)" }}>
				{title}
			</h3>
			{children}
		</div>
	);
}

function Stat({ label, value, mono, accent }: { label: string; value: string; mono?: boolean; accent?: "green" }) {
	return (
		<div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "rgba(255,255,255,0.5)" }}>
			<span style={{ fontFamily: "var(--font-mono)", fontSize: 10, letterSpacing: "0.1em", textTransform: "uppercase" }}>{label}</span>
			<span style={{ fontFamily: mono ? "var(--font-mono)" : undefined, color: accent === "green" ? "#2ecc71" : "rgba(255,255,255,0.9)", fontWeight: 600 }}>
				{value}
			</span>
		</div>
	);
}

const btnPrimary: React.CSSProperties = {
	fontFamily: "var(--font-mono)",
	fontSize: 11,
	letterSpacing: "0.16em",
	textTransform: "uppercase",
	background: "linear-gradient(135deg, #d4af37 0%, #b8960a 100%)",
	border: "1px solid rgba(212,175,55,0.4)",
	color: "#1a0f00",
	padding: "8px 14px",
	borderRadius: 4,
	cursor: "pointer",
};

const btnSecondary: React.CSSProperties = {
	fontFamily: "var(--font-mono)",
	fontSize: 11,
	letterSpacing: "0.16em",
	textTransform: "uppercase",
	background: "transparent",
	border: "1px solid rgba(255,255,255,0.2)",
	color: "rgba(255,255,255,0.7)",
	padding: "8px 14px",
	borderRadius: 4,
	cursor: "pointer",
};

const inputStyle: React.CSSProperties = {
	width: "100%",
	fontFamily: "var(--font-mono)",
	fontSize: 12,
	background: "rgba(0,0,0,0.4)",
	border: "1px solid rgba(255,255,255,0.1)",
	borderRadius: 4,
	color: "#f0f0f0",
	padding: "8px 10px",
	marginTop: 4,
};

const labelStyle: React.CSSProperties = {
	fontFamily: "var(--font-mono)",
	fontSize: 10,
	letterSpacing: "0.16em",
	textTransform: "uppercase",
	color: "rgba(255,255,255,0.5)",
};

const helpText: React.CSSProperties = {
	fontSize: 12,
	color: "rgba(255,255,255,0.6)",
	margin: "0 0 12px 0",
	lineHeight: 1.5,
};
