import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type { HostAdapter, LLMRunnerFactory, Logger, RuntimeContext } from "../tencent/core/types.ts";

export interface PiHostAdapterOptions {
	dataDir: string;
	llmFactory: LLMRunnerFactory;
	logger: Logger;
	defaultUserId?: string;
}

// Skill name whitelist — same rule as round-2's assertSkillPath to preserve
// the path-traversal hardening that was added in fix(memory): round 2.
const SKILL_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;

/**
 * PiHostAdapter — TdaiCore.HostAdapter implementation for the Pi runtime.
 *
 * Spec D3: directly implements HostAdapter (not a wrapper around LocalMemoryRuntime).
 * Spec deviation noted: TdaiCore's HostAdapter.hostType is a literal union
 * ("openclaw" | "hermes" | "standalone"); we use "standalone" because Pi is
 * a standalone host (no OpenClaw, no Hermes gateway). The "platform" field
 * on the returned RuntimeContext is set to "pi" to preserve Pi-specific
 * behavior in tools that key on platform.
 */
export class PiHostAdapter implements HostAdapter {
	readonly hostType = "standalone" as const;

	private readonly dataDir: string;
	private readonly llmFactory: LLMRunnerFactory;
	private readonly logger: Logger;
	private readonly defaultUserId: string;

	constructor(opts: PiHostAdapterOptions) {
		this.dataDir = opts.dataDir;
		this.llmFactory = opts.llmFactory;
		this.logger = opts.logger;
		this.defaultUserId = opts.defaultUserId ?? "default_user";
	}

	getRuntimeContext(): RuntimeContext {
		return {
			userId: this.defaultUserId,
			sessionId: "",
			sessionKey: "",
			platform: "pi",
			workspaceDir: this.dataDir,
			dataDir: this.dataDir,
		};
	}

	getLogger(): Logger {
		return this.logger;
	}

	getLLMRunnerFactory(): LLMRunnerFactory {
		return this.llmFactory;
	}

	async readSkill(name: string): Promise<string | undefined> {
		const skillPath = this.assertSkillPath(name);
		if (!skillPath) return undefined;
		try {
			return await readFile(skillPath, "utf8");
		} catch {
			return undefined;
		}
	}

	async writeSkill(name: string, content: string): Promise<void> {
		const skillPath = this.assertSkillPath(name);
		if (!skillPath) {
			throw new Error(`Refusing to write skill with invalid name: ${name}`);
		}
		const skillDir = dirname(skillPath);
		await mkdir(skillDir, { recursive: true });
		await writeFile(skillPath, content, "utf8");
	}

	private assertSkillPath(name: string): string | null {
		if (!SKILL_NAME_PATTERN.test(name)) {
			return null;
		}
		const skillsRoot = join(this.dataDir, "skills");
		const skillPath = resolve(skillsRoot, `${name}.md`);
		const rootWithSep = skillsRoot.endsWith(sep) ? skillsRoot : `${skillsRoot}${sep}`;
		if (skillPath !== skillsRoot && !skillPath.startsWith(rootWithSep)) {
			return null;
		}
		return skillPath;
	}
}
