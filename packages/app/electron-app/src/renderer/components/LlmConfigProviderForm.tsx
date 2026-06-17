/**
 * LlmConfigProviderForm — modal form for adding a new LLM provider
 * (req-9, "设置 → 模型 → + 新建 provider").
 *
 * Submits via `IPC.LlmConfigUpsertProvider`; on success the parent
 * `LlmConfigView` reloads its snapshot. Validation is client-side only
 * (non-empty name + model id); the main-process service does schema
 * validation before writing models.json / auth.json.
 */

import { useState, type JSX } from "react";
import { X } from "lucide-react";
import type { LlmConfigSnapshot, ProviderUpsertInput } from "../../shared/api";
import { BUILT_IN_PROVIDER_DEFAULT_API, BUILT_IN_PROVIDER_DISPLAY_NAMES } from "../../shared/llm-config/builtin-providers";

export interface LlmConfigProviderFormProps {
	onClose: () => void;
	onSaved: (snapshot: LlmConfigSnapshot) => void;
}

type Kind = "builtin" | "custom";
type ApiKind = "openai-completions" | "openai-responses" | "anthropic-messages" | "google-generative-ai";

export function LlmConfigProviderForm({ onClose, onSaved }: LlmConfigProviderFormProps): JSX.Element {
	const [name, setName] = useState("");
	const [kind, setKind] = useState<Kind>("custom");
	const [apiKey, setApiKey] = useState("");
	const [baseUrl, setBaseUrl] = useState("");
	const [api, setApi] = useState<ApiKind>("openai-completions");
	const [modelId, setModelId] = useState("");
	const [reasoning, setReasoning] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const submit = async (): Promise<void> => {
		if (name.trim().length === 0) {
			setError("名称不能为空");
			return;
		}
		if (modelId.trim().length === 0) {
			setError("至少需要一个模型 id");
			return;
		}
		setBusy(true);
		setError(null);
		const input: ProviderUpsertInput = {
			name: name.trim(),
			kind,
			apiKey: apiKey.length > 0 ? apiKey : undefined,
			baseUrl: baseUrl.length > 0 ? baseUrl : undefined,
			api,
			models: [{ id: modelId.trim(), reasoning }],
		};
		const result = await window.api.llmConfig.upsertProvider(input);
		setBusy(false);
		if (!result.ok) {
			setError(result.error);
			return;
		}
		onSaved(result.data);
	};

	return (
		<div className="llm-config-modal-backdrop" data-testid="llm-config-form">
			<div className="llm-config-modal" role="dialog" aria-label="新建 provider">
				<div className="llm-config-modal-head">
					<h3>新建 provider</h3>
					<button
						type="button"
						className="llm-config-icon-button"
						onClick={onClose}
						data-testid="llm-config-form-close"
						aria-label="关闭"
					>
						<X size={14} aria-hidden="true" />
					</button>
				</div>
				<label>
					类型
					<select
						data-testid="llm-config-form-kind"
						value={kind}
						onChange={(e) => setKind(e.target.value as Kind)}
					>
						<option value="custom">自定义</option>
						<option value="builtin">内置</option>
					</select>
				</label>
				<label>
					名称
					{kind === "builtin" ? (
						<select
							data-testid="llm-config-form-name"
							value={name}
							onChange={(e) => {
								setName(e.target.value);
								// Auto-fill `api` from the built-in default
								// when the user picks a known provider; saves
								// the user from hunting the dropdown.
								const next = BUILT_IN_PROVIDER_DEFAULT_API[e.target.value];
								if (next) setApi(next as ApiKind);
							}}
						>
							<option value="">请选择…</option>
							{Object.keys(BUILT_IN_PROVIDER_DISPLAY_NAMES).map((id) => (
								<option key={id} value={id}>
									{BUILT_IN_PROVIDER_DISPLAY_NAMES[id]}
								</option>
							))}
						</select>
					) : (
						<input
							data-testid="llm-config-form-name"
							value={name}
							onChange={(e) => setName(e.target.value)}
						/>
					)}
				</label>
				<label>
					API key
					<input
						data-testid="llm-config-form-apikey"
						type="password"
						value={apiKey}
						onChange={(e) => setApiKey(e.target.value)}
					/>
				</label>
				<label>
					baseUrl
					<input
						data-testid="llm-config-form-baseurl"
						value={baseUrl}
						onChange={(e) => setBaseUrl(e.target.value)}
					/>
				</label>
				<label>
					api
					<select
						data-testid="llm-config-form-api"
						value={api}
						onChange={(e) => setApi(e.target.value as ApiKind)}
					>
						<option value="openai-completions">openai-completions</option>
						<option value="openai-responses">openai-responses</option>
						<option value="anthropic-messages">anthropic-messages</option>
						<option value="google-generative-ai">google-generative-ai</option>
					</select>
				</label>
				<label>
					模型 id（至少 1 个）
					<input
						data-testid="llm-config-form-modelid"
						value={modelId}
						onChange={(e) => setModelId(e.target.value)}
					/>
				</label>
				<label>
					<input
						type="checkbox"
						data-testid="llm-config-form-reasoning"
						checked={reasoning}
						onChange={(e) => setReasoning(e.target.checked)}
					/>
					支持思考 (reasoning)
				</label>
				{error ? (
					<div
						className="llm-config-error-pill"
						role="alert"
						data-testid="llm-config-form-error"
					>
						{error}
					</div>
				) : null}
				<div className="llm-config-modal-actions">
					<button
						type="button"
						onClick={onClose}
						data-testid="llm-config-form-cancel"
					>
						取消
					</button>
					<button
						type="button"
						className="llm-config-icon-button primary"
						onClick={() => void submit()}
						disabled={busy}
						data-testid="llm-config-form-submit"
					>
						{busy ? "保存中…" : "保存"}
					</button>
				</div>
			</div>
		</div>
	);
}