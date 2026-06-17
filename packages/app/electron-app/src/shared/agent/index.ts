/**
 * Barrel re-export for the shared AGENT layer.
 *
 * Mirrors the shared/llm-config barrel so consumers (`AgentService`,
 * renderer, tests) can `import { ... } from "../../shared/agent"`
 * and stay decoupled from individual files.
 */

export * from "./registry";
export * from "./agent-files";
