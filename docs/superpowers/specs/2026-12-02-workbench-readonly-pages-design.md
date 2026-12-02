# Workbench Real Backend Read-Only Pages

## Intent

Connect the leadership-demo workbench's company library pages to the trusted local Agent/Storage backend so company profile, derived synthesis, memory details, evolution history, and source provenance display real authorized data. Keep the current chat/research integration and use one trusted local data root.

## Goals

- Drive all connected library and chat views from validated backend responses; never mix demo fixtures into production mode.
- Support current and historical (`as_of`) profile, synthesis, memory detail, event history, and source provenance reads where the underlying published data supports them.
- Enforce the existing AuthContext company/read gate and Storage recovery/serialization/authority checks for every backend read.
- Preserve result status and partial/error information at the HTTP-to-UI boundary.
- Keep the host loopback-only and retain the existing model outbound gate.

## Non-goals and anti-goals

- No formal Memory writes, human edits, verification changes, ingestion, PDF upload, or persistent chat.
- No changes to frozen 1.3.0 public domain contracts, topic/status dictionaries, Writer protocol, or database migrations.
- No direct SQL or filesystem reads from HTTP handlers, frontend code, or modules outside Storage ownership.
- No synthetic profile metrics, fabricated event history, or demo data in local backend mode.

## Approaches

1. **Render only the current formal Markdown outputs.** This avoids new read paths but leaves the library's structured profile, evolution, and source views incomplete.
2. **Build a workbench-specific read-only view boundary over trusted Agent/Storage reads.** Map validated formal profile/synthesis/memory responses into UI views, and add narrowly scoped internal Storage reads for company events and source catalogue using existing recovery, authorization, serialization, and authority verification. Keep these DTOs private to the workbench HTTP integration. **Selected:** the user chose the complete read-only page scope for leadership demonstration.
3. **Expand frozen public domain contracts or persistence schema to match frontend DTOs.** This would create unnecessary public-contract/migration risk and is outside scope.

## Design

- The HTTP workbench layer owns UI-specific DTO validation and route mapping; it does not access SQLite or the data directory.
- AgentRuntime remains the trusted orchestrator and delegates company event/source reads to Storage-owned internal read methods.
- Storage reads must be company-scoped, read-authorized, serialized with existing work, recover before reading, and verify authoritative files/snapshots before returning content. Historical reads must apply `as_of` before choosing visible records and must not use current state to leak future data.
- The frontend HTTP adapter maps only validated real DTOs. The workbench library will be enabled in production mode only for implemented read views. Mutation actions and attachments remain disabled. Derived synthesis remains marked as non-memory and keeps its source Memory ID/version bindings.
- If an underlying operation is partial or unavailable, preserve that state in the UI and do not substitute demo results.

## Constraints and risks

- Existing Profile/Synthesis public results are Markdown-oriented while the demo UI consumes structured view models; mapping must preserve provenance and must not invent unsupported facts or counters.
- Event and source enumeration are internal workbench read capabilities, not changes to the frozen public domain API. Their implementation must reuse Storage's authorization and consistency boundary.
- Model calls remain governed by trusted host configuration. This work adds no model invocation and makes no data-export authorization decision.

## Acceptance

- A real HTTP + AgentRuntime + Storage integration test demonstrates current and historical read views with non-empty memories, event history, source provenance, and citations.
- Unauthorized company access is denied for every new read route; malformed IDs/as_of and invalid response DTOs fail closed.
- Local workbench mode supports the read-only library and research surfaces while mutation and attachment paths remain unavailable.
- Focused tests, full test suite, typecheck, frontend build, agent build, and `git diff --check` pass.
