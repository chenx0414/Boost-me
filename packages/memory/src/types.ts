export type MemoryLayer = "L0" | "L1" | "L2" | "L3";
export type MemorySearchScope = "knowledge" | "scenario" | "all" | "L1" | "L2";

export interface MemoryRuntimeContext {
	userId: string;
	sessionId: string;
	sessionKey: string;
	workspaceDir: string;
	dataDir: string;
}

export interface MemoryRecord {
	id: string;
	layer: MemoryLayer;
	content: string;
	tags: string[];
	sessionKey: string;
	createdAt: number;
	metadata: Record<string, string>;
}

export interface MemorySearchParams {
	query: string;
	scope?: MemorySearchScope;
	limit?: number;
}

export interface MemorySearchResult {
	text: string;
	total: number;
	results: MemoryRecord[];
	strategy: "local" | "tencent";
}

export interface MemoryRecallResult {
	prependContext?: string;
	appendSystemContext?: string;
}

export interface MemoryCaptureTurn {
	userText: string;
	assistantText: string;
	messages: unknown[];
	sessionKey: string;
	sessionId?: string;
	startedAt?: number;
}

export interface MemoryCaptureResult {
	l0RecordedCount: number;
	schedulerNotified: boolean;
	l0VectorsWritten: number;
}

export interface MemoryRuntime {
	initialize(): Promise<void>;
	destroy(): Promise<void>;
	recallForPrompt(userText: string, context: MemoryRuntimeContext): Promise<MemoryRecallResult>;
	captureTurn(turn: MemoryCaptureTurn): Promise<MemoryCaptureResult>;
	search(params: MemorySearchParams): Promise<MemorySearchResult>;
	remember(content: string, tags?: string[], layer?: Exclude<MemoryLayer, "L0">): Promise<MemoryRecord>;
	importText(content: string, metadata?: Record<string, string>): Promise<MemoryRecord>;
	importFile(filePath: string): Promise<MemoryRecord>;
	list(layer?: MemoryLayer): Promise<MemoryRecord[]>;
	get(id: string): Promise<MemoryRecord | undefined>;
	remove(id: string): Promise<boolean>;
	verify(): Promise<MemoryVerifyResult>;
}

export interface MemoryVerifyResult {
	ok: boolean;
	backend: "local" | "tencent";
	dataDir: string;
	layers: Record<MemoryLayer, number>;
	warnings: string[];
}

export interface MemoryRuntimeFactory {
	create(context: MemoryRuntimeContext): MemoryRuntime;
}
