import type { BoostMemoryConfig } from "../config.ts";
import type { MemoryRuntime, MemoryRuntimeContext, MemoryRuntimeFactory } from "../types.ts";
import { LocalMemoryRuntime } from "./local-runtime.ts";

export class DefaultMemoryRuntimeFactory implements MemoryRuntimeFactory {
	private readonly config: BoostMemoryConfig;

	constructor(config: BoostMemoryConfig) {
		this.config = config;
	}

	create(context: MemoryRuntimeContext): MemoryRuntime {
		// Spec A5: BOOSTME_MEMORY_BACKEND=tencent no longer selects a separate
		// fake runtime. The Tencent-compatible shim was removed; both 'local'
		// and 'tencent' go through LocalMemoryRuntime. The real TdaiCore path
		// lives in TdaiCoreRuntime (added in Phase 4) and is invoked
		// independently by the Pi extension for L0 capture + L1 extraction.
		return new LocalMemoryRuntime(context, this.config);
	}
}
