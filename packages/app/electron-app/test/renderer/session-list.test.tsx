// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { SessionList } from "../../src/renderer/components/SessionList";
import type { SessionInfo } from "../../src/shared/api";

const make = (overrides: Partial<SessionInfo> = {}): SessionInfo => ({
	id: "s1",
	name: "First",
	cwd: "/test",
	createdAt: 0,
	modifiedAt: 0,
	messageCount: 3,
	firstMessage: "hello",
	...overrides,
});

describe("SessionList", () => {
	it("renders an empty state when no sessions", () => {
		render(
			<SessionList
				sessions={[]}
				activeId={null}
				onSelect={() => {}}
				onDelete={() => {}}
				onRename={() => {}}
			/>,
		);
		expect(screen.getByText("还没有会话")).toBeInTheDocument();
	});

	it("renders one item per session and marks the active one", () => {
		const sessions = [make({ id: "s1", name: "Alpha" }), make({ id: "s2", name: "Beta" })];
		render(
			<SessionList
				sessions={sessions}
				activeId="s2"
				onSelect={() => {}}
				onDelete={() => {}}
				onRename={() => {}}
			/>,
		);
		const items = screen.getAllByTestId("session-item");
		expect(items).toHaveLength(2);
		const active = items[1];
		expect(active).toHaveClass("active");
		expect(within(active!).getByText("Beta")).toBeInTheDocument();
	});

	it("invokes onSelect when a session button is clicked", () => {
		let selected: string | null = null;
		const sessions = [make({ id: "s1", name: "Alpha" })];
		render(
			<SessionList
				sessions={sessions}
				activeId={null}
				onSelect={(id) => {
					selected = id;
				}}
				onDelete={() => {}}
				onRename={() => {}}
			/>,
		);
		fireEvent.click(screen.getByText("Alpha"));
		expect(selected).toBe("s1");
	});

	it("invokes onDelete when the delete button is clicked", () => {
		let deleted: string | null = null;
		const sessions = [make({ id: "s1", name: "Alpha" })];
		render(
			<SessionList
				sessions={sessions}
				activeId={null}
				onSelect={() => {}}
				onDelete={(id) => {
					deleted = id;
				}}
				onRename={() => {}}
			/>,
		);
		fireEvent.click(screen.getByLabelText("删除 Alpha"));
		expect(deleted).toBe("s1");
	});

	it("enters rename mode on double-click and commits on Enter", () => {
		let renamed: { id: string; name: string } | null = null;
		const sessions = [make({ id: "s1", name: "Alpha" })];
		render(
			<SessionList
				sessions={sessions}
				activeId={null}
				onSelect={() => {}}
				onDelete={() => {}}
				onRename={(id, name) => {
					renamed = { id, name };
				}}
			/>,
		);
		fireEvent.doubleClick(screen.getByText("Alpha"));
		const input = screen.getByRole("textbox") as HTMLInputElement;
		fireEvent.change(input, { target: { value: "Renamed" } });
		fireEvent.keyDown(input, { key: "Enter" });
		expect(renamed).toEqual({ id: "s1", name: "Renamed" });
	});
});
