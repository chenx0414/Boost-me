import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";

export default defineConfig({
	main: {
		// Externalize all node_modules deps — the main process now talks to
		// Pi exclusively through the RPC subprocess (spawn node + stdio
		// JSONL) and does not load any workspace packages.
		plugins: [externalizeDepsPlugin()],
		build: {
			rollupOptions: {
				input: { index: resolve(__dirname, "src/main/index.ts") },
			},
		},
	},
	preload: {
		plugins: [externalizeDepsPlugin()],
		build: {
			rollupOptions: {
				input: { index: resolve(__dirname, "src/preload/index.ts") },
			},
		},
	},
	renderer: {
		root: resolve(__dirname, "src/renderer"),
		base: "./",
		resolve: {
			alias: {
				"@shared": resolve(__dirname, "src/shared"),
			},
		},
		build: {
			outDir: resolve(__dirname, "out/renderer"),
			emptyOutDir: true,
		},
		plugins: [react()],
	},
});
