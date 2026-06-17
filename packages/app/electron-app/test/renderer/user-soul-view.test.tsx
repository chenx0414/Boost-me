// @vitest-environment happy-dom
import { describe, expect, it, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { UserSoulView } from "../../src/renderer/components/UserSoulView";
import { installFakeApi, type FakeApiOptions } from "./fake-api";
import type { PiStatus } from "../../src/shared/api";

function bootView(options: FakeApiOptions = {}, status: PiStatus | null = null): ReturnType<typeof installFakeApi> {
	const api = installFakeApi(options);
	if (status) api.status = async () => ({ ok: true, data: status });
	render(<UserSoulView status={status} />);
	return api;
}

afterEach(() => {
	document.body.innerHTML = "";
});

describe("UserSoulView (req-8)", () => {
	it("renders the editor with the USER.md tab pre-filled from the IPC read", async () => {
		const api = bootView({
			userSoul: {
				readResult: {
					ok: true,
					data: {
						userContextPath: "/home/x/.pi/agent/USER.md",
						userContextContent: "User profile draft.",
						agentSoulPath: "/home/x/.pi/agent/SOUL.md",
						agentSoulContent: "Pi persona draft.",
						userSoulStatus: { hasUserContext: true, hasAgentSoul: true },
					},
				},
			},
		});
		await waitFor(() => expect(screen.getByTestId("user-soul-view")).toBeInTheDocument());
		const editor = screen.getByTestId("user-soul-editor") as HTMLTextAreaElement;
		expect(editor.value).toBe("User profile draft.");
		// The path is rendered in the path hint.
		expect(screen.getByTestId("user-soul-path").textContent).toContain("USER.md");
		// Status badges reflect the status prop the test passed (null in this case → "未找到").
		void api;
	});

	it("shows 已加载 badges when status.userSoulStatus is set", async () => {
		bootView({
			userSoul: {
				// The default fake read returns hasUserContext: true /
				// hasAgentSoul: true, which matches the status prop in
				// this test (USER true, SOUL false). We still assert
				// both directions explicitly so a future default change
				// doesn't silently shift the expected badge.
				readResult: {
					ok: true,
					data: {
						userContextPath: "/p/USER.md",
						userContextContent: "u",
						agentSoulPath: "/p/SOUL.md",
						agentSoulContent: "",
						userSoulStatus: { hasUserContext: true, hasAgentSoul: false },
					},
				},
			},
		}, {
			provider: "anthropic",
			modelId: "claude-opus-4-8",
			thinkingLevel: null,
			sessionId: "s1",
			sessionFile: null,
			hasCredential: true,
			userSoulStatus: { hasUserContext: true, hasAgentSoul: false },
		});
		await waitFor(() => screen.getByTestId("user-soul-view"));
		expect(screen.getByTestId("user-soul-badge-user")).toHaveTextContent("已加载");
		expect(screen.getByTestId("user-soul-badge-soul")).toHaveTextContent("未找到");
	});

	it("switches to the SOUL.md tab and shows its content", async () => {
		bootView({
			userSoul: {
				readResult: {
					ok: true,
					data: {
						userContextPath: "/p/USER.md",
						userContextContent: "U",
						agentSoulPath: "/p/SOUL.md",
						agentSoulContent: "S",
						userSoulStatus: { hasUserContext: true, hasAgentSoul: true },
					},
				},
			},
		});
		await waitFor(() => screen.getByTestId("user-soul-view"));
		fireEvent.click(screen.getByTestId("user-soul-tab-soul"));
		const editor = screen.getByTestId("user-soul-editor") as HTMLTextAreaElement;
		expect(editor.value).toBe("S");
		expect(screen.getByTestId("user-soul-path").textContent).toContain("SOUL.md");
	});

	it("saves the active tab via the 保存 button (write only, no reload)", async () => {
		const api = bootView({
			userSoul: {
				readResult: {
					ok: true,
					data: {
						userContextPath: "/p/USER.md",
						userContextContent: "old user",
						agentSoulPath: "/p/SOUL.md",
						agentSoulContent: "old soul",
						userSoulStatus: { hasUserContext: true, hasAgentSoul: true },
					},
				},
			},
		});
		await waitFor(() => screen.getByTestId("user-soul-view"));
		const editor = screen.getByTestId("user-soul-editor") as HTMLTextAreaElement;
		fireEvent.change(editor, { target: { value: "new user" } });
		fireEvent.click(screen.getByTestId("user-soul-save"));
		await waitFor(() => {
			expect(api._fired.userSoulWrite).toEqual([{ userContextContent: "new user" }]);
		});
		expect(api._fired.userSoulReload).toBe(0);
		expect(screen.getByTestId("user-soul-feedback")).toHaveTextContent("已保存到磁盘");
	});

	it("保存并热重载 triggers both write and reload IPC calls", async () => {
		const api = bootView({
			userSoul: {
				readResult: {
					ok: true,
					data: {
						userContextPath: "/p/USER.md",
						userContextContent: "u",
						agentSoulPath: "/p/SOUL.md",
						agentSoulContent: "s",
						userSoulStatus: { hasUserContext: true, hasAgentSoul: true },
					},
				},
			},
		});
		await waitFor(() => screen.getByTestId("user-soul-view"));
		const editor = screen.getByTestId("user-soul-editor") as HTMLTextAreaElement;
		fireEvent.change(editor, { target: { value: "u v2" } });
		fireEvent.click(screen.getByTestId("user-soul-save-reload"));
		await waitFor(() => expect(api._fired.userSoulWrite).toEqual([{ userContextContent: "u v2" }]));
		await waitFor(() => expect(api._fired.userSoulReload).toBe(1));
		expect(screen.getByTestId("user-soul-feedback")).toHaveTextContent("热重载");
	});

	it("saves the SOUL.md tab when that tab is active", async () => {
		const api = bootView({
			userSoul: {
				readResult: {
					ok: true,
					data: {
						userContextPath: "/p/USER.md",
						userContextContent: "u",
						agentSoulPath: "/p/SOUL.md",
						agentSoulContent: "s",
						userSoulStatus: { hasUserContext: true, hasAgentSoul: true },
					},
				},
			},
		});
		await waitFor(() => screen.getByTestId("user-soul-view"));
		fireEvent.click(screen.getByTestId("user-soul-tab-soul"));
		const editor = screen.getByTestId("user-soul-editor") as HTMLTextAreaElement;
		fireEvent.change(editor, { target: { value: "s v2" } });
		fireEvent.click(screen.getByTestId("user-soul-save"));
		await waitFor(() => expect(api._fired.userSoulWrite).toEqual([{ agentSoulContent: "s v2" }]));
	});

	it("surfaces the IPC error pill when the read fails", async () => {
		bootView({
			userSoul: {
				readResult: { ok: false, error: "permission denied" },
			},
		});
		await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("permission denied"));
	});

	it("surfaces the IPC error pill when the write fails", async () => {
		bootView({
			userSoul: {
				writeResult: { ok: false, error: "disk full" },
			},
		});
		await waitFor(() => screen.getByTestId("user-soul-view"));
		fireEvent.click(screen.getByTestId("user-soul-save"));
		await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("disk full"));
	});

	it("updates the 已加载 badge to reflect the IPC write response", async () => {
		// Simulate the "USER.md was missing, just got created" path:
		// the initial read shows the file as missing, the write IPC
		// returns hasUserContext: true in the response, and the badge
		// must flip from "未找到" to "已加载" without an app restart.
		bootView({
			userSoul: {
				readResult: {
					ok: true,
					data: {
						userContextPath: "/p/USER.md",
						userContextContent: "",
						agentSoulPath: "/p/SOUL.md",
						agentSoulContent: "",
						userSoulStatus: { hasUserContext: false, hasAgentSoul: false },
					},
				},
				writeResult: {
					ok: true,
					data: { hasUserContext: true, hasAgentSoul: false },
				},
			},
		});
		await waitFor(() => screen.getByTestId("user-soul-view"));
		expect(screen.getByTestId("user-soul-badge-user")).toHaveTextContent("未找到");
		fireEvent.click(screen.getByTestId("user-soul-save"));
		await waitFor(() =>
			expect(screen.getByTestId("user-soul-badge-user")).toHaveTextContent("已加载"),
		);
	});
});