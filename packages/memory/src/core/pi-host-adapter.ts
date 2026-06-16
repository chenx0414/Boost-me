import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { type BoostMemoryConfig, loadMemoryConfig } from "../config.ts";
import type { MemoryRuntimeContext } from "../types.ts";
import { getSessionId, mapSessionToMemoryKey } from "./session-mapper.ts";

export interface PiSessionManager {
	getSessionFile(): string | undefined;
	getSessionId(): string;
}

export interface PiMemoryContext {
	cwd: string;
	sessionManager: PiSessionManager;
}

export interface PiHostAdapter {
	readonly host: "pi";
	getRuntimeContext(ctx: PiMemoryContext): MemoryRuntimeContext;
	getConfig(agentDir?: string): BoostMemoryConfig;
	getCurrentTime(): Date;
	getTimeZone(): string;
	readUserContext(ctx: PiMemoryContext): Promise<string>;
	readSkill(ctx: PiMemoryContext, name: string): Promise<string | undefined>;
	writeSkill(ctx: PiMemoryContext, name: string, content: string): Promise<void>;
	runLLM(prompt: string): Promise<string>;
}

export class DefaultPiHostAdapter implements PiHostAdapter {
	readonly host = "pi";
	private readonly env: NodeJS.ProcessEnv;

	constructor(env: NodeJS.ProcessEnv = process.env) {
		this.env = env;
	}

	getRuntimeContext(ctx: PiMemoryContext): MemoryRuntimeContext {
		const agentDir = inferAgentDir(ctx);
		const config = this.getConfig(agentDir);
		const sessionKey = mapSessionToMemoryKey(ctx.sessionManager, ctx.cwd);
		return {
			userId: config.userId,
			sessionId: getSessionId(ctx.sessionManager),
			sessionKey,
			workspaceDir: ctx.cwd,
			dataDir: config.dataDir,
		};
	}

	getConfig(agentDir?: string): BoostMemoryConfig {
		return loadMemoryConfig(this.env, agentDir);
	}

	getCurrentTime(): Date {
		return new Date();
	}

	getTimeZone(): string {
		return Intl.DateTimeFormat().resolvedOptions().timeZone;
	}

	async readUserContext(ctx: PiMemoryContext): Promise<string> {
		const agentDir = inferAgentDir(ctx) ?? join(process.env.HOME ?? "", ".pi", "agent");
		const sections: string[] = [];
		for (const filePath of [join(agentDir, "USER.md"), join(agentDir, "SOUL.md")]) {
			try {
				sections.push(await readFile(filePath, "utf8"));
			} catch {
				// Missing user context files are expected on first run.
			}
		}
		return sections.join("\n\n");
	}

	async readSkill(ctx: PiMemoryContext, name: string): Promise<string | undefined> {
		const agentDir = inferAgentDir(ctx) ?? join(process.env.HOME ?? "", ".pi", "agent");
		const skillPath = assertSkillPath(agentDir, name);
		if (!skillPath) {
			return undefined;
		}
		try {
			return await readFile(skillPath, "utf8");
		} catch {
			return undefined;
		}
	}

	async writeSkill(ctx: PiMemoryContext, name: string, content: string): Promise<void> {
		const agentDir = inferAgentDir(ctx) ?? join(process.env.HOME ?? "", ".pi", "agent");
		const skillPath = assertSkillPath(agentDir, name);
		if (!skillPath) {
			throw new Error(`Refusing to write skill with invalid name: ${name}`);
		}
		const skillDir = dirname(skillPath);
		await mkdir(skillDir, { recursive: true });
		await writeFile(skillPath, content, "utf8");
	}

	async runLLM(prompt: string): Promise<string> {
		return prompt;
	}
}

function inferAgentDir(ctx: PiMemoryContext): string | undefined {
	const sessionFile = ctx.sessionManager.getSessionFile();
	if (!sessionFile) {
		return undefined;
	}
	return dirname(dirname(sessionFile));
}

const SKILL_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;

function assertSkillPath(agentDir: string, name: string): string | undefined {
	if (!name || !SKILL_NAME_PATTERN.test(name) || name === "." || name === "..") {
		return undefined;
	}
	const skillPath = resolve(agentDir, "skills", name, "SKILL.md");
	const root = resolve(agentDir, "skills");
	const rootWithSep = root.endsWith(sep) ? root : `${root}${sep}`;
	if (skillPath !== root && !skillPath.startsWith(rootWithSep)) {
		return undefined;
	}
	return isAbsolute(skillPath) ? skillPath : resolve(skillPath);
}
