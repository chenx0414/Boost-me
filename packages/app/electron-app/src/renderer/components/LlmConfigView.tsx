/**
 * LlmConfigView — main view for the "设置 → 模型" tab (req-9).
 *
 * Renders the currently active provider / model, a card per provider
 * with a row per model (ping / activate / delete buttons), and an
 * "+ 新建 provider" affordance that opens `LlmConfigProviderForm`.
 *
 * The OAuth hint (terminal `pi /login`) is shown when the active model
 * has no credential — that means the user must complete a subscription
 * login flow that Boost-me does not host in-app.
 *
 * State machine mirrors `UserSoulView`: a single `snapshot` source of
 * truth, refreshed on mount and after every mutating action.
 */

import { useCallback, useEffect, useMemo, useState, type JSX } from "react";
import { AlertCircle, Plus, RefreshCw, Trash2, Zap } from "lucide-react";
import type {
	LlmConfigSnapshot,
	PiModel,
	PiStatus,
	PingResultPayload,
} from "../../shared/api";
import { getProviderDisplayName } from "../../shared/llm-config/builtin-providers";
import { LlmConfigProviderForm } from "./LlmConfigProviderForm";

export interface LlmConfigViewProps {
	status: PiStatus | null;
}

interface ProviderGroup {
	name: string;
	models: PiModel[];
}

const PING_KEY_SEP = "|||";

const pingKey = (m: PiModel): string => `${m.provider}${PING_KEY_SEP}${m.id}`;

