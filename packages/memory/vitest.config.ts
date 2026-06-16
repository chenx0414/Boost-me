import { defineConfig } from "vitest/config";

export default defineConfig({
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
