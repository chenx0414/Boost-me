// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SettingsView } from "../../src/renderer/components/SettingsView";
import { mutateWindowApi } from "./fake-api";
import type { LlmConfigSnapshot, PiStatus, SessionInfo } from "../../src/shared/api";

const SAMPLE_STATUS: PiStatus = {
	provider: "anthropic",
	modelId: "claude-sonnet-4-20250514",
	thinkingLevel: "medium",
	sessionId: "s1",
	sessionFile: "/tmp/s1.jsonl",
	hasCredential: true,
};

const SAMPLE_SESSIONS: SessionInfo[] = [];

const EMPTY_SNAPSHOT: LlmConfigSnapshot = {
	models: [],
	activeProvider: null,
	activeModelId: null,
	modelsJsonPath: "",
	authJsonPath: "",
};

beforeEach(() => {
	mutateWindowApi({
		llmConfig: {
			list: vi.fn(async () => ({ ok: true, data: EMPTY_SNAPSHOT })),
			ping: vi.fn(),
			upsertProvider: vi.fn(),
			deleteProvider: vi.fn(),
			activateModel: vi.fn(),
		},
	});
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("SettingsView tabs (req-9)", () => {
	it("renders the 状态 / 模型 / 关于 tabs", () => {
		render(<SettingsView status={SAMPLE_STATUS} sessions={SAMPLE_SESSIONS} />);
		expect(screen.getByTestId("settings-view")).toBeInTheDocument();
		expect(screen.getByTestId("settings-tab-status")).toBeInTheDocument();
		expect(screen.getByTestId("settings-tab-llm")).toBeInTheDocument();
		expect(screen.getByTestId("settings-tab-about")).toBeInTheDocument();
	});

	it("preserves data-testid='settings-view'", () => {
		render(<SettingsView status={SAMPLE_STATUS} sessions={SAMPLE_SESSIONS} />);
		expect(screen.getByTestId("settings-view")).toBeInTheDocument();
	});

	it("switches to the 模型 tab on click and shows LlmConfigView", () => {
		render(<SettingsView status={SAMPLE_STATUS} sessions={SAMPLE_SESSIONS} />);
		fireEvent.click(screen.getByTestId("settings-tab-llm"));
		expect(screen.getByTestId("llm-config-view")).toBeInTheDocument();
	});
});