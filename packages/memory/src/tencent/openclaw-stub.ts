// Stub types for OpenClaw imports referenced by vendored TdaiCore code.
// Vendored code is host-neutral but has a few optional OpenClaw type imports
// for type-compatibility with the upstream OpenClaw adapter. Pi never uses
// the OpenClaw adapter path; we provide minimal types to keep the type-checker
// happy.
//
// DO NOT use these types from Pi-side code. Use `src/pi/types.ts` instead.

export type OpenClawPluginApi = {
	pluginConfig: Record<string, unknown>;
	resolveStateDir(): string;
	emit?(event: string, payload: unknown): void;
};
