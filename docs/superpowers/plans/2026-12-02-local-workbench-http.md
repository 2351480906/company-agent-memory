# Local Workbench HTTP Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Connect the PR #17 React workbench to trusted local Agent/Storage capabilities through a loopback-only HTTP service.

**Architecture:** A standalone Node HTTP host owns trusted configuration, AuthContext, AgentRuntime, Provider construction and operation lifecycle. Vite proxies same-origin `/api` calls to it. A browser `WorkbenchServices` adapter maps frontend DTOs to validated backend routes; unsupported writes and non-backed UI features remain disabled.

**Tech Stack:** TypeScript, Node.js 24 built-in HTTP, Vite 8 proxy, existing AgentRuntime/Storage/Provider adapters, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-02-local-workbench-http-design.md`

## Global Constraints

- Bind only to `127.0.0.1`; no wildcard CORS, arbitrary host binding, SQL, or arbitrary path API.
- Trusted host config supplies AuthContext, managed companies, Storage root, Provider selection, and outbound permission; browser fields cannot override them.
- Model outbound defaults to false; chat and cloud Embedding require trusted explicit configuration and existing provider guards.
- All formal memory publication must use AgentRuntime/Storage Writer; no HTTP handler writes files or SQL directly.
- Human edit/verification and durable browser sessions are disabled in this first integration.
- No new dependencies unless required and documented; never make real paid-model calls in tests.
- Keep existing Demo services available and report `PARTIAL`/errors without converting them to success or no-match.

## Review Focus

- Cross-site requests to loopback must fail before body parsing or storage access — Task 1 HTTP security tests.
- Missing, expired, or guessed session tokens must fail before business service invocation — Task 1 auth tests.
- Browser-supplied subject/company/capabilities/actor/provider must not widen trusted authority — Task 2 authorization tests.
- Model outbound disabled or provider absent must make zero network calls — Task 2 provider-gate tests.
- Cancellation, historical cutoff and partial result semantics must survive adapter mapping — Task 3 adapter and workflow tests.

---

### Task 1: Local HTTP host and security gate

**Files:**
- Create: `src/agent/http-server.ts`
- Create: `src/agent/http-security.ts`
- Create: `tests/agent/http-security.test.ts`
- Create: `tests/agent/http-server.test.ts`

**Interfaces:**
- Produce `createWorkbenchHttpServer(options: WorkbenchHttpServerOptions): Promise<WorkbenchHttpServer>`; the returned handle exposes `origin`, `close(): Promise<void>`, and an in-memory session token for the trusted launcher only.
- Produce `WorkbenchHttpServerOptions` with trusted `AgentRuntime`, exact Vite origin, and configured request body limits. Generate a 256-bit token on start; expire it on close.
- Routes require exact allowed Host/Origin and `Authorization: Bearer <token>` except same-origin token bootstrap; no CORS headers.
- Mount implementation from `src/agent/workbench-host.ts`; do not create a broad Agent barrel export.

- [x] Write failing tests for rejected wrong Host/Origin/null Origin, missing/bad token, non-JSON mutation, malformed JSON, and oversized JSON; assert runtime is untouched.
- [x] Run `pnpm exec vitest run tests/agent/http-security.test.ts tests/agent/http-server.test.ts`; confirm failures.
- [x] Implement loopback-only HTTP server, token bootstrap, bounded JSON parsing, generic safe error mapping, and graceful close.
- [x] Re-run focused tests; confirm rejected requests do not call runtime and valid token bootstrap is same-origin only.

### Task 2: Trusted host configuration and Agent workflow routes

**Files:**
- Create: `src/agent/workbench-workflows.ts`
- Create: `tests/agent/workbench-workflows.test.ts`
- Modify: `src/agent/http-server.ts`
- Modify: `src/agent/cli.ts` or create `src/agent/workbench-host.ts` as a dedicated launcher
- Modify: `package.json`, `tsconfig.agent-cli.json`

**Interfaces:**
- Produce `openWorkbenchHost(configPath: string): Promise<WorkbenchHost>`; config path must be absolute and config is strict-parsed from trusted file.
- Host config reuses the CLI's trusted root/auth/provider/managed-company fields; `allow_model_outbound` defaults false if omitted for the workbench host.
- Routes derive company authority only from server-side AuthContext and managed-company mapping. Accept body fields only after per-route Zod parsing.
- Implement Agent routes for research turn, profile, synthesis, memory inspection/source resolution, and supported document ingestion; call AgentRuntime only.
- Generate request/operation/session IDs on the host. `researchSession` is used only when trusted capabilities permit write; otherwise use `ask`. No durable chat persistence.
- Register `POST /api/agent/turn`, `GET /api/companies`, `GET /api/companies/:companyId/cards`, `GET /api/companies/:companyId/profile`, `POST /api/companies/:companyId/synthesis`, `POST /api/companies/:companyId/search`, `GET /api/companies/:companyId/memories/:memoryId`, `POST /api/companies/:companyId/sources/resolve`, and `POST /api/companies/:companyId/documents`.

- [x] Add workflow tests for authorized and unauthorized company, `as_of`, read capability, and allow_model_outbound=false with zero provider calls.
- [x] Run focused workflow tests; confirm new routes fail before implementation.
- [x] Implement trusted config loading and explicit Provider construction using current provider factories; keep model calls blocked by default.
- [x] Run focused tests plus `pnpm typecheck` and `pnpm agent:build`.

### Task 3: Workbench read model and projection routes

**Files:**
- Modify: `src/agent/workbench-workflows.ts`
- Create: `tests/agent/workbench-read-integration.test.ts`
- Modify: `src/agent/runtime.ts` only if a necessary authorized read operation is absent; otherwise keep projection in Agent workflow layer

**Interfaces:**
- Routes provide company list/cards, profile/synthesis, focused search, memory versions, source resolution and profile Markdown using frontend `memory-client.ts` DTOs.
- Register `GET /api/companies/:companyId/events` and `GET /api/companies/:companyId/sources` only through narrow authorized Agent/Storage read methods; if those methods cannot safely support the current UI DTOs, gate the corresponding UI surface instead of querying SQL/files in the HTTP handler.
- Any company/event/source listing absent from current AgentRuntime must be added as a narrow authorized read workflow inside Agent/Storage ownership; HTTP controllers may not query SQLite or walk the filesystem.
- Every read takes company and `as_of` from validated input, then applies trusted company authorization before retrieving content.
- Unavailable capabilities return a typed non-success `ServiceResult`; no demo records in production response.

- [x] Add real temporary SQLite/Markdown integration tests for authorized profile reads and outbound-disabled behavior.
- [x] Run the new integration tests; confirm failures.
- [x] Implement available AgentRuntime-backed read routes while keeping UI projections without safe read APIs unsupported.
- [x] Run tests and inspect SQL/filesystem access to confirm it remains behind Storage/Agent boundaries.

**Scope ruling:** This iteration does not implement company cards, event/source directory listings, or full profile/synthesis frontend DTO projection because current trusted read APIs do not provide those shapes. Their UI service methods return non-success; the Memory Library entry is disabled in this adapter. The HTTP host has narrow AgentRuntime-backed profile/synthesis/inspect/source-resolution routes, but the browser adapter does not yet expose the profile/synthesis views. Document ingestion and attachments remain unsupported.

### Task 4: Browser HTTP adapter and Vite proxy

**Files:**
- Create: `web/src/services/http-workbench-services.ts`
- Modify: `web/src/main.tsx`
- Modify: `vite.config.ts`
- Create: `tests/demo/http-workbench-services.test.ts`

**Interfaces:**
- Produce `createHttpWorkbenchServices(options?: { fetch?: typeof fetch }): WorkbenchServices` with `mode: 'production'`.
- Map each `MemoryQueryService` and `AgentConversationService` method to same-origin `/api`; pass AbortSignal; parse and validate response envelopes.
- For frontend mutation methods not backed by an approved human workflow, return a consistent disabled/non-success service result; UI must not show a successful edit/verification.
- `createPresetSessions` returns an empty list; progress stages remain generic until backend supplies real stage events.
- `main.tsx` selects HTTP services only when `VITE_WORKBENCH_MODE=local`; default stays Demo. Vite proxies `/api` to `http://127.0.0.1:4318`.

- [x] Add adapter tests for citations/status preservation, same-origin token acquisition, explicit filters, and unsupported mutations.
- [x] Run adapter tests; confirm failures.
- [x] Implement adapter and Vite proxy to the loopback API origin; keep Demo services as the default unless explicit production workbench mode is selected.
- [x] Run `pnpm typecheck` and focused frontend tests.

### Task 5: Workbench launcher, UI capability gating, and end-to-end verification

**Files:**
- Modify: `package.json`
- Modify: `README.md`
- Modify: frontend UI components identified by `rg "editMemoryVersion|confirmMemoryVerification|listMemoryEvents|listSources|resolveAnchor" web/src`
- Create: `scripts/workbench.mjs`
- Create: `tests/integration/workbench-http.test.ts`

- [x] Add UI tests verifying unsupported edit/verification behavior and that the unavailable Memory Library entry is disabled.
- [x] Add an end-to-end local HTTP test using temporary Storage, fake Provider boundary, Vite-independent HTTP server and HTTP adapter; cover company list, search, session/origin checks, and outbound-disabled behavior.
- [x] Implement the UI capability gating and launcher. `scripts/workbench.mjs` starts the compiled host and Vite with `VITE_WORKBENCH_MODE=local`, detects either child exiting, and terminates both; tokens never enter URL/logs.
- [x] Document trusted host config, loopback-only usage, default outbound denial and explicit Provider enabling.
- [x] Run `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm test --maxWorkers=2`, `pnpm build`, `pnpm agent:build`, and `git diff --check`; real model smoke was not run.

## Review Checklist

- Confirm no browser-controlled auth/provider/storage path reaches AgentRuntime.
- Confirm no test fake provider is on a production route and no HTTP code writes SQLite/Markdown directly.
- Confirm demo mode remains explicit and production mode cannot silently fall back to demo data.
- Confirm package scripts and launcher do not change the default model outbound policy.
