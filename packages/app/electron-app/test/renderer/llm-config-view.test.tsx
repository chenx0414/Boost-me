// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { LlmConfigView } from "../../src/renderer/components/LlmConfigView";
import { mutateWindowApi } from "./fake-api";
import type { LlmConfigSnapshot, PiStatus, PingResultPayload } from "../src/shared/api";

const SAMPLE_SNAPSHOT: LlmConfigSnapshot = {
	models: [
		{
			provider: "anthropic",
			id: "claude-sonnet-4-20250514",
			name: "Claude Sonnet 4",
			reasoning: true,
			input: ["text"],
			contextWindow: 200000,
			maxTokens: 8192,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			api: "anthropic-messages",
			hasCredential: true,
			isUsingOAuth: false,
			isCustom: false,
			isHidden: false,
		},
		{
			provider: "ollama",
			id: "llama3.1:8b",
			name: "Llama 3.1 8B",
			reasoning: false,
			input: ["text"],
			contextWindow: 128000,
			maxTokens: 32000,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			api: "openai-completions",
			hasCredential: true,
			isUsingOAuth: false,
			isCustom: true,
			isHidden: false,
			baseUrl: "http://localhost:11434/v1",
		},
	],
	activeProvider: "anthropic",
	activeModelId: "claude-sonnet-4-20250514",
	modelsJsonPath: "/tmp/.pi/agent/models.json",
	authJsonPath: "/tmp/.pi/agent/auth.json",
};

const SAMPLE_STATUS: PiStatus = {
	provider: "anthropic",
	modelId: "claude-sonnet-4-20250514",
	thinkingLevel: "medium",
	sessionId: null,
	sessionFile: null,
	hasCredential: true,
};

