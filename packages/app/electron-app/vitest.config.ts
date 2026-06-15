import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const here = fileURLToPath(new URL(".", import.meta.url));
const codingAgentSrc = fileURLToPath(
	new URL("../../coding-agent/src/index.ts", import.meta.url),
);
const aiSrc = fileURLToPath(new URL("../../ai/src/index.ts", import.meta.url));

export default defineConfig({
	plugins: [react()],
	resolve: {
		alias: {
			"@shared": resolve(here, "src/shared"),
			"@earendil-works/pi-coding-agent": codingAgentSrc,
			"@earendil-works/pi-ai": aiSrc,
		},
	},
	test: {
		globals: true,
		environment: "node",
		environmentMatchGlobs: [
			["test/renderer/**", "happy-dom"],
		],
		include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
		coverage: {
			provider: "v8",
			reporter: ["text", "html", "json-summary"],
			include: ["src/main/**/*.ts", "src/renderer/**/*.ts", "src/renderer/**/*.tsx", "src/shared/**/*.ts"],
			exclude: ["src/main/index.ts", "src/main/window.ts", "src/preload/index.ts"],
		},
		setupFiles: ["./test/setup.ts"],
	},
});
