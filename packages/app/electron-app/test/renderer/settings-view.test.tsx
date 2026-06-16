// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { SettingsView } from "../../src/renderer/components/SettingsView";
import type { PiStatus, SessionInfo } from "../../src/shared/api";

const status: PiStatus = {
	provider: "anthropic",
	modelId: "claude-opus-4-8",
	thinkingLevel: "medium",
	sessionId: "s1",
	sessionFile: "/tmp/s1.jsonl",
	hasCredential: true,
};

const sessions: SessionInfo[] = [
	{
		id: "s1",
		name: "First",
		cwd: "/test",
		createdAt: 0,
		modifiedAt: 0,
		messageCount: 5,
		firstMessage: "hi",
	},
];

describe("SettingsView", () => {
	it("renders the status fields", () => {
		render(<SettingsView status={status} sessions={sessions} />);
		expect(screen.getByText("anthropic")).toBeInTheDocument();
		expect(screen.getByText("claude-opus-4-8")).toBeInTheDocument();
		expect(screen.getByText("medium")).toBeInTheDocument();
		expect(screen.getByText("s1")).toBeInTheDocument();
		expect(screen.getByText("是")).toBeInTheDocument();
	});

	it("falls back to placeholder strings when status is null", () => {
		render(<SettingsView status={null} sessions={[]} />);
		expect(screen.getByText("（未连接）")).toBeInTheDocument();
		expect(screen.getByText("（未选择）")).toBeInTheDocument();
		expect(screen.getByText("（无）")).toBeInTheDocument();
		expect(screen.getByText("否")).toBeInTheDocument();
		expect(screen.getByText("会话（0）")).toBeInTheDocument();
	});

	it("lists session count", () => {
		render(<SettingsView status={status} sessions={sessions} />);
		expect(screen.getByText("会话（1）")).toBeInTheDocument();
		expect(screen.getByText(/First/)).toBeInTheDocument();
	});
});