beforeEach(() => {
	mutateWindowApi({
		llmConfig: {
			list: vi.fn(async () => ({ ok: true, data: SAMPLE_SNAPSHOT })),
			ping: vi.fn(async () => ({ ok: true, data: { ok: true, latencyMs: 123 } satisfies PingResultPayload })),
			upsertProvider: vi.fn(async () => ({ ok: true, data: SAMPLE_SNAPSHOT })),
			deleteProvider: vi.fn(async () => ({ ok: true, data: SAMPLE_SNAPSHOT })),
			activateModel: vi.fn(async () => ({ ok: true, data: { activeProvider: "anthropic", activeModelId: "claude-sonnet-4-20250514" } })),
		},
	});
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("LlmConfigView", () => {
	it("renders the active model card and provider list on mount", async () => {
		render(<LlmConfigView status={SAMPLE_STATUS} />);
		await waitFor(() => {
			expect(screen.getByTestId("llm-config-view")).toBeInTheDocument();
		});
		expect(screen.getByTestId("llm-config-active-model")).toHaveTextContent("claude-sonnet-4-20250514");
		const list = screen.getByTestId("llm-config-provider-list");
		expect(within(list).getAllByTestId(/^llm-config-provider-/)).toHaveLength(2);
	});

	it("shows the OAuth hint when the active provider has no credential", async () => {
		mutateWindowApi({
			llmConfig: {
				list: vi.fn(async () => ({
					ok: true,
					data: { ...SAMPLE_SNAPSHOT, models: [{ ...SAMPLE_SNAPSHOT.models[0]!, hasCredential: false }] },
				})),
				ping: vi.fn(),
				upsertProvider: vi.fn(),
				deleteProvider: vi.fn(),
				activateModel: vi.fn(),
			},
		});
		render(<LlmConfigView status={SAMPLE_STATUS} />);
		await waitFor(() => {
			expect(screen.getByTestId("llm-config-oauth-hint")).toBeInTheDocument();
		});
	});

	it("pings a provider/model when the ping button is clicked", async () => {
		const pingFn = vi.fn(async () => ({ ok: true, data: { ok: true, latencyMs: 80 } satisfies PingResultPayload }));
		mutateWindowApi({
			llmConfig: {
				list: vi.fn(async () => ({ ok: true, data: SAMPLE_SNAPSHOT })),
				ping: pingFn,
				upsertProvider: vi.fn(),
				deleteProvider: vi.fn(),
				activateModel: vi.fn(),
			},
		});
		render(<LlmConfigView status={SAMPLE_STATUS} />);
		await waitFor(() => screen.getByTestId("llm-config-view"));
		const pingBtn = screen.getByTestId("llm-config-ping-anthropic-claude-sonnet-4-20250514");
		fireEvent.click(pingBtn);
		await waitFor(() => {
			expect(screen.getByTestId("llm-config-ping-result")).toHaveTextContent("通");
		});
		expect(pingFn).toHaveBeenCalled();
		// The renderer must NOT send the apiKey — key resolution lives
		// on the main side (LlmConfigService reads auth.json / models.json).
		// A stray `apiKey` in the payload would be a security smell
		// (renderer never had one to send) and would re-introduce the
		// P1 backlog #1 "<from-status>" bug.
		expect(pingFn).toHaveBeenCalledWith(
			expect.not.objectContaining({ apiKey: expect.anything() }),
		);
	});

	it("uses model.baseUrl from the snapshot when pinging a custom provider", async () => {
		const pingFn = vi.fn(async () => ({ ok: true, data: { ok: true, latencyMs: 80 } satisfies PingResultPayload }));
		mutateWindowApi({
			llmConfig: {
				list: vi.fn(async () => ({ ok: true, data: SAMPLE_SNAPSHOT })),
				ping: pingFn,
				upsertProvider: vi.fn(),
				deleteProvider: vi.fn(),
				activateModel: vi.fn(),
			},
		});
		render(<LlmConfigView status={SAMPLE_STATUS} />);
		await waitFor(() => screen.getByTestId("llm-config-view"));
		const pingBtn = screen.getByTestId("llm-config-ping-ollama-llama3.1:8b");
		fireEvent.click(pingBtn);
		await waitFor(() => {
			expect(pingFn).toHaveBeenCalledWith(
				expect.objectContaining({ provider: "ollama", baseUrl: "http://localhost:11434/v1" }),
			);
		});
	});

	it("activates a model when the activate button is clicked", async () => {
		const activateFn = vi.fn(async () => ({ ok: true, data: { activeProvider: "ollama", activeModelId: "llama3.1:8b" } }));
		mutateWindowApi({
			llmConfig: {
				list: vi.fn(async () => ({ ok: true, data: SAMPLE_SNAPSHOT })),
				ping: vi.fn(),
				upsertProvider: vi.fn(),
				deleteProvider: vi.fn(),
				activateModel: activateFn,
			},
		});
		render(<LlmConfigView status={SAMPLE_STATUS} />);
		await waitFor(() => screen.getByTestId("llm-config-view"));
		const btn = screen.getByTestId("llm-config-activate-ollama-llama3.1:8b");
		fireEvent.click(btn);
		expect(activateFn).toHaveBeenCalledWith("ollama", "llama3.1:8b");
	});

	it("shows an error pill when the snapshot fails to load", async () => {
		mutateWindowApi({
			llmConfig: {
				list: vi.fn(async () => ({ ok: false, error: "boom" })),
				ping: vi.fn(),
				upsertProvider: vi.fn(),
				deleteProvider: vi.fn(),
				activateModel: vi.fn(),
			},
		});
		render(<LlmConfigView status={SAMPLE_STATUS} />);
		await waitFor(() => {
			expect(screen.getByTestId("llm-config-error")).toHaveTextContent("boom");
		});
	});

	it("renders the + 添加 provider button", async () => {
		render(<LlmConfigView status={SAMPLE_STATUS} />);
		await waitFor(() => screen.getByTestId("llm-config-view"));
		expect(screen.getByTestId("llm-config-add-provider")).toBeInTheDocument();
	});
});