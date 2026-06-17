#!/usr/bin/env node
/**
 * vendor-rebase.mjs — rebase vendored TdaiCore from upstream.
 *
 * Usage:
 *   node scripts/vendor-rebase.mjs --upstream /path/to/TencentDB-Agent-Memory-main --version 0.3.7
 *   node scripts/vendor-rebase.mjs --upstream /path/to/TencentDB-Agent-Memory-main --dry-run
 *
 * What it does:
 *  1. For each .ts file under packages/memory/src/tencent/ (excluding openclaw-stub.ts and README.md),
 *     check if upstream has a corresponding file at the same relative path.
 *  2. If upstream file changed since last vendor:
 *     - Copy upstream content
 *     - Re-apply VENDORED + // @ts-nocheck header
 *     - Report as "modified"
 *  3. If upstream file is new:
 *     - Copy + apply header → "added"
 *  4. If vendored file no longer exists upstream:
 *     - Report as "removed" (do NOT auto-delete; user reviews)
 *  5. Update VENDORED_FROM with new version
 *  6. Print a summary; do not commit (user reviews diff)
 */

import { readFile, writeFile, stat, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = dirname(__dirname); // scripts/.. → project root
const VENDORED_DIR = join(PROJECT_ROOT, "packages/memory/src/tencent");
const VENDORED_FROM_FILE = join(VENDORED_DIR, "VENDORED_FROM");
const STUB_FILES = new Set(["openclaw-stub.ts", "README.md", "VENDORED_FROM"]);

// Parse args
const args = process.argv.slice(2);
function arg(name, fallback) {
	const i = args.indexOf(name);
	return i >= 0 ? args[i + 1] : fallback;
}
const UPSTREAM_DIR = arg("--upstream", "/Users/macmini/workspace/Boost-me依赖/TencentDB-Agent-Memory-main");
const UPSTREAM_SRC = join(UPSTREAM_DIR, "src");
const NEW_VERSION = arg("--version", null);
const DRY_RUN = args.includes("--dry-run");

if (!existsSync(UPSTREAM_SRC)) {
	console.error(`❌ Upstream src not found: ${UPSTREAM_SRC}`);
	console.error("   Pass --upstream /path/to/TencentDB-Agent-Memory-main");
	process.exit(1);
}

const HEADER_LINES = [
	"// @ts-nocheck",
	"// VENDORED FROM @tencentdb-agent-memory/memory-tencentdb" + (NEW_VERSION ? `@${NEW_VERSION}` : "") + " — DO NOT EDIT",
];

/** Recursively walk a directory, yielding all .ts files. */
async function* walk(dir, base = dir) {
	const entries = await readdir(dir, { withFileTypes: true });
	for (const e of entries) {
		const full = join(dir, e.name);
		if (e.isDirectory()) {
			yield* walk(full, base);
		} else if (e.isFile() && e.name.endsWith(".ts")) {
			yield relative(base, full);
		}
	}
}

/** Detect if a file already has the VENDORED header. */
function hasHeader(content) {
	return content.split("\n").slice(0, 2).join("\n").includes("VENDORED FROM");
}

/** Apply VENDORED + // @ts-nocheck header to content, replacing any existing header. */
function applyHeader(content) {
	const lines = content.split("\n");
	// Strip leading lines that are part of an existing VENDORED header
	while (lines.length > 0 && (lines[0].startsWith("// @ts-nocheck") || lines[0].startsWith("// VENDORED FROM"))) {
		lines.shift();
	}
	// Also strip leading blank line after header
	while (lines.length > 0 && lines[0].trim() === "") {
		lines.shift();
	}
	return [...HEADER_LINES, ...lines].join("\n");
}

async function main() {
	const upstreamFiles = new Set();
	for await (const f of walk(UPSTREAM_SRC)) {
		upstreamFiles.add(f);
	}

	const vendoredFiles = new Set();
	for await (const f of walk(VENDORED_DIR)) {
		if (STUB_FILES.has(f)) continue;
		vendoredFiles.add(f);
	}

	const changes = { added: [], modified: [], removed: [], unchanged: [] };

	// Compare each upstream file
	for (const rel of upstreamFiles) {
		const upstreamPath = join(UPSTREAM_SRC, rel);
		const vendoredPath = join(VENDORED_DIR, rel);
		const upstreamContent = await readFile(upstreamPath, "utf8");
		const upstreamContentWithHeader = applyHeader(upstreamContent);

		if (!existsSync(vendoredPath)) {
			changes.added.push(rel);
			if (!DRY_RUN) {
				await writeFile(vendoredPath, upstreamContentWithHeader, "utf8");
				console.log(`+ ${rel}`);
			} else {
				console.log(`+ ${rel}  (would add)`);
			}
		} else {
			const vendoredContent = await readFile(vendoredPath, "utf8");
			// Compare content ignoring headers
			const stripHeader = (s) => s.split("\n").filter((l) => !l.startsWith("// @ts-nocheck") && !l.startsWith("// VENDORED FROM")).join("\n");
			if (stripHeader(upstreamContentWithHeader) === stripHeader(vendoredContent)) {
				changes.unchanged.push(rel);
			} else {
				changes.modified.push(rel);
				if (!DRY_RUN) {
					await writeFile(vendoredPath, upstreamContentWithHeader, "utf8");
					console.log(`M ${rel}`);
				} else {
					console.log(`M ${rel}  (would modify)`);
				}
			}
		}
	}

	// Detect removed files (in vendored but not in upstream)
	for (const rel of vendoredFiles) {
		if (!upstreamFiles.has(rel)) {
			changes.removed.push(rel);
			console.log(`- ${rel}  (manual review required; not auto-deleted)`);
		}
	}

	console.log("");
	console.log("=== Summary ===");
	console.log(`Added:     ${changes.added.length}`);
	console.log(`Modified:  ${changes.modified.length}`);
	console.log(`Removed:   ${changes.removed.length}  (review manually)`);
	console.log(`Unchanged: ${changes.unchanged.length}`);

	if (NEW_VERSION && !DRY_RUN) {
		const fromContent = `@tencentdb-agent-memory/memory-tencentdb@${NEW_VERSION}\nSource: ${UPSTREAM_DIR}/src\nDO NOT EDIT FILES IN THIS DIRECTORY DIRECTLY. REBASE FROM UPSTREAM.\n`;
		await writeFile(VENDORED_FROM_FILE, fromContent, "utf8");
		console.log(`\nUpdated VENDORED_FROM → version ${NEW_VERSION}`);
	}

	if (DRY_RUN) {
		console.log("\n(dry-run: no files were modified)");
	} else if (changes.added.length + changes.modified.length > 0) {
		console.log("\nNext steps:");
		console.log("  1. cd packages/memory && npx vitest --run  (verify tests still pass)");
		console.log("  2. cd packages/memory && npm run build     (verify tsc clean)");
		console.log(`  3. git status                                (review changes)`);
		console.log(`  4. git add packages/memory/src/tencent/`);
		console.log(`  5. git commit -m "chore(memory): rebase vendored TdaiCore to v${NEW_VERSION || "X.Y.Z"}"`);
	}
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
