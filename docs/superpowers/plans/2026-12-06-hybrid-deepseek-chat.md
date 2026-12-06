# Hybrid DeepSeek Chat Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep the local JSON showcase visible while routing chat turns through the trusted local Agent host and DeepSeek.

**Architecture:** Compose demo `WorkbenchServices` with only the HTTP adapter's `agent.runAgentTurn`. Pass bounded prior turns through the workbench route into the existing retrieval-backed research workflow. A local PowerShell launcher enables the hybrid mode, configures loopback ports and outbound gate, and starts both processes.

**Tech Stack:** TypeScript, React/Vite, existing Node HTTP Agent host, PowerShell, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-06-hybrid-deepseek-chat-design.md`

## Global Constraints

- The trusted host owns company identity, authorization, Storage root and model outbound policy.
- DeepSeek API keys must not enter browser code, tracked files, logs or tests.
- Demo JSON is display-only and must not become model context.
- Answers cite only evidence returned from the current backend retrieval.
- No real paid-model calls in tests or verification.

## Review Focus

- Demo JSON company IDs not authorized by host: reject before model call; test adapter/route mapping.
- More than eight prior turns: reject or bound deterministically; test route schema and UI adapter.
- History used as evidence or prompt instructions: prompt forbids this; test messages keep evidence in current-turn context.
- Vite port differs from host Origin allowlist: derive both from one trusted local port setting; test port validation.
- Missing key or outbound permission: no provider call; preserve existing host gate tests.

---

### Task 1: Hybrid service composition and bounded history

**Files:**
- Modify: `web/src/main.tsx`, `web/src/App.tsx`, `web/src/services/chat-types.ts`, `web/src/services/http-workbench-services.ts`
- Modify: `src/agent/workbench-workflows.ts`, `src/agent/query-workflow.ts`
- Test: `tests/demo/interaction.test.ts`, `tests/agent/workbench-workflows.test.ts`, `tests/agent/query-workflow.test.ts`, `tests/demo/http-workbench-services.test.ts`, `tests/demo/simulation-chat-services.test.ts`

- [x] Add failing tests proving demo query/data services remain active while chat uses HTTP and carries only up to eight prior turns.
- [x] Extend strict request schemas and the research prompt pipeline to carry history while retaining current retrieval evidence as the only factual context.
- [x] Pass the prior user/assistant turns from the active UI session and compose only `agent.runAgentTurn` from the HTTP adapter when the local hybrid flag is explicit.
- [x] Run focused tests and verify they pass without external API calls.

### Task 2: Safe local launcher

**Files:**
- Modify: `scripts/workbench.mjs`, `src/agent/workbench-host.ts`, `vite.config.ts`
- Create locally (ignored): `.local-sim-data/start-workbench.ps1`
- Test: `tests/agent/workbench-host-config.test.ts`, `tests/demo/vite-isolation.test.ts`

- [x] Add tests for configured web/API ports and exact allowed Origin.
- [x] Allow the launcher to pass a validated local web port to the host and Vite proxy.
- [x] Create an ASCII-only local PowerShell script with a key placeholder, trusted config validation, outbound opt-in, `deepseek-flash`, and hybrid mode flag.
- [x] Verify script syntax and process configuration without starting a paid model request.

### Task 3: Verification and handoff

- [x] Run `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm build:demo`, `pnpm agent:build`, and `git diff --check` when resource limits permit.
- [x] Confirm user JSON and local key/config remain ignored and uncommitted.
- [x] Report engineering checks separately from real-model smoke/business acceptance; push the feature branch and open a develop PR per the project workflow, without merging.
