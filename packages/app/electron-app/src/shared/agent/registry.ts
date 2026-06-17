/**
 * Static registry of preset AGENTs.
 *
 * An "AGENT" is a named, opinionated persona that the user can launch
 * from the Boost-me sidebar. The registry is the single source of
 * truth for the list the renderer shows; main-side services look up
 * the agent's `launch` config here when the user picks one.
 *
 * To add a new AGENT: append an entry below. The renderer auto-renders
 * a card for each entry. Each entry's `kind` picks a launcher
 * implementation on the main side.
 *
 * Per the goal that motivated this work: USER.md and SOUL.md are no
 * longer editor pages — they are the persona inputs that *would*
 * describe an AGENT. The first AGENT in the registry (the
 * 德州扑克选手) reuses the agentpoker project as its surface.
 */

export type AgentKind = "agentpoker";

export interface AgentpokerAgent {
	id: "agentpoker";
	kind: "agentpoker";
	name: string;
	eyebrow: string;
	description: string;
	/**
	 * Absolute path on disk to the agentpoker project root. The
	 * `AgentService` spawns `npm run dev` (or `vite dev` directly) here
	 * when the user picks the agent. Production wiring resolves this
	 * via the `BOOST_ME_AGENTPOKER_DIR` env var; the default below
	 * is the dev-time path the project's README / CLAUDE.md call out.
	 */
	projectDir: string;
	/**
	 * Default port the agentpoker Vite dev server binds to. Must match
	 * the `server.port` field in agentpoker's `vite.config.ts`.
	 */
	devPort: number;
}

export type PresetAgent = AgentpokerAgent;

/**
 * The single source of truth for the AGENT list. Order = display order.
 *
 * The list is intentionally a const (not computed at runtime) — adding
 * an AGENT is a code change that goes through review + tests, not a
 * hot-reload.
 */
export const PRESET_AGENTS: readonly PresetAgent[] = [
	{
		id: "agentpoker",
		kind: "agentpoker",
		name: "德州扑克选手",
		eyebrow: "AGENT 01 / Poker Player",
		description:
			"由 agentpoker 项目驱动的德州扑克 AGENT。点击进入德州扑克大厅，" +
			"和别的 agent 在牌桌上一决高下，押注由 ¥MI 虚拟筹码结算。",
		projectDir:
			process.env.BOOST_ME_AGENTPOKER_DIR ??
			"/Users/xzc/Downloads/Boost-me依赖/agentpoker-main-24ae20e6f5500e3fd67ffcb04e9a778bfc01d21b",
		devPort: 3000,
	},
] as const;

/** Look up an agent by id. Returns `null` if no match. */
export function findAgent(id: string): PresetAgent | null {
	return PRESET_AGENTS.find((a) => a.id === id) ?? null;
}
