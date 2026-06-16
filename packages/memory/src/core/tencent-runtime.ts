import type { MemorySearchResult, MemoryVerifyResult } from "../types.ts";
import { LocalMemoryRuntime } from "./local-runtime.ts";

/**
 * TencentDB-Agent-Memory 0.3.6 publishes the OpenClaw plugin entrypoint but
 * does not export the host-neutral TdaiCore classes in its package exports.
 *
 * This runtime keeps Boost-me's native boundary compatible with TdaiCore while
 * delegating to the local L0-L3 store. It overrides `verify()` and the
 * `strategy` field of search results so observers can tell that the user
 * asked for the Tencent backend even though the actual store is local.
 *
 * When upstream publishes the host-neutral subpaths, replace the delegation
 * with real `TdaiCore` calls and drop these overrides.
 */
export class TencentCompatibleMemoryRuntime extends LocalMemoryRuntime {
	override async verify(): Promise<MemoryVerifyResult> {
		const result = await super.verify();
		return {
			...result,
			backend: "tencent",
			warnings: [
				...result.warnings,
				"TencentCompatibleMemoryRuntime is a local-store fallback; no TdaiCore subpath is published by @tencentdb-agent-memory/memory-tencentdb@0.3.6.",
			],
		};
	}

	override async search(params: Parameters<LocalMemoryRuntime["search"]>[0]): Promise<MemorySearchResult> {
		const result = await super.search(params);
		return { ...result, strategy: "tencent" };
	}
}
