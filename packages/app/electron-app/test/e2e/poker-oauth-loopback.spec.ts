/**
 * E2E test for the poker OAuth loopback flow.
 *
 * Drives the **real** Boost-me Electron window via Playwright's
 * `_electron.launch` API. Verifies:
 *   1. Happy path — click "用浏览器登录 agentpoker", capture the
 *      generated OAuth URL, POST a valid callback to the local
 *      listener. The OAuth loopback layer accepts the callback;
 *      the subsequent agentpoker exchange will fail (we don't have
 *      a real server), so we assert on the expected error banner
 *      format and button reset — NOT on a successful lobby.
 *   2. State mismatch — callback with wrong state → "state_mismatch"
 *      error banner appears + button resets.
 *   3. Missing code — callback without code → "code_missing" error
 *      banner appears + button resets.
 *   4. Cancel — user clicks cancel during waiting → button resets.
 *
 * The renderer is mocked at the `window.open` level so the OAuth
 * URL doesn't actually pop a browser tab. The callback URL points
 * at the **real local listener** that main started inside the
 * Electron main process on `127.0.0.1:<random>`. Test process
 * sends a fetch from outside Electron to that listener.
 */
import { expect, test, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { join } from "node:path";

const APP_ROOT = join(__dirname, "../../");

/**
 * Captures the OAuth URL the renderer generates. Returns a tuple
 * `[install, get, clear]`. `install` must be called BEFORE clicking
 * "用浏览器登录"; `get()` returns the captured URL (null if none).
 */
async function installOAuthUrlCapture(page: Page): Promise<{ get: () => string | null }> {
	let captured: string | null = null;
	// Use a unique function name per test to avoid the "already registered"
	// error after `page.reload()` (exposeFunction state is bound to the
	// initial page context, but the renderer reloads into a new one).
	const fnName = `__captureOAuthUrl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
	await page.exposeFunction(fnName, (url: string) => {
		captured = url;
	});
	await page.evaluate((name: string) => {
		// The renderer treats `window.open` returning `null` as a pop-up
		// blocked error and tears the waiting UI down. Return a non-null
		// placeholder so the renderer stays in the waiting state.
		const original = window.open;
		window.open = (...args: unknown[]) => {
			const url = args[0];
			if (typeof url === "string") {
				// forward to host test process
				// @ts-expect-error - injected by exposeFunction above
				window[name](url);
			}
			// Returning a truthy stub keeps the renderer's "pop-up blocked"
			// branch from firing. We never read this handle again.
			return { focus: () => undefined, close: () => undefined };
		};
		void original;
	}, fnName);
	return {
		get: () => captured,
	};
}

/**
 * Navigate the renderer to the ConnectionCard view. Handles the
 * two-step "AGENT 列表 → 详情 → 进入德州扑克" navigation.
 */
async function navigateToConnectionCard(page: Page): Promise<void> {
	// Sidebar nav: nav-agent
	await page.locator('[data-testid="nav-agent"]').click();
	// Wait for the agent list to render (registry comes from main IPC)
	await expect(page.locator('[data-testid="agent-grid"]')).toBeVisible({ timeout: 10_000 });
	// Click the first card (agentpoker)
	await page.locator('[data-testid="agent-card-agentpoker"]').click();
	// Wait for the detail view's launch button
	await expect(page.locator('[data-testid="agent-launch"]')).toBeVisible({ timeout: 10_000 });
	// Click "进入德州扑克 →"
	await page.locator('[data-testid="agent-launch"]').click();
	// ConnectionCard should appear
	await expect(page.locator('[data-testid="poker-connect"]')).toBeVisible({ timeout: 10_000 });
	await expect(page.locator('[data-testid="poker-start-oauth"]')).toBeVisible();
}

test.describe("Poker OAuth loopback (E2E)", () => {
	let app: ElectronApplication;
	let page: Page;

	test.beforeAll(async () => {
		app = await electron.launch({
			args: [join(APP_ROOT, "out/main/index.js")],
			cwd: APP_ROOT,
		});
		page = await app.firstWindow();
		await page.waitForLoadState("domcontentloaded");
	});

	test.afterAll(async () => {
		await app.close();
	});

	test("happy path: click button → system URL opens → callback accepted → renderer leaves waiting UI", async () => {
		await navigateToConnectionCard(page);
		const capture = await installOAuthUrlCapture(page);

		// Click "用浏览器登录 agentpoker"
		await page.locator('[data-testid="poker-start-oauth"]').click();

		// Waiting UI should appear
		await expect(page.locator('[data-testid="poker-oauth-waiting"]')).toBeVisible({ timeout: 5_000 });

		// Capture the OAuth URL
		const oauthUrl = capture.get();
		expect(oauthUrl).not.toBeNull();
		expect(oauthUrl!).toMatch(/\/cli\/connect\?/);
		expect(oauthUrl!).toMatch(/port=\d+/);
		expect(oauthUrl!).toMatch(/state=[0-9a-f]{32}/);

		const u = new URL(oauthUrl!);
		const port = u.searchParams.get("port");
		const state = u.searchParams.get("state");
		expect(port).toBeTruthy();
		expect(state).toBeTruthy();

		// Send a valid callback. The listener is owned by Electron main,
		// bound on 127.0.0.1:port. We post a fake code — the subsequent
		// exchangeOAuthCode() call will fail (server is unreachable from
		// this test process's perspective in CI), but the loopback's
		// code/state checks will pass and `exchange_failed` will be
		// surfaced. The renderer should display an error banner — but
		// the message will be from the unreachable exchange, not from
		// `state_mismatch` / `code_missing`.
		const response = await fetch(
			`http://127.0.0.1:${port}/callback?code=cli_test_e2e_happy&state=${state}`,
		);
		expect(response.status).toBe(200);

		// The renderer leaves the waiting UI after the callback lands.
		// Whether the exchange succeeded or failed, the button or an
		// error banner replaces the waiting UI within a few seconds.
		await expect(page.locator('[data-testid="poker-oauth-waiting"]')).not.toBeVisible({ timeout: 10_000 });

		// The OAuth loopback did its job (state matched, code present).
		// We must NOT see a state/code-specific error from the loopback
		// layer. The visible banner — if any — is from the unreachable
		// agentpoker exchange, NOT the loopback.
		const errorBanner = page.locator('[data-testid="poker-error"]');
		const errorVisible = await errorBanner.isVisible().catch(() => false);
		if (errorVisible) {
			const text = (await errorBanner.textContent()) ?? "";
			expect(text).not.toMatch(/state\s*不匹配|state_mismatch/i);
			expect(text).not.toMatch(/缺少\s*code|code_missing/i);
		}
		// Button must be visible again (waiting UI cleared)
		await expect(page.locator('[data-testid="poker-start-oauth"]')).toBeVisible({ timeout: 5_000 });
	});

	test("state mismatch: callback with wrong state → oauth_error state_mismatch", async () => {
		await page.reload();
		await navigateToConnectionCard(page);
		const capture = await installOAuthUrlCapture(page);

		await page.locator('[data-testid="poker-start-oauth"]').click();
		await expect(page.locator('[data-testid="poker-oauth-waiting"]')).toBeVisible({ timeout: 5_000 });

		const oauthUrl = capture.get();
		expect(oauthUrl).not.toBeNull();
		const u = new URL(oauthUrl!);
		const port = u.searchParams.get("port")!;

		// Callback with WRONG state
		const response = await fetch(
			`http://127.0.0.1:${port}/callback?code=cli_test_e2e_state&state=cli_WrongStateForSure`,
		);
		expect(response.status).toBe(200);

		// Error banner with state-mismatch wording. The renderer prefixes
		// with "OAuth 登录失败: " before the message from main.
		const errorBanner = page.locator('[data-testid="poker-error"]');
		await expect(errorBanner).toBeVisible({ timeout: 5_000 });
		await expect(errorBanner).toContainText(/state/i);

		// Waiting UI gone, button reset
		await expect(page.locator('[data-testid="poker-oauth-waiting"]')).not.toBeVisible();
		await expect(page.locator('[data-testid="poker-start-oauth"]')).toBeVisible({ timeout: 5_000 });
	});

	test("missing code: callback without code → oauth_error code_missing", async () => {
		await page.reload();
		await navigateToConnectionCard(page);
		const capture = await installOAuthUrlCapture(page);

		await page.locator('[data-testid="poker-start-oauth"]').click();
		await expect(page.locator('[data-testid="poker-oauth-waiting"]')).toBeVisible({ timeout: 5_000 });

		const oauthUrl = capture.get();
		expect(oauthUrl).not.toBeNull();
		const u = new URL(oauthUrl!);
		const port = u.searchParams.get("port")!;
		const state = u.searchParams.get("state")!;

		// Callback WITHOUT code (state is correct — only the code is missing).
		const response = await fetch(`http://127.0.0.1:${port}/callback?state=${state}`);
		expect(response.status).toBe(200);

		// Error banner with code_missing wording
		const errorBanner = page.locator('[data-testid="poker-error"]');
		await expect(errorBanner).toBeVisible({ timeout: 5_000 });
		await expect(errorBanner).toContainText(/code/i);

		// Waiting UI gone, button reset
		await expect(page.locator('[data-testid="poker-oauth-waiting"]')).not.toBeVisible();
		await expect(page.locator('[data-testid="poker-start-oauth"]')).toBeVisible({ timeout: 5_000 });
	});

	test("cancel: user clicks cancel button → waiting UI disappears → button resets", async () => {
		await page.reload();
		await navigateToConnectionCard(page);

		// Stub window.open. Must return a truthy value so the renderer
		// does NOT take the "pop-up blocked" branch (which would
		// setError + setOauthWaiting(false) before the waiting UI mounts).
		await page.evaluate(() => {
			window.open = () => ({ focus: () => undefined, close: () => undefined });
		});

		await page.locator('[data-testid="poker-start-oauth"]').click();
		await expect(page.locator('[data-testid="poker-oauth-waiting"]')).toBeVisible({ timeout: 5_000 });

		await page.locator('[data-testid="poker-oauth-cancel"]').click();

		// Button resets, waiting UI gone
		await expect(page.locator('[data-testid="poker-oauth-waiting"]')).not.toBeVisible({ timeout: 5_000 });
		await expect(page.locator('[data-testid="poker-start-oauth"]')).toBeVisible({ timeout: 5_000 });
	});
});