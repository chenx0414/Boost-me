import "@testing-library/jest-dom/vitest";

// Provide a minimal `window.api` for renderer tests that don't mount via App.
declare global {
	interface Window {
		api: import("../src/preload/index").BoostApi;
	}
}
