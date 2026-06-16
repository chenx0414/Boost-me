# @earendil-works/pi-memory

Boost-me native memory package for Pi.

It registers a 22-tool Boost-me memory surface covering `memory_search`, `memory_remember`, `memory_user_fact`, `memory_skill_crystallize`, L0 import/list/get/remove/stats, L1 atom wrappers, L2 graph build/query/status, L3 persona helpers, recent listing, and runtime verification. It injects L0-L3 memory guidance through `before_agent_start` and captures completed Pi turns into L0 on `agent_end` (full messages array serialized as a `<transcript>` block since round 2).

The `boostme-memory` CLI supports `init`, `verify`, `search`, `remember`, `user-fact`, `skill-crystallize`, import/recent/list/get/rm commands, pool1/pool2 commands, persona commands, graph commands, and `help`.

The package pins `@tencentdb-agent-memory/memory-tencentdb@0.3.6` and keeps the runtime boundary compatible with its TdaiCore concepts. The current upstream package exposes the OpenClaw plugin entrypoint but not the host-neutral TdaiCore classes through package exports, so Boost-me uses a local L0-L3 compatibility backend by default and can switch to the Tencent backend when that public facade is available.

### Hardening

Subagent code review (round 2, 2026-06-16) closed path traversal in `importFile` / skill I/O, a silent data-loss path on corrupt store JSON, a `getRuntime` race in concurrent `before_agent_start`, and a few schema/CLI mismatches. Tool handlers validate params via `typebox/value`; the local store uses a per-instance write chain. See `CHANGELOG.md` and `docs/d-reports/2026-06-16-memory-runtime-review.html` for the full list.
