import type { MemoryRuntime } from "../types.ts";
import { LocalMemoryRuntime } from "./local-runtime.ts";

/**
 * TencentDB-Agent-Memory 0.3.6 publishes the OpenClaw plugin entrypoint but
 * does not export the host-neutral TdaiCore classes in its package exports.
 * This runtime keeps Boost-me's native boundary compatible with TdaiCore while
 * falling back to the local L0-L3 store until the upstream package exposes that
 * facade for non-OpenClaw hosts.
 */
export class TencentCompatibleMemoryRuntime extends LocalMemoryRuntime implements MemoryRuntime {}
