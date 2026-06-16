import type { BoostMemoryConfig } from "../config.ts";
import type { MemoryRuntime, MemoryRuntimeContext, MemoryRuntimeFactory } from "../types.ts";
import { LocalMemoryRuntime } from "./local-runtime.ts";
import { TencentCompatibleMemoryRuntime } from "./tencent-runtime.ts";

export class DefaultMemoryRuntimeFactory implements MemoryRuntimeFactory {
	private readonly config: BoostMemoryConfig;

	constructor(config: BoostMemoryConfig) {
		this.config = config;
	}

	create(context: MemoryRuntimeContext): MemoryRuntime {
		if (this.config.backend === "tencent") {
			return new TencentCompatibleMemoryRuntime(context, this.config);
		}
		return new LocalMemoryRuntime(context, this.config);
	}
}
