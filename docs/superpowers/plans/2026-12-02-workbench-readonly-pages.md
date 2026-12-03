# Workbench Real Backend Read-Only Pages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Connect the real local Agent/Storage backend to the workbench's read-only company library pages without demo-data substitution or formal Memory writes.

**Architecture:** Add Storage-owned, authorized and serialized read methods for published company event history and source catalog; expose them through AgentRuntime and loopback-only workbench HTTP routes. Map validated backend data into read-only frontend services and render the backend's real Profile/Synthesis content and provenance.

**Tech Stack:** TypeScript, Node 24 `node:sqlite`, Zod, Vite/React, Vitest, existing AgentRuntime/Storage/HTTP adapters.

**Spec:** `docs/superpowers/specs/2026-12-02-workbench-readonly-pages-design.md`

## Global Constraints

- Markdown/YAML remains authoritative; SQLite is metadata/history/index only.
- Every read is company-scoped and authorized by trusted AuthContext; HTTP never reads SQLite or arbitrary paths.
- Storage reads recover before reading, run through its existing serialized gate, and verify authoritative snapshots/source files.
- Do not modify frozen 1.3.0 public contracts, topic/status dictionaries, Writer protocol, or database migrations.
- No formal Memory writes, ingestion, PDF upload, persistent chat, or model calls are introduced.
- Production workbench must not import or call demo fixtures/builders to fill missing backend data.
- Preserve PARTIAL/NO_MATCH/error states and `as_of` cutoff semantics end to end.

## Review Focus

- A history read must not include an event later than `as_of` or expose the current head through a historical response.
- A company-scoped read must reject another company's IDs even when a valid global ID is supplied.
- An unavailable/corrupt authoritative Markdown/source file must surface a partial/error result, not silently fall back to SQLite projections.
- Duplicate, invalid, or mismatched source refs and versions must fail closed at the HTTP adapter boundary.
- Production mode must leave mutation, attachment, PDF, and persistent-session paths unavailable.

---

### Task 1: Storage-owned company history and source catalog reads

**Files:**
- Modify: `src/storage/memory-store.ts`
- Modify: `src/storage/source-store.ts`
- Create: `tests/storage/workbench-reads.test.ts`

**Interfaces:**
- Add internal read helpers only; do not add or alter `MemoryStorage` frozen port schemas.
- Event/history output must be built from published event chains validated by `MemoryPersistence.chain/current`.
- Source listing must use existing verified document/context readers and return only company-owned sources visible at the requested cutoff.

- [x] Write failing storage tests for non-empty event history, source catalog, cross-company denial, `as_of` filtering, and corrupted-authority rejection.
- [x] Run the focused test and confirm it fails because the internal list operations do not exist.
- [x] Implement the smallest Storage-internal methods through the existing `invoke` read gate; apply recovery, serialization, and authoritative verification.
- [x] Run focused tests and confirm pass.

### Task 2: AgentRuntime and workbench HTTP read views

**Files:**
- Modify: `src/agent/runtime.ts`
- Modify: `src/agent/workbench-workflows.ts`
- Modify: `src/agent/http-server.ts` only if an existing route/security helper needs a narrowly scoped addition
- Modify: `tests/agent/workbench-workflows.test.ts`
- Modify: `tests/integration/workbench-http.test.ts`

**Interfaces:**
- Add company-scoped `GET /api/companies/:id/events?as_of=` and `GET /api/companies/:id/sources?as_of=` using strict query/response schemas.
- Use existing `/profile`, `/synthesis`, `/memories/:id`, and `/sources/resolve` routes for formal data; do not access Storage directly from handlers.
- Any UI-specific aggregation stays private to the Workbench HTTP boundary and retains source Memory ID/version bindings.

- [x] Add failing HTTP integration tests using real AgentRuntime + Storage for current/historical events and sources, including unauthorized company isolation.
- [x] Confirm tests fail for missing list routes.
- [x] Add Runtime wrappers and route mapping that preserve statuses, errors, and cutoff identity.
- [x] Run focused workflow and integration tests.

### Task 3: Production frontend read adapter and library rendering

**Files:**
- Modify: `web/src/services/http-workbench-services.ts`
- Create or modify: a focused Workbench wire-view mapper/schema under `web/src/services/`
- Modify: `web/src/components/MemoryLibraryWorkspace.tsx` and related view components only where needed to render real Profile/Synthesis outputs
- Modify: `web/src/App.tsx` only to enable supported read-only library views and existing markdown export
- Modify: `tests/demo/http-workbench-services.test.ts`
- Modify: `tests/demo/workbench-capability-gating.test.ts`

**Interfaces:**
- Implement `listCompanyCardSummaries`, `getCompanyProfile`, `getCompanySynthesis`, `listMemoryEvents`, `listSources`, `getMemoryRecord`, `resolveAnchor`, and `buildProfileMarkdown` from validated real HTTP responses.
- Keep mutation methods unsupported; production remains read-only with attachments disabled.
- Never substitute `DemoMemoryClient` or `synthesis-builder` output in local mode.

- [x] Add adapter regressions for profile/synthesis, memory detail/version, sources, company isolation, and model-call gating.
- [x] Verify red for missing profile adapter behavior.
- [x] Implement strict wire validation and faithful mapping/rendering; keep real Profile/Synthesis body and exact source references visible.
- [x] Run focused adapter and capability-gating tests.

### Task 4: End-to-end local workbench acceptance

**Files:**
- Modify: `tests/integration/workbench-vite-proxy.test.ts` if browser-proxy semantics need new read-route coverage
- Modify: `README.md`

- [x] Extend Vite proxy integration coverage for the new same-origin event/source reads; real non-empty Storage coverage uses AgentRuntime + HTTP integration without a real model provider.
- [x] Verify current/historical profile and event cutoffs, source resolution, unauthorized denial, and no attachment/PDF paths.
- [x] Document the connected read-only pages and retained limitations.
- [x] Run project typecheck, tests, builds, and CRLF-aware diff check; full suite passed with two workers after default parallel run hit host timeouts.
