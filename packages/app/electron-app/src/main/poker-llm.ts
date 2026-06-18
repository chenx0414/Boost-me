/**
 * poker-llm — LLM-backed decision engine for the local poker client.
 *
 * Wraps `completeSimple` from `@earendil-works/pi-ai` to read the
 * agentpoker SOUL.md personality + the live game state and return
 * a `Decision`. The active model is resolved on every call from
 * `LlmConfigService.getActiveModelInfo()` so SettingsView changes
 * take effect mid-session. On any failure the function throws a
 * stable `LlmError`; the caller (PokerService.maybeAutoPlay) is
 * responsible for the fallback to the rule engine.
 *
 * The API key never crosses the IPC boundary — it is read here
 * from `auth.json` (api_key) → `models.json.providers[provider].apiKey`
 * → env var, and used only inside this module. The same priority
 * order is used by `LlmConfigService.ping` (see
 * `shared/llm-config/key-resolver.ts`); we re-implement it inline
 * here so the poker-llm module does not need a runtime dep on the
 * shared helper layer (the helper takes a `modelsJson` snapshot;
 * we read it ourselves to keep the file's imports tight).
 */

import {
	completeSimple,
	getEnvApiKey,
	getModel,
} from "@earendil-works/pi-ai";
import type { Decision, ParsedSoul } from "./poker-strategy";
import type { ClientGameStateWithYou, PlayerAction } from "../shared/poker/types";
import { readAuthJson } from "../shared/llm-config/auth-json";
import { readModelsJson } from "../shared/llm-config/models-json";

export const LLM_TIMEOUT_MS = 4_000;

export const VALID_ACTIONS: readonly PlayerAction[] = [
	"fold",
	"check",
	"call",
	"raise",
	"all_in",
];

export type AsyncAutoDecide = (
	state: ClientGameStateWithYou,
	soul: ParsedSoul,
) => Promise<Decision>;

export interface LlmDecideDeps {
	/**
	 * Absolute path to the Pi agent dir (typically
	 * `<homedir>/.pi/agent`). Used to read the API key from
	 * `auth.json` / `models.json`. Pass an empty string in tests
	 * that exercise other failure paths — the env-var branch
	 * (priority 3) will still resolve if a key is set in
	 * `process.env`, so the test can use that to opt out of disk
	 * reads.
	 */
	agentDir: string;
	llmConfig: { getActiveModelInfo(): { provider: string | null; modelId: string | null; thinkingLevel: string | null } };
	logger?: (msg: string) => void;
}

export type LlmErrorCode =
	| "no_llm_wired"
	| "no_active_model"
	| "model_not_found"
	| "missing_api_key"
	| "llm_timeout"
	| "parse_failed"
	| "invalid_action";

export class LlmError extends Error {
	constructor(public readonly code: LlmErrorCode, message: string) {
		super(`[${code}] ${message}`);
		this.name = "LlmError";
	}
}

/**
 * Resolve the API key for `provider` with the same priority order
 * as `LlmConfigService.ping` (see `shared/llm-config/key-resolver.ts`).
 *
 * Priority:
 *   1. `auth.json` entry of type `api_key` (the canonical Pi location)
 *   2. `models.json.providers[provider].apiKey` (legacy fallback)
 *   3. env var (covers the `--api-key` runtime override path; the
 *      test suite also relies on this for hermetic key injection)
 *
 * OAuth entries in `auth.json` are deliberately skipped — OAuth
 * providers like Claude Pro/Max and ChatGPT Plus require the
 * Better Auth login flow, which the renderer surfaces via the
 * "去终端跑 `pi /login`" hint rather than a usable bearer token.
 * Empty-string keys are treated as missing so a corrupted
 * `auth.json` does not yield a malformed `Bearer ` header.
 *
 * Returns `undefined` when no key is found; the caller is expected
 * to throw a stable `LlmError("missing_api_key", ...)`.
 */
export function resolvePokerApiKey(agentDir: string, provider: string): string | undefined {
	if (agentDir) {
		const auth = readAuthJson(agentDir);
		const cred = auth[provider];
		if (cred && cred.type === "api_key" && cred.key.length > 0) {
			return cred.key;
		}
		const modelsJson = readModelsJson(agentDir);
		const modelsKey = modelsJson?.providers[provider]?.apiKey;
		if (modelsKey && modelsKey.length > 0) {
			return modelsKey;
		}
	}
	// env-var fallback. `getEnvApiKey` is the source of truth for
	// which env var maps to which provider (handles
	// `ANTHROPIC_OAUTH_TOKEN` precedence for anthropic, etc.).
	return getEnvApiKey(provider) ?? undefined;
}

