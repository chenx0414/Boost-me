/**
 * Read / write the Feishu bot config (~/.pi/agent/feishu.json).
 *
 * This is a verbatim port from the boost-me pre-rebuild repo
 * (packages/coding-agent/src/feishu-config.ts). The shape is
 * unchanged so the Electron desktop shell can edit the same file.
 *
 * The config holds the Feishu app credentials and optional routing
 * metadata (mainChatId, allowWriteChatIds, writerDirs). For this MVP
 * only appId / appSecret / mainChatId are used at runtime; the other
 * fields are persisted when set but not interpreted by the chat bot
 * yet (writer-permission logic is intentionally out of scope).
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { getFeishuConfigPath } from "./config.ts";

export interface FeishuConfig {
	appId: string;
	appSecret: string;
	mainChatId?: string;
	allowWriteChatIds?: string[];
	writerDirs?: string[];
}

export function readFeishuConfig(): FeishuConfig | undefined {
	const path = getFeishuConfigPath();
	if (!existsSync(path)) return undefined;

	try {
		const content = readFileSync(path, "utf-8");
		const parsed = JSON.parse(content) as unknown;
		if (
			typeof parsed === "object" &&
			parsed !== null &&
			"appId" in parsed &&
			"appSecret" in parsed &&
			typeof (parsed as Record<string, unknown>).appId === "string" &&
			typeof (parsed as Record<string, unknown>).appSecret === "string"
		) {
			return normalizeFeishuConfig(parsed as FeishuConfig);
		}
	} catch {
		// Ignore parse errors
	}
	return undefined;
}

function normalizeFeishuConfig(raw: FeishuConfig): FeishuConfig {
	const allowWriteChatIds = Array.isArray(raw.allowWriteChatIds) ? raw.allowWriteChatIds : undefined;
	const writerDirs = Array.isArray(raw.writerDirs) ? raw.writerDirs : undefined;
	return {
		...raw,
		allowWriteChatIds: allowWriteChatIds?.filter((v): v is string => typeof v === "string" && v.length > 0),
		writerDirs: writerDirs?.filter((v): v is string => typeof v === "string" && v.length > 0),
	};
}

export function writeFeishuConfig(config: FeishuConfig): void {
	writeFileSync(getFeishuConfigPath(), `${JSON.stringify(config, null, 2)}\n`, "utf-8");
}
