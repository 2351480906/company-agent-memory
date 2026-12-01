# Profile / Synthesis Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close PR #12's three P1 and two P2 findings without changing frozen public contracts, formal Memory storage, Retrieval semantics, or Agent behavior.

**Architecture:** Add one Profile-internal retrieval-integrity boundary that validates complete-scope envelopes and classifies source coverage before either derived view consumes hits. Add one shared deterministic coverage analyzer for all 41 topics and independent verification/tracking/risk limitations. Keep paragraph citation validation in the existing Synthesis raw-schema/prompt/adapter boundary and enforce the complete UTF-8 model-input budget in `DefaultCompanyProfile` immediately before every provider call.

**Tech Stack:** TypeScript 5.9, Zod 4, Vitest 4, Node.js 24 `node:sqlite`, existing SourceStorage/RetrievalService/ChatCompletionProvider.

**Spec:** `REQUIREMENTS.md` §8–9 and T17–T21; GitHub review `PR #12 issuecomment-7296820530`; user-supplied PR #12专项整改 specification dated 2026-12-01.

## Global Constraints

- Base final branch on `origin/develop` `cfd0890b9791af25afa77dcf82d215a001cc5f7d`; the current local tree is content-identical but must be reparented after network fetch succeeds and before any delivery.
- Do not modify `src/domain`, `REQUIREMENTS.md`, D01–D13, migrations 001–008, Writer protocol, Agent, or unrelated modules.
- Profile remains deterministic and model-free; Synthesis remains derived and strictly zero-write.
- Do not introduce formal claims, atomized facts, new Memory types, database migrations, external services, or dependencies.
- Use controlled Chat/Embedding providers only; leave all live-model smoke tests skipped.
- For every production change, capture the expected RED failure before implementing the minimal GREEN fix.

## Review Focus

- A PARTIAL complete-scope envelope may report fewer hits than `candidate_count`, but never more hits, duplicate identities, inactive hits, future publication timestamps, or inconsistent history.
- Shared SourceRefs are legal across multiple Memories; duplicate evidence rows, unrelated evidence, cross-company evidence, and evidence available after `as_of` are not.
- A Profile may display a formal Memory whose source is temporarily unavailable only with explicit per-Memory traceability limitation and PARTIAL status; Synthesis must exclude it before model invocation.
- Deterministic gaps and unresolved-risk qualifications come from the full legal retrieval scope, not from only the Memories selected by the model.
- Retry feedback counts toward the same full-input byte budget and may never reflect untrusted model text.

---

### Task 1: Correct fixtures and validate complete-scope/history envelopes (P1-01)

**Files:**
- Create: `src/profile/retrieval-integrity.ts`
- Create: `tests/profile/hardening.test.ts`
- Modify: `src/profile/service.ts`
- Modify: `tests/profile/profile.test.ts`

**Interfaces:**
- Produces: `assessProfileRetrieval(result: Extract<RetrievalResult, { status: 'OK' | 'PARTIAL' | 'NO_MATCH' }>, companyId: string, asOf: string | null): ProfileRetrievalAssessment`.
- Produces: `ProfileRetrievalIntegrityError` carrying the fixed public error code `INCONSISTENT_STORAGE` and a non-sensitive diagnostic.
- `ProfileRetrievalAssessment` contains the validated hits, complete evidence assessment populated in Task 2, and deterministic limitation strings; it never mutates the RetrievalResult.

- [ ] **Step 1: Correct existing successful fixtures to include complete legal evidence**

Add a literal `makeEvidence(ref, companyId, availableAt)` helper in `tests/profile/profile.test.ts`; update the existing OK fixtures around the reviewed L283/L423/L482/L536/L759/L855 locations. Split the invalidated-PARTIAL test into an invalid-envelope rejection and a legal PARTIAL active-hit case. Change the all-evidence-missing Synthesis expectation to ERROR with zero provider calls.

- [ ] **Step 2: Write failing envelope tests**

In `tests/profile/hardening.test.ts`, add table-driven service tests for: OK `candidate_count` mismatch; PARTIAL `candidate_count < hits.length`; inactive hit; hit `updated_at > as_of`; cross-company, future, duplicate, missing, or hit-inconsistent history; and a valid historical envelope. Assert invalid cases return ERROR/`INCONSISTENT_STORAGE` and the Chat provider receives zero calls.

- [ ] **Step 3: Run the RED tests**

Run: `pnpm exec vitest run tests/profile/hardening.test.ts tests/profile/profile.test.ts --maxWorkers=2`

Expected: reviewed counterexamples fail because current code accepts or silently filters them; pre-existing successful fixtures become meaningful once evidence is supplied.

- [ ] **Step 4: Implement minimal complete-scope validation**

In `retrieval-integrity.ts`, enforce for Profile/Synthesis only:

- OK: `candidate_count === unique hits.length`.
- PARTIAL: `candidate_count >= unique hits.length`.
- NO_MATCH: empty arrays and `candidate_count === 0`.
- Every hit is company-bound, identity-unique, active, and not published after `as_of`.
- Current requests contain no history; historical requests contain exactly one snapshot matching each hit identity/version/content/body/publication and no extra/duplicate/cross-company/future snapshots.

Call the helper from `fetchAuthorizedMemories`; map typed integrity failures to ERROR/`INCONSISTENT_STORAGE` without invoking the model.

- [ ] **Step 5: Run GREEN tests and commit the task**

Run the Task 1 command and `pnpm typecheck`.

Commit: `fix(profile): validate complete retrieval envelopes`

### Task 2: Enforce source-evidence coverage before derived-view consumption (P1-02)

**Files:**
- Modify: `src/profile/retrieval-integrity.ts`
- Modify: `src/profile/service.ts`
- Modify: `src/profile/profile-renderer.ts`
- Modify: `tests/profile/hardening.test.ts`
- Modify: `tests/profile/profile.test.ts`
- Modify: `tests/profile/storage-integration.test.ts`

**Interfaces:**
- Extends `ProfileRetrievalAssessment` with `fullyTraceableHits`, `untraceableHitKeys`, and `traceabilityGaps`.
- Extends `renderCompanyProfile(...)` with a Profile-internal set/list identifying untraceable Memory versions; public result types remain unchanged.

- [ ] **Step 1: Write failing source-envelope and coverage tests**

Cover document and Context full identity keys, duplicate evidence, unrelated evidence, cross-company evidence, future `available_at`, legitimate shared SourceRef, OK missing evidence, PARTIAL partially available, and PARTIAL entirely unavailable. Assert:

- invalid evidence envelopes return ERROR/`INCONSISTENT_STORAGE`;
- OK incomplete coverage returns ERROR;
- legal PARTIAL Profile retains active formal body, marks each incomplete Memory as untraceable, and remains PARTIAL;
- legal PARTIAL Synthesis sends only fully traceable hits and limitations to the prompt;
- zero fully traceable Synthesis hits returns ERROR and zero model calls.

- [ ] **Step 2: Capture RED output**

Run: `pnpm exec vitest run tests/profile/hardening.test.ts tests/profile/storage-integration.test.ts --maxWorkers=2`

Expected: current service forwards all PARTIAL hits to the provider and accepts malformed evidence envelopes.

- [ ] **Step 3: Implement canonical evidence coverage**

Use the existing SourceRef discriminant fields to build a complete canonical key. Validate evidence uniqueness, relevance to at least one hit, company, and historical availability. Compute each hit's coverage independently while allowing multiple hits to share the same evidence row.

For Profile, pass traceability gaps to the renderer and annotate affected Memory sections without altering formal status. For Synthesis, pass only `fullyTraceableHits` to Prompt/Adapter and include trusted traceability limitations before the model call.

- [ ] **Step 4: Add a real Storage/Retrieval fault integration test**

Use real temporary SQLite/Markdown/SourceStorage/RetrievalService and a deliberately isolated source-availability fault. Assert authoritative corruption remains ERROR, ordinary missing evidence remains PARTIAL, model input excludes unsafe Memory, and Memory/MemoryEvent counts plus formal state fields are unchanged.

- [ ] **Step 5: Run GREEN tests and commit the task**

Run Task 2 tests plus `pnpm exec vitest run tests/retrieval/ --maxWorkers=2`.

Commit: `fix(profile): require traceable synthesis evidence`

### Task 3: Share deterministic 41-topic coverage and state limitations (P2-01)

**Files:**
- Create: `src/profile/coverage-analysis.ts`
- Modify: `src/profile/profile-renderer.ts`
- Modify: `src/profile/synthesis-adapter.ts`
- Modify: `src/profile/service.ts`
- Modify: `src/profile/index.ts`
- Modify: `tests/profile/hardening.test.ts`
- Modify: `tests/profile/profile.test.ts`

**Interfaces:**
- Produces: `analyzeDerivedCoverage(hits: readonly MemoryHit[], untraceableHitKeys?: ReadonlySet<string>): DerivedCoverageAnalysis`.
- `DerivedCoverageAnalysis` contains P0 gaps, grouped non-P0 gaps across all 41 topics, verification limitations, source limitations, and current unresolved risk/tracking diagnostics.

- [ ] **Step 1: Write failing deterministic coverage tests**

Use literal fixtures for: only all 12 P0 topics; empty major-event/tracking/review categories; one missing non-P0 topic; disputed/pending/unverified Memories; identified and under_review risks omitted by model; resolved risk; not_substantiated risk; and complete 41-topic coverage. Assert “no gaps/no unresolved risk” is never emitted from incomplete or limited inputs.

- [ ] **Step 2: Capture RED output**

Run: `pnpm exec vitest run tests/profile/hardening.test.ts tests/profile/profile.test.ts --maxWorkers=2`

Expected: current Profile reports core coverage as complete after 12 P0 topics and current Synthesis trusts empty model gaps/risks.

- [ ] **Step 3: Implement the shared analyzer**

Iterate frozen `categoryTopics` in taxonomy order. Keep P0 gaps prominent and group the other 29 missing topics by category. Independently add limitations for disputed/pending/unverified, source-unavailable, identified/under_review, and unresolved tracking states. Exclude resolved from current unresolved risk; describe not_substantiated as a recorded assessment, not proof that risk does not exist.

- [ ] **Step 4: Merge deterministic output into both views**

Profile renders all deterministic gaps/limitations. Synthesis merges them with model gaps and renders deterministic unresolved-risk notices even when the model returns empty risk arrays. Only fully legal retrieval hits contribute factual authority; untraceable hits contribute limitation diagnostics only.

- [ ] **Step 5: Run GREEN tests and commit the task**

Run Task 3 tests and `pnpm typecheck`.

Commit: `fix(profile): derive complete coverage limitations`

### Task 4: Bind every Synthesis passage to trusted request citations (P1-03)

**Files:**
- Modify: `src/profile/synthesis-raw-schema.ts`
- Modify: `src/profile/synthesis-prompt-builder.ts`
- Modify: `src/profile/synthesis-adapter.ts`
- Modify: `prompts/synthesis_v1.0.md`
- Modify: `tests/profile/profile.test.ts`
- Modify: `tests/profile/hardening.test.ts`

**Interfaces:**
- Produces internal `RawSynthesisPassage = { kind: 'fact' | 'inference' | 'gap' | 'recommendation'; text: string; citation_keys: string[] }`.
- Produces deterministic per-request citation keys mapped to exact `(memory_id, version, memory_category, topic_key)` tuples.
- Keeps frozen `CompanySynthesisResult`, `source_memories`, and formal Memory contracts unchanged.

- [ ] **Step 1: Write failing citation-binding tests**

Cover every free-text location: `as_of_info`, `overall_stance`, clues, highlights, risks, gaps, and follow-up. Assert rejection for unknown keys, fabricated IDs embedded in text, wrong versions, tuple/key mismatch, cited list/body mismatch, uncited fact/inference, future historical citation, and untrusted formal-state wording. Add a normal multi-topic result with fact/inference citations and citation-optional pure gap/recommendation passages.

- [ ] **Step 2: Capture RED output**

Run: `pnpm exec vitest run tests/profile/profile.test.ts tests/profile/hardening.test.ts --maxWorkers=2`

Expected: the current raw string schema accepts fabricated or uncited facts because only the final tuple list is validated.

- [ ] **Step 3: Implement the internal passage schema and prompt contract**

Replace internal free strings with passage objects. Require non-empty citation keys for fact/inference; allow empty keys only for pure gap/recommendation. The trusted prompt manifest assigns keys; the model cannot define mappings. Keep the existing four-field cited-memory whitelist and require it to equal the union of passage mappings.

- [ ] **Step 4: Validate and render trusted citations**

Reject citation-like markers or `memory_id@version` tokens supplied inside untrusted passage text; render exact Memory/version citations from the trusted key map. Render verification/risk/tracking qualifications from trusted metadata, never model-provided state. Sanitized retry feedback names only violated fields/rules and never echoes raw model content.

- [ ] **Step 5: Run GREEN tests and commit the task**

Run Task 4 tests and `pnpm typecheck`.

Commit: `fix(profile): bind synthesis passages to memories`

### Task 5: Enforce trusted total-input and retry budgets (P2-02)

**Files:**
- Modify: `src/profile/service.ts`
- Modify: `tests/profile/hardening.test.ts`
- Modify: `tests/profile/profile.test.ts`

**Interfaces:**
- Extends `CompanyProfileServiceOptions` with `maxSynthesisInputBytes?: number`.
- Defaults: `maxRetries = 1`, hard maximum `2`; default input budget `64_000` UTF-8 bytes, hard maximum `256_000` bytes.
- Full input size is `Buffer.byteLength(JSON.stringify(messages), 'utf8')`; it is a byte bound, never reported as token usage.

- [ ] **Step 1: Write failing budget and attempt-limit tests**

Cover invalid constructor limits, a long question, many Memories, retry feedback that pushes the next attempt over budget, exactly-at-boundary input, and a retryable provider that never succeeds. Assert no silent truncation, ERROR before an over-budget call, and at most three total attempts.

- [ ] **Step 2: Capture RED output**

Run: `pnpm exec vitest run tests/profile/hardening.test.ts tests/profile/profile.test.ts --maxWorkers=2`

Expected: current constructor accepts unbounded retries and current service sends oversized messages.

- [ ] **Step 3: Implement minimal trusted limits**

Validate options in the constructor. Build complete system/user messages on every attempt, include retry feedback, measure the exact serialized messages, and return ERROR/`SOURCE_UNAVAILABLE` before provider invocation when the trusted budget cannot preserve the complete safe scope.

- [ ] **Step 4: Run GREEN tests and commit the task**

Run Task 5 tests and `pnpm typecheck`.

Commit: `fix(profile): bound synthesis model input`

### Task 6: Real integration invariants, documentation, and full delivery verification

**Files:**
- Modify: `tests/profile/storage-integration.test.ts`
- Modify: `README.md`
- Modify: `docs/superpowers/plans/2026-12-01-profile-hardening.md` only to mark completed steps if desired

**Interfaces:**
- No new production interface; verifies Tasks 1–5 together through `DefaultCompanyProfile` with real Storage/Retrieval/Writer state.

- [ ] **Step 1: Add the final real integration scenario**

Seed multiple categories, histories, statuses, and sources through the real Writer. Exercise current and historical Profile/Synthesis, one partially unavailable source, deterministic 41-topic gaps, passage citations, and budget rejection. Snapshot before/after Memory/Event counts, versions, verification/risk/tracking/lifecycle, and formal Markdown hashes.

- [ ] **Step 2: Verify strict zero formal mutation**

Assert all before/after values are identical and no `company_synthesis` formal Memory/event exists. Note that existing Storage read recovery remains possible and is not represented as an absolute no-filesystem-write guarantee.

- [ ] **Step 3: Update README boundaries**

Document complete-scope integrity validation, source-safe Synthesis subset, deterministic coverage limitations, paragraph citation binding, byte budget, and live-model/T01–T21 limits without claiming semantic fact verification.

- [ ] **Step 4: Synchronize the real develop merge base before delivery**

Fetch `origin/develop`, verify `cfd0890b9791af25afa77dcf82d215a001cc5f7d`, and rebase/reparent the branch without altering the tested tree. Stop if the remote branch advanced and inspect the added commits.

- [ ] **Step 5: Run required verification**

Run:

```text
pnpm install --frozen-lockfile
pnpm typecheck
pnpm exec vitest run tests/profile/ --maxWorkers=2
pnpm test
pnpm exec vitest run --maxWorkers=2
pnpm build
pnpm agent:build
git diff --check
git diff --cached --check
```

Record the default parallel result separately from controlled-worker and sandbox-exempt runs. Keep all live-model tests skipped.

- [ ] **Step 6: Commit, push, and open the independent PR**

Commit final documentation/test adjustments, push `feature/profile-hardening`, and open a PR to `develop` titled `fix(profile): harden synthesis evidence and derived-view integrity`. Report each RED/GREEN result, files, counts, skipped reasons, base/head SHAs, CI, remaining limits, and request independent review. Do not merge.
