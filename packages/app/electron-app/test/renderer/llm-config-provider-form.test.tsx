// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LlmConfigProviderForm } from "../../src/renderer/components/LlmConfigProviderForm";
import { mutateWindowApi } from "./fake-api";
import type { LlmConfigSnapshot, ProviderUpsertInput } from "../../src/shared/api";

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
			list: vi.fn(),
			ping: vi.fn(),
			upsertProvider: vi.fn(async () => ({ ok: true, data: EMPTY_SNAPSHOT })),
			deleteProvider: vi.fn(),
			activateModel: vi.fn(),
		},
	});
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("LlmConfigProviderForm", () => {
	it("renders the form with 名称 / API key / baseUrl / api / modelid fields", () => {
		render(<LlmConfigProviderForm onClose={() => undefined} onSaved={() => undefined} />);
		expect(screen.getByTestId("llm-config-form-name")).toBeInTheDocument();
		expect(screen.getByTestId("llm-config-form-apikey")).toBeInTheDocument();
		expect(screen.getByTestId("llm-config-form-baseurl")).toBeInTheDocument();
		expect(screen.getByTestId("llm-config-form-api")).toBeInTheDocument();
		expect(screen.getByTestId("llm-config-form-modelid")).toBeInTheDocument();
	});

	it("blocks submit when 名称 is empty", () => {
		const upsert = vi.fn();
		mutateWindowApi({
			llmConfig: {
				list: vi.fn(),
				ping: vi.fn(),
				upsertProvider: upsert,
				deleteProvider: vi.fn(),
				activateModel: vi.fn(),
			},
		});
		render(<LlmConfigProviderForm onClose={() => undefined} onSaved={() => undefined} />);
		fireEvent.click(screen.getByTestId("llm-config-form-submit"));
		expect(upsert).not.toHaveBeenCalled();
		expect(screen.getByTestId("llm-config-form-error")).toBeInTheDocument();
	});

	it("submits the form on valid input and calls onSaved", async () => {
		const onSaved = vi.fn();
		const upsert = vi.fn(async (_input: ProviderUpsertInput) => ({ ok: true, data: EMPTY_SNAPSHOT }));
		mutateWindowApi({
			llmConfig: {
				list: vi.fn(),
				ping: vi.fn(),
				upsertProvider: upsert,
				deleteProvider: vi.fn(),
				activateModel: vi.fn(),
			},
		});
		render(<LlmConfigProviderForm onClose={() => undefined} onSaved={onSaved} />);
		fireEvent.change(screen.getByTestId("llm-config-form-name"), { target: { value: "ollama" } });
		fireEvent.change(screen.getByTestId("llm-config-form-apikey"), { target: { value: "ollama" } });
		fireEvent.change(screen.getByTestId("llm-config-form-baseurl"), { target: { value: "http://localhost:11434/v1" } });
		fireEvent.change(screen.getByTestId("llm-config-form-modelid"), { target: { value: "llama3.1:8b" } });
		fireEvent.click(screen.getByTestId("llm-config-form-submit"));
		await waitFor(() => expect(onSaved).toHaveBeenCalled());
		expect(upsert).toHaveBeenCalledWith(
			expect.objectContaining({ name: "ollama", apiKey: "ollama" }),
		);
	});

	it("switches the 名称 field to a <select> of built-in providers when kind=builtin", async () => {
		render(<LlmConfigProviderForm onClose={() => undefined} onSaved={() => undefined} />);
		fireEvent.change(screen.getByTestId("llm-config-form-kind"), { target: { value: "builtin" } });
		// The 名称 control is now a select; it offers at least one built-in option
		// (anthropic) and auto-fills the api dropdown on selection.
		const nameSelect = screen.getByTestId("llm-config-form-name") as unknown as { tagName: string };
		expect(nameSelect.tagName).toBe("SELECT");
		fireEvent.change(screen.getByTestId("llm-config-form-name"), { target: { value: "anthropic" } });
		expect((screen.getByTestId("llm-config-form-api") as unknown as { value: string }).value).toBe("anthropic-messages");
	});
});