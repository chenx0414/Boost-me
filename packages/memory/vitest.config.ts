import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const aiSrcIndex = fileURLToPath(new URL("../ai/src/index.ts", import.meta.url));

export default defineConfig({
	resolve: {
		alias: [
			{ find: /^@earendil-works\/pi-ai$/, replacement: aiSrcIndex },
			{ find: /^@mariozechner\/pi-ai$/, replacement: aiSrcIndex },
		],
	},
	test: {
		coverage: {
			all: true,
			include: ["src/**/*.ts"],
			exclude: [
				"src/cli/index.ts",
				"src/index.ts",
				"src/types.ts",
				"src/tencent/**",
			],
			reporter: ["text", "json-summary"],
			thresholds: {
				lines: 80,
				functions: 80,
				branches: 80,
				statements: 80,
			},
		},
		environment: "node",
		globals: true,
	},
});