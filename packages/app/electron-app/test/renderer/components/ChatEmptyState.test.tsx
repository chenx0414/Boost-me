// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ChatEmptyState } from "../../../src/renderer/components/ChatEmptyState";

describe("ChatEmptyState", () => {
	it("renders the 中文 hero copy and 6 suggestion pills", () => {
		const onSelect = vi.fn();
		render(<ChatEmptyState onSelectSuggestion={onSelect} />);

		expect(screen.getByTestId("chat-empty")).toBeInTheDocument();
		expect(screen.getByText("今天我能帮你什么？")).toBeInTheDocument();
		expect(screen.getByText(/让我帮你写代码/)).toBeInTheDocument();

		const labels = ["搜索网络", "设置提醒", "总结邮件", "写脚本", "定时任务", "分析数据"];
		for (const label of labels) {
			expect(screen.getByText(label)).toBeInTheDocument();
		}
	});

	it("invokes onSelectSuggestion with the matching prompt when a pill is clicked", () => {
		const onSelect = vi.fn();
		render(<ChatEmptyState onSelectSuggestion={onSelect} />);

		fireEvent.click(screen.getByTestId("chat-suggestion-search"));
		expect(onSelect).toHaveBeenCalledTimes(1);
		expect(onSelect.mock.calls[0]?.[0]).toMatch(/搜索/);

		fireEvent.click(screen.getByTestId("chat-suggestion-cron"));
		expect(onSelect).toHaveBeenCalledTimes(2);
		expect(onSelect.mock.calls[1]?.[0]).toMatch(/cron/);
	});

	it("renders a circular mark and accessible labels", () => {
		const onSelect = vi.fn();
		render(<ChatEmptyState onSelectSuggestion={onSelect} />);

		// The icon avatar element is decorative; the suggestions carry the
		// visible text. Each pill button has visible label text inside a
		// <span> wrapping the icon and label.
		const searchPill = screen.getByTestId("chat-suggestion-search");
		expect(searchPill.querySelector("svg")).toBeInTheDocument();
		expect(searchPill).toHaveTextContent("搜索网络");
	});
});