export function LlmConfigView({ status }: LlmConfigViewProps): JSX.Element {
	const [snapshot, setSnapshot] = useState<LlmConfigSnapshot | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [pingResults, setPingResults] = useState<Record<string, PingResultPayload>>({});
	const [formOpen, setFormOpen] = useState(false);

	const load = useCallback(async () => {
		setLoading(true);
		const result = await window.api.llmConfig.list();
		if (result.ok) {
			setSnapshot(result.data);
			setError(null);
		} else {
			setError(result.error);
		}
		setLoading(false);
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	const providers = useMemo<ProviderGroup[]>(() => {
		if (!snapshot) return [];
		const map = new Map<string, PiModel[]>();
		for (const m of snapshot.models) {
			const arr = map.get(m.provider) ?? [];
			arr.push(m);
			map.set(m.provider, arr);
		}
		return Array.from(map.entries())
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([name, models]) => ({ name, models }));
	}, [snapshot]);

	const activeModel = useMemo<PiModel | null>(() => {
		if (!snapshot) return null;
		return (
			snapshot.models.find(
				(m) => m.provider === snapshot.activeProvider && m.id === snapshot.activeModelId,
			) ?? null
		);
	}, [snapshot]);

	const handlePing = useCallback(
		async (model: PiModel) => {
			const key = pingKey(model);
			setPingResults((prev) => ({ ...prev, [key]: { ok: true, latencyMs: 0 } }));
			// Real auth wiring is a Phase 5+ follow-up: pass "<redacted>"
			// when status says we have a credential, otherwise omit so
			// the service short-circuits to kind:'missing_auth'. The
			// probe will likely fail at the service layer until real
			// keys are plumbed through.
			const apiKey = status?.hasCredential ? "<from-status>" : undefined;
			// Prefer the model-specific baseUrl resolved from models.json
			// (set by LlmConfigService.list); fall back to known hardcoded
			// hosts for the small set of built-in providers we ship with.
			// Custom providers always carry their own baseUrl, so this
			// fallback only fires for built-in entries without an override.
			const baseUrl =
				model.baseUrl ??
				(model.api === "anthropic-messages"
					? "https://api.anthropic.com"
					: `https://${model.provider}.example.com/v1`);
			const result = await window.api.llmConfig.ping({
				provider: model.provider,
				api: model.api,
				baseUrl,
				modelId: model.id,
				apiKey,
			});
			if (result.ok) {
				setPingResults((prev) => ({ ...prev, [key]: result.data }));
			} else {
				setPingResults((prev) => ({
					...prev,
					[key]: { ok: false, kind: "network", message: result.error, latencyMs: 0 },
				}));
			}
		},
		[status],
	);

	const handleActivate = useCallback(
		async (model: PiModel) => {
			const result = await window.api.llmConfig.activateModel(model.provider, model.id);
			if (result.ok) {
				await load();
			} else {
				setError(result.error);
			}
		},
		[load],
	);

	const handleDelete = useCallback(async (name: string) => {
		if (!window.confirm(`确认删除 provider「${name}」？`)) return;
		const result = await window.api.llmConfig.deleteProvider(name);
		if (result.ok) {
			setSnapshot(result.data);
		} else {
			setError(result.error);
		}
	}, []);

	return (
		<section className="llm-config-view" data-testid="llm-config-view">
			<div className="llm-config-eyebrow">03 — 模型 · LLM 配置与切换</div>

			<div className="llm-config-header">
				<h3>当前激活</h3>
				{activeModel ? (
					<div className="llm-config-active-card" data-testid="llm-config-active-model">
						<span className="llm-config-active-provider">{getProviderDisplayName(activeModel.provider)}</span>
						<span className="llm-config-active-sep">/</span>
						<span className="llm-config-active-id">{activeModel.id}</span>
						<span className="llm-config-active-thinking">
							思考强度 {status?.thinkingLevel ?? "默认"}
						</span>
					</div>
				) : (
					<p>（未选择）</p>
				)}
				{activeModel && !activeModel.hasCredential ? (
					<div className="llm-config-oauth-hint" data-testid="llm-config-oauth-hint">
						此 provider 走 OAuth 订阅。在终端运行 <code>pi /login</code> 完成授权。
					</div>
				) : null}
			</div>

			{error ? (
				<div className="llm-config-error-pill" data-testid="llm-config-error" role="alert">
					<AlertCircle size={14} aria-hidden="true" /> {error}
				</div>
			) : null}

			{loading && !snapshot ? <p>加载中…</p> : null}

			{snapshot ? (
				<>
					<div className="llm-config-provider-list" data-testid="llm-config-provider-list">
						{providers.map(({ name, models }) => {
							const firstModel = models[0];
							const isCustom = firstModel?.isCustom ?? false;
							return (
								<div
									className="llm-config-provider-card"
									data-testid={`llm-config-provider-${name}`}
									key={name}
								>
									<div className="llm-config-provider-head">
										<h4>{getProviderDisplayName(name)}</h4>
										<span className="llm-config-provider-count">
											{models.length} 个模型
										</span>
										{isCustom ? (
											<span className="llm-config-badge custom">自定义</span>
										) : null}
										<button
											type="button"
											className="llm-config-icon-button"
											data-testid={`llm-config-delete-${name}`}
											onClick={() => void handleDelete(name)}
											title="删除"
											aria-label={`删除 provider ${name}`}
										>
											<Trash2 size={14} aria-hidden="true" />
										</button>
									</div>
									<ul className="llm-config-model-list">
										{models.map((m) => {
											const isActive =
												m.provider === snapshot.activeProvider &&
												m.id === snapshot.activeModelId;
											const key = pingKey(m);
											const ping = pingResults[key];
											return (
												<li
													className={
														isActive
															? "llm-config-model-row active"
															: "llm-config-model-row"
													}
													data-testid={`llm-config-model-${m.id}`}
													key={`${m.provider}-${m.id}`}
												>
													<span className="llm-config-model-id">{m.id}</span>
													<span className="llm-config-model-meta">
														{m.contextWindow.toLocaleString()} ctx
													</span>
													{isActive ? (
														<span className="llm-config-badge active">激活</span>
													) : null}
													<button
														type="button"
														className="llm-config-icon-button"
														data-testid={`llm-config-ping-${m.provider}-${m.id}`}
														onClick={() => void handlePing(m)}
														title="Ping"
														aria-label={`Ping ${m.provider}/${m.id}`}
													>
														<Zap size={14} aria-hidden="true" /> Ping
													</button>
													{!isActive ? (
														<button
															type="button"
															className="llm-config-icon-button primary"
															data-testid={`llm-config-activate-${m.provider}-${m.id}`}
															onClick={() => void handleActivate(m)}
															title="激活"
															aria-label={`激活 ${m.provider}/${m.id}`}
														>
															<RefreshCw size={14} aria-hidden="true" /> 激活
														</button>
													) : null}
													{ping ? (
														<span
															className={
																ping.ok
																	? "llm-config-ping-result ok"
																	: "llm-config-ping-result err"
															}
															data-testid="llm-config-ping-result"
														>
															{ping.ok
																? `通 (${ping.latencyMs}ms)`
																: `失败: ${ping.kind} ${ping.message}`}
														</span>
													) : null}
												</li>
											);
										})}
									</ul>
								</div>
							);
						})}
					</div>

					<button
						type="button"
						className="llm-config-add-button"
						data-testid="llm-config-add-provider"
						onClick={() => setFormOpen(true)}
					>
						<Plus size={14} aria-hidden="true" /> 新建 provider
					</button>
				</>
			) : null}

			{formOpen ? (
				<LlmConfigProviderForm
					onClose={() => setFormOpen(false)}
					onSaved={(next) => {
						setFormOpen(false);
						setSnapshot(next);
					}}
				/>
			) : null}
		</section>
	);
}