# DashScope Embedding Integration Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an explicitly configured Alibaba Cloud DashScope `text-embedding-v4` provider while retaining the private Qwen provider and the host outbound-policy gate.

**Architecture:** Add a separate HTTPS adapter for the exact approved DashScope embeddings endpoint. Bind stored vectors to provider/model/revision/runtime/dimensions and existing encoding recipes; select it only from trusted process configuration and only when `allow_model_outbound` is true. Keep all network calls outside Storage transactions.

**Tech Stack:** TypeScript, Node 24 built-in HTTPS, Vitest, SQLite integration smoke test.

**Spec:** User-authorized DashScope cloud integration; `src/providers/embedding.ts`, `src/providers/qwen-http.ts`, `src/agent/cli.ts`, Storage index binding, and Alibaba Cloud's OpenAI-compatible Embedding API.

## Global Constraints

- Keep the public/frozen domain contracts and Storage Writer protocol unchanged.
- Never log API keys, full prompts, or submitted enterprise text.
- Only connect to the explicitly approved HTTPS DashScope embeddings endpoint; reject redirects.
- Require trusted host `allow_model_outbound=true`; never allow clients or LLM output to select the provider.
- Keep existing local/private `Qwen/Qwen3-Embedding-0.6B` behavior intact.
- Cloud `text-embedding-v4` is a managed service alias; do not claim it proves an immutable weight hash.
- Real smoke tests use only the existing fixed synthetic fixture.

## Review Focus

- Public URL allow-list and redirects: test rejection without network access.
- Cloud response/model/dimension mismatch: test as `MODEL_UNAVAILABLE`.
- Missing API key or partial configuration: fail explicitly before request.
- Outbound policy disabled: no provider calls, even when cloud environment variables exist.
- Model/provider changes: ensure vectors are bound to the model/revision/runtime and cannot be reused across configurations.

---

### Task 1: DashScope Provider

**Files:**
- Modify: `src/providers/embedding.ts`
- Create: `src/providers/dashscope-embedding.ts`
- Test: `tests/providers/dashscope-embedding.test.ts`

**Interfaces:** `DashScopeEmbeddingProvider` implements `EmbeddingProvider`; configuration includes endpoint, model `text-embedding-v4`, revision, runtime, dimensions, and API key.

- [x] Add RED tests for request shape, API key header, response reordering, 1024 dimensions, error/malformed response, endpoint restrictions, and 10-item batch limit.
- [x] Run the focused test and confirm the new-provider failures.
- [x] Implement the minimal HTTPS direct-call adapter with bounded timeout and no redirects.
- [x] Run the focused test and confirm GREEN.

### Task 2: Trusted Runtime Configuration and Smoke Test

**Files:**
- Modify: `src/agent/cli.ts`
- Modify: `tests/providers/qwen-live.test.ts` or create a DashScope-specific live test
- Test: CLI configuration tests

- [x] Add RED tests proving trusted environment configuration selects DashScope only when outbound is allowed, requires all fields and API key, and leaves the private provider path unchanged.
- [x] Run focused tests and confirm RED.
- [x] Wire `QWEN_EMBEDDING_MODEL=text-embedding-v4` and `QWEN_EMBEDDING_API_KEY` through trusted process environment; reject incomplete or unsupported cloud configuration.
- [x] Run focused tests and confirm GREEN; verify disabled outbound never calls the provider.

### Task 3: Documentation and Full Verification

**Files:**
- Modify: `README.md`

- [x] Document PowerShell secret setup, endpoint/model/dimension/runtime values, managed-alias revision limits, outbound consent, and synthetic-only smoke command.
- [x] Run `pnpm install --frozen-lockfile`, `pnpm typecheck`, full `pnpm exec vitest run --maxWorkers=2`, `pnpm build`, `pnpm agent:build`, `git diff --check`, and `git diff --cached --check`.
- [x] Run the explicit synthetic DeepSeek and DashScope smoke after per-user encrypted credentials were configured.

## Verification Record

- Baseline uncontrolled parallel test run: 548 passed, 49 failed from 5-second test timeouts and local socket/SQLite cleanup contention; this matched the documented local parallel-run limitation.
- Focused provider/config/CLI/local-Qwen regression: 49 passed, 1 real Qwen smoke skipped.
- Final controlled full suite: 614 passed, 4 skipped, 0 failed (40 files passed, 4 skipped).
- `pnpm typecheck`, `pnpm build`, `pnpm agent:build`, `git diff --check`, and `git diff --cached --check`: passed.
- User-run real model smoke on 2026-12-02: 4/4 passed (DeepSeek extraction/update/synthesis and DashScope `text-embedding-v4` persistence); these used fixed synthetic fixtures and did not send company data.
- No source changes to frozen domain contracts, `REQUIREMENTS.md`, migrations, or Writer protocol; no dependency or lockfile changes.
- Self-review: no subagent review was requested or used; cloud response alias does not prove immutable model weights, as documented above.

## PR #18 Review Follow-up

- Added explicit trusted host `embedding_provider` selection; DashScope process variables no longer silently override private Qwen configuration. Legacy local configuration without the DashScope model selector remains on the private Provider path; outbound denial constructs no cloud Provider.
- Decoupled the DashScope request alias (`text-embedding-v4`) from the host-defined vector generation `revision`. Existing index bindings make vectors unavailable after generation changes until the existing embedding index rebuild runs.
- Added real SQLite/Storage/Retrieval regression for private-to-cloud and cloud-generation-1-to-generation-2 switches. Controlled vectors confirm re-embedding of Memory and Chunk while Markdown, formal Memory rows and events remain unchanged.
- PowerShell launcher now restores prior process environment and exits with the child test runner's exit code. A simulated `pnpm.cmd` child test checks exit codes 0 and 17 and environment restoration without cloud calls.
- PR #18 review verification: `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm exec vitest run --maxWorkers=2` (619 passed, 4 skipped; 41 files passed, 4 skipped), `pnpm build`, `pnpm agent:build`, and diff checks passed.
