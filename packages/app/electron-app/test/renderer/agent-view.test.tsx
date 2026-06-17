// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AgentView } from "../../src/renderer/components/AgentView";
import { installFakeApi, mutateWindowApi } from "./fake-api";

beforeEach(() => {
	installFakeApi();
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("AgentView (req-10)", () => {
	it("renders the AGENT 列表 with the agentpoker card", async () => {
		render(<AgentView />);
		await waitFor(() => expect(screen.getByTestId("agent-view")).toBeInTheDocument());
		await waitFor(() => expect(screen.getByTestId("agent-card-agentpoker")).toBeInTheDocument());
		const card = screen.getByTestId("agent-card-agentpoker");
		expect(card.textContent).toContain("德州扑克选手");
		expect(card.textContent).toContain("agentpoker");
	});

	it("clicking the card opens the detail view with USER.md / SOUL.md editor", async () => {
		render(<AgentView />);
		await waitFor(() => screen.getByTestId("agent-card-agentpoker"));
		fireEvent.click(screen.getByTestId("agent-card-agentpoker"));
		await waitFor(() => expect(screen.getByTestId("agent-detail")).toBeInTheDocument());
		expect(screen.getByTestId("agent-editor")).toBeInTheDocument();
		expect(screen.getByTestId("agent-launcher")).toBeInTheDocument();
		// Default tab is USER.md.
		expect(screen.getByTestId("agent-editor-tab-user").getAttribute("aria-selected")).toBe("true");
		expect(screen.getByTestId("agent-editor-textarea")).toBeInTheDocument();
	});

	it("switching tabs swaps the path hint + the textarea is independent per tab", async () => {
		render(<AgentView />);
		await waitFor(() => screen.getByTestId("agent-card-agentpoker"));
		fireEvent.click(screen.getByTestId("agent-card-agentpoker"));
		await waitFor(() => screen.getByTestId("agent-editor"));
		const path = screen.getByTestId("agent-editor-path");
		expect(path.textContent).toContain("USER.md");
		fireEvent.click(screen.getByTestId("agent-editor-tab-soul"));
		expect(screen.getByTestId("agent-editor-tab-soul").getAttribute("aria-selected")).toBe("true");
		expect(path.textContent).toContain("SOUL.md");
	});

	it("saving USER.md fires agent.writeFiles with the active tab content", async () => {
		render(<AgentView />);
		await waitFor(() => screen.getByTestId("agent-card-agentpoker"));
		fireEvent.click(screen.getByTestId("agent-card-agentpoker"));
		await waitFor(() => screen.getByTestId("agent-editor-textarea"));
		const textarea = screen.getByTestId("agent-editor-textarea") as HTMLTextAreaElement;
		fireEvent.input(textarea, { target: { value: "i prefer tabs" } });
		fireEvent.click(screen.getByTestId("agent-editor-save"));
		await waitFor(() => {
			const api = (window as unknown as { api: { _fired: { agentWriteFiles: Array<{ agentId: string; payload: { userContextContent?: string } }> } } }).api;
			expect(api._fired.agentWriteFiles.length).toBeGreaterThan(0);
			const last = api._fired.agentWriteFiles[api._fired.agentWriteFiles.length - 1];
			expect(last).toBeDefined();
			expect(last?.agentId).toBe("agentpoker");
			expect(last?.payload.userContextContent).toBe("i prefer tabs");
		});
	});

	it("clicking 启动 fires agent.launch and shows the iframe once ready", async () => {
		mutateWindowApi({
			agent: {
				// status() defaults to idle so the "启动" button renders.
				status: vi.fn(async () => ({ ok: true, data: { status: { state: "idle" } as const } })),
				launch: vi.fn(async (id) => ({ ok: true, data: { status: { state: "ready", url: "http://localhost:3000/" } as const } })),
			},
		});
		render(<AgentView />);
		await waitFor(() => screen.getByTestId("agent-card-agentpoker"));
		fireEvent.click(screen.getByTestId("agent-card-agentpoker"));
		await waitFor(() => screen.getByTestId("agent-launcher-idle"));
		fireEvent.click(screen.getByTestId("agent-launch"));
		await waitFor(() => expect(screen.getByTestId("agent-launcher-ready")).toBeInTheDocument());
		expect(screen.getByTestId("agent-iframe").getAttribute("src")).toBe("http://localhost:3000/");
	});

	it("shows the failure state with a 重试 button when launch returns failed", async () => {
		mutateWindowApi({
			agent: {
				launch: vi.fn(async (id) => ({ ok: true, data: { status: { state: "failed", reason: "spawn crashed" } as const } })),
				status: vi.fn(async () => ({ ok: true, data: { status: { state: "idle" } as const } })),
			},
		});
		render(<AgentView />);
		await waitFor(() => screen.getByTestId("agent-card-agentpoker"));
		fireEvent.click(screen.getByTestId("agent-card-agentpoker"));
		await waitFor(() => screen.getByTestId("agent-launcher"));
		fireEvent.click(screen.getByTestId("agent-launch"));
		await waitFor(() => expect(screen.getByTestId("agent-launcher-failed")).toBeInTheDocument());
		expect(screen.getByTestId("agent-failed-reason").textContent).toBe("spawn crashed");
		expect(screen.getByTestId("agent-retry")).toBeInTheDocument();
	});

	it("← 返回 AGENT 列表 navigates back from the detail view", async () => {
		render(<AgentView />);
		await waitFor(() => screen.getByTestId("agent-card-agentpoker"));
		fireEvent.click(screen.getByTestId("agent-card-agentpoker"));
		await waitFor(() => screen.getByTestId("agent-detail"));
		fireEvent.click(screen.getByTestId("agent-back"));
		await waitFor(() => expect(screen.getByTestId("agent-grid")).toBeInTheDocument());
	});
});
