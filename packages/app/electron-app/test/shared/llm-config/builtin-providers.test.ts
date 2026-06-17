import { describe, expect, it } from "vitest";
import {
	BUILT_IN_PROVIDER_DEFAULT_API,
	BUILT_IN_PROVIDER_DISPLAY_NAMES,
	getProviderDisplayName,
} from "../../../src/shared/llm-config/builtin-providers";

describe("BUILT_IN_PROVIDER_DISPLAY_NAMES", () => {
	it("contains 33 known providers", () => {
		expect(Object.keys(BUILT_IN_PROVIDER_DISPLAY_NAMES).length).toBe(33);
	});

	it("maps known providers to friendly display names", () => {
		expect(getProviderDisplayName("anthropic")).toBe("Anthropic");
		expect(getProviderDisplayName("amazon-bedrock")).toBe("Amazon Bedrock");
		expect(getProviderDisplayName("google")).toBe("Google Gemini");
		expect(getProviderDisplayName("minimax")).toBe("MiniMax");
	});

	it("returns the provider id itself for unknown providers", () => {
		expect(getProviderDisplayName("my-custom-provider")).toBe("my-custom-provider");
	});
});

describe("BUILT_IN_PROVIDER_DEFAULT_API", () => {
	it("anthropic defaults to anthropic-messages", () => {
		expect(BUILT_IN_PROVIDER_DEFAULT_API.anthropic).toBe("anthropic-messages");
	});

	it("openai / openrouter / together default to openai-completions", () => {
		expect(BUILT_IN_PROVIDER_DEFAULT_API.openai).toBe("openai-completions");
		expect(BUILT_IN_PROVIDER_DEFAULT_API.openrouter).toBe("openai-completions");
		expect(BUILT_IN_PROVIDER_DEFAULT_API.together).toBe("openai-completions");
	});
});