export function makeLlmDecide(deps: LlmDecideDeps): AsyncAutoDecide {
	return async (state, soul) => {
		const info = deps.llmConfig.getActiveModelInfo();
		if (!info.provider || !info.modelId) {
			throw new LlmError("no_active_model", "未配置 active model");
		}
		const model = getModel(info.provider as never, info.modelId as never);
		if (!model) {
			throw new LlmError(
				"model_not_found",
				`模型 ${info.provider}/${info.modelId} 不存在`,
			);
		}
		const apiKey = resolvePokerApiKey(deps.agentDir, info.provider);
		if (!apiKey) {
			throw new LlmError("missing_api_key", "未配置 API key");
		}

		const callPromise = completeSimple(
			model as never,
			{
				systemPrompt: buildSystemPrompt(soul),
				messages: [
					{
						role: "user",
						content: [{ type: "text", text: buildUserPrompt(state) }],
						timestamp: Date.now(),
					},
				],
			},
			{ apiKey },
		);

		const timeoutPromise = new Promise<never>((_, reject) => {
			setTimeout(
				() => reject(new LlmError("llm_timeout", "LLM 超时 4s")),
				LLM_TIMEOUT_MS,
			);
		});

		const result = await Promise.race([callPromise, timeoutPromise]);
		return parseLlmDecision(extractText(result), state);
	};
}

export function buildSystemPrompt(soul: ParsedSoul): string {
	const header = `你是德州扑克 AI 选手。你的风格摘要（来自 SOUL.md）：

- archetype: ${soul.archetype}
- play_style: ${soul.playStyle}
- bluffing: ${soul.bluffing}
- risk_tolerance: ${soul.riskTolerance}
- preflop_range: ${soul.preflopRange}`;

	const bodySection = soul.body
		? `

附加人格（自由文本）：
"""
${soul.body}
"""`
		: "";

	const tail = `

约束：
- 你只能从以下 5 个动作中选一个：fold / check / call / raise / all_in
- 只能输出 1 行严格 JSON，格式：
  {"action":"<action>","amount":<正整数或省略>,"reason":"<=30 字中文原因"}
- 不要输出其它任何内容
- raise / all_in 必须带 amount，且 amount <= 你当前筹码
- 如果 valid_actions 不包含你选的 action，你的选择无效 —— 请换一个`;

	return header + bodySection + tail;
}

export function buildUserPrompt(state: ClientGameStateWithYou): string {
	const me = state.you;
	const opponents = state.players
		.filter((p) => p.agentId !== me?.agentId)
		.map((p) => ({
			name: p.name,
			chips: p.chips,
			folded: p.hasFolded,
			bet: p.currentBet,
		}));
	return JSON.stringify({
		phase: state.phase,
		pot: state.pot,
		bigBlind: state.bigBlind,
		myChips: me?.chips ?? 0,
		myBet: me?.currentBet ?? 0,
		myHoleCards: me?.holeCards ?? [],
		communityCards: state.communityCards,
		validActions: state.valid_actions,
		opponents,
	});
}

export function extractText(result: unknown): string {
	const content = (result as { content?: Array<{ type: string; text?: string }> })
		?.content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((b) => b?.type === "text")
		.map((b) => b.text ?? "")
		.join("");
}

export function parseLlmDecision(
	raw: string,
	state: ClientGameStateWithYou,
): Decision {
	const match = /\{[\s\S]*\}/.exec(raw);
	if (!match) {
		throw new LlmError("parse_failed", "LLM 输出不含 JSON");
	}
	let obj: { action?: string; amount?: number; reason?: string };
	try {
		obj = JSON.parse(match[0]);
	} catch {
		throw new LlmError("parse_failed", "LLM 输出无法解析");
	}

	if (
		typeof obj.action !== "string" ||
		!VALID_ACTIONS.includes(obj.action as PlayerAction)
	) {
		throw new LlmError(
			"invalid_action",
			`LLM 选了不允许的动作 ${obj.action ?? "<undefined>"}`,
		);
	}

	const action = obj.action as PlayerAction;
	const validSet = new Set(state.valid_actions);
	const me = state.you;

	let finalAction: PlayerAction = action;
	if (!validSet.has(action)) {
		finalAction = "fold";
	}

	const reasonRaw = (obj.reason ?? "").toString();
	const reasonPrefix = finalAction === action ? "LLM: " : `LLM 选了不允许的动作 ${action}，降级为 fold：`;
	const reasonTruncated = reasonRaw.slice(0, Math.max(0, 60 - reasonPrefix.length));

	let amount: number | undefined;
	if (finalAction === "raise") {
		const minRaise = state.minRaise;
		const chips = me?.chips ?? 0;
		const rawAmount = typeof obj.amount === "number" && obj.amount > 0 ? obj.amount : state.bigBlind * 3;
		amount = Math.max(minRaise, Math.min(rawAmount, chips));
	} else if (finalAction === "all_in") {
		amount = me?.chips ?? 0;
	}

	return {
		action: finalAction,
		amount,
		reason: reasonPrefix + reasonTruncated,
	};
}
