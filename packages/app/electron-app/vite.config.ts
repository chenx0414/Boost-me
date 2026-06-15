import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
	root: resolve(__dirname, "src/renderer"),
	base: "./",
	build: {
		outDir: resolve(__dirname, "dist/renderer"),
		emptyOutDir: true,
	},
	plugins: [react()],
	resolve: {
		alias: {
			"@shared": resolve(__dirname, "src/shared"),
		},
	},
});
