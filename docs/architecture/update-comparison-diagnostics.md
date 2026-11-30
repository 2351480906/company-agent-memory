# Update comparison diagnostics (internal)

`RetrievalService.retrieveForUpdate` returns all authorized, verified old Memory snapshots in `hits`; ranking weights only order them. When the set is nonempty, `fallback_steps` contains `historical_metadata_comparison`. Its fixed warning states that historical vectors are unavailable. This warning describes ranking capability, not candidate coverage.

`DefaultMemoryUpdate` treats that exact marker and warning pair as a complete deterministic comparison only when the result is `OK`, `candidate_count` equals the number of hits, and the hit IDs are unique. Other fallback markers, truncation warnings, partial source evidence, absent targets, or non-`OK` results remain degraded or rejected. Count agreement alone is not proof that a caller supplied an authentic Retrieval result; the trusted Agent host must pass the actual result from `RetrievalService`.

These strings are internal constants in `src/retrieval/update-diagnostics.ts`. The frozen 1.3.0 `RetrievalResult` schema is unchanged.
