/**
 * Hand-rolled mirror of vendored Pi's provider display-name map (see
 * `packages/coding-agent/src/core/provider-display-names.ts`). Kept
 * locally because the app-shell cannot import the ESM-only vendored
 * package from a CJS Electron main process (CLAUDE.md § Critical Rules).
 *
 * Sync strategy: a P2 backlog item is to add a CI check that verifies
 * the key count matches vendored; for now the list is reviewed by hand
 * when bumping the vendored Pi commit.
 */

export const BUILT_IN_PROVIDER_DISPLAY_NAMES: Record<string, string> = {
	"anthropic": "Anthropic",
	"amazon-bedrock": "Amazon Bedrock",
	"ant-ling": "Ant Ling",
	"azure-openai-responses": "Azure OpenAI Responses",
	"cerebras": "Cerebras",
	"cloudflare-ai-gateway": "Cloudflare AI Gateway",
	"cloudflare-workers-ai": "Cloudflare Workers AI",
	"deepseek": "DeepSeek",
	"fireworks": "Fireworks",
	"google": "Google Gemini",
	"google-vertex": "Google Vertex AI",
	"groq": "Groq",
	"huggingface": "Hugging Face",
	"kimi-coding": "Kimi For Coding",
	"mistral": "Mistral",
	"minimax": "MiniMax",
	"minimax-cn": "MiniMax (China)",
	"moonshotai": "Moonshot AI",
	"moonshotai-cn": "Moonshot AI (China)",
	"nvidia": "NVIDIA NIM",
	"opencode": "OpenCode Zen",
	"opencode-go": "OpenCode Go",
	"openai": "OpenAI",
	"openrouter": "OpenRouter",
	"together": "Together AI",
	"vercel-ai-gateway": "Vercel AI Gateway",
	"xai": "xAI",
	"zai": "ZAI",
	"zai-coding-cn": "ZAI Coding Plan (China)",
	"xiaomi": "Xiaomi MiMo",
	"xiaomi-token-plan-cn": "Xiaomi MiMo Token Plan (China)",
	"xiaomi-token-plan-ams": "Xiaomi MiMo Token Plan (Amsterdam)",
	"xiaomi-token-plan-sgp": "Xiaomi MiMo Token Plan (Singapore)",
};

/** Best-guess default `api` field for each built-in provider. Used by the
 *  renderer to pre-select an api type in the "add custom provider" form. */
export const BUILT_IN_PROVIDER_DEFAULT_API: Record<string, string> = {
	"anthropic": "anthropic-messages",
	"amazon-bedrock": "bedrock-converse-stream",
	"azure-openai-responses": "azure-openai-responses",
	"google": "google-generative-ai",
	"google-vertex": "google-vertex",
	"openai": "openai-completions",
	"openai-codex": "openai-codex-responses",
	"openrouter": "openai-completions",
	"together": "openai-completions",
	"mistral": "mistral-conversations",
};

/** Returns the friendly display name, or the provider id itself if unknown. */
export function getProviderDisplayName(provider: string): string {
	return BUILT_IN_PROVIDER_DISPLAY_NAMES[provider] ?? provider;
}
