import { defineConfig } from "@playwright/test";

export default defineConfig({
	testDir: "./test/e2e",
	timeout: 60_000,
	expect: { timeout: 10_000 },
	reporter: [["list"], ["json", { outputFile: "test/e2e/results.json" }]],
	use: {
		trace: "retain-on-failure",
		screenshot: "only-on-failure",
		video: "retain-on-failure",
	},
});