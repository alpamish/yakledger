# A8 Phase A Evidence — Legacy Project-String Reconciliation Disposition

**Repository:** `alpamish/yakledger`  
**Branch:** `phase2a/contractor-contract-management`  
**Status:** **READ-ONLY PROFILE AND RECONCILIATION TOOLING DOCUMENTED; POPULATED-DATA RECONCILIATION BLOCKED**  
**Authorization:** no project backfill, production import or source mutation is authorized. Phase B remains frozen.

## 1. Source evidence

The previously uploaded `custom.db` was profiled through a read-only SQLite connection. The recorded result is:
- 75 application tables;
- zero rows in every table;
- no legacy `Project` table;
- zero populated values in the ten known project-reference columns.

This proves only that the supplied snapshot is empty. It does not prove the operational/production legacy database is empty and must not be used as a basis for project-ID backfill.

The detailed existing source profile is in `docs/implementation/legacy-project-string-reconciliation.md`.

## 2. Known legacy project-reference fields

| Source table | Field | Interpretation | Required resolution |
|---|---|---|---|
| EmployeeContract | project | Free-text label | Unique exact normalized code/name candidate only |
| EmployeePositionHistory | project | Free-text label | Unique exact normalized code/name candidate only |
| EmployeeProjectAssignment | project | Free-text label | Unique exact normalized code/name candidate only |
| PayrollLineProjectAllocation | project | Free-text label | Unique exact normalized code/name candidate only |
| ContractorContract | projectName | Free-text label | Unique exact normalized code/name candidate only |
| MachineryAssignment | projectName | Free-text label | Unique exact normalized code/name candidate only |
| AssetLog | project | Free-text label | Unique exact normalized code/name candidate only |
| Warehouse | projectName | Free-text label | Unique exact normalized code/name candidate only |
| StockTransaction | projectId | Text identifier | Explicit legacy-ID crosswalk only |
| MachinerySupply | projectId | Text identifier | Explicit legacy-ID crosswalk only |

Do not fuzzy-match IDs. Do not assign unmatched rows to a default project. Do not silently merge Dari/Arabic spellings or project aliases.

## 3. Existing read-only tooling inspected

- `scripts/migration/profile-legacy-project-strings.sql` documents invocation with SQLite `-readonly`; it emits counts and distinct normalized counts, not project names or employee data, and explicitly checks whether a legacy Project table exists.
- `scripts/migration/reconcile-legacy-project-strings.py` opens the SQLite file with `mode=ro`, filters target projects to the selected company, preserves original source values, and writes a candidate CSV only.
- Text fields use normalized exact code/name matching and produce explicit decisions: `MATCHED_EXACT`, `AMBIGUOUS`, `UNMATCHED`, `BLANK`, and `REVIEW_CANCELLED_TARGET`.
- ID fields require an explicit `legacy_project_id,target_project_id` crosswalk and produce `NEEDS_ID_CROSSWALK`, `INVALID_CROSSWALK`, or an explicit matched/review state.
- The existing tool tests are documented as covering unique exact match, ambiguous name, unmatched, blank, company isolation, valid/invalid ID crosswalk and read-only source behavior.

The tooling does not write to the source SQLite database or target ERP database.

## 4. Reconciliation policy

1. Preserve source table, source row ID and original project value.
2. Normalize only for candidate matching; never overwrite the original value in the evidence export.
3. Auto-map only a unique exact normalized project code/name within the selected company and only when the target is not cancelled.
4. Require manual review for ambiguous or cancelled target matches.
5. Keep unmatched/blank values unresolved; never silently assign a default.
6. Resolve text IDs only with an explicit, reviewed legacy-ID crosswalk.
7. Validate target project company and lifecycle status before any future write.
8. Include reviewer, decision, timestamp, source row, original value and target ID in the final reconciliation register.
9. Keep unresolved rows out of project-scoped financial posting.
10. Any later backfill must run transactionally against an approved target snapshot with before/after counts, audit evidence and rollback plan.

## 5. What is complete and what is blocked

| Item | Status |
|---|---|
| Identify ten project-reference fields | Complete at source-schema level |
| Read-only count/distinct profile script | Present |
| Candidate matching tool | Present; source review complete |
| Synthetic matcher tests | Existing documentation reports coverage |
| Populated source distinct-value/frequency report | **Blocked — supplied snapshot contains no rows** |
| Financial-row amount/exposure profile | **Blocked — no populated rows to aggregate** |
| Candidate project mapping report | **Blocked — no source project values or authoritative legacy Project table** |
| Manual resolution of ambiguous/unmatched projects | **Blocked — no candidate rows exist** |
| Target project backfill/dual-read | **Not authorized; blocked pending populated source evidence and separate migration approval** |

## 6. Required input to finish the data-dependent work

Provide a populated, sanitized, read-only export from the actual intended legacy source, together with:
- source schema/version and export timestamp;
- source provenance and SHA-256;
- target company and authoritative target project export (`id,code,name,company_id,status`);
- an explicit legacy project-ID crosswalk where source IDs are opaque;
- a sanitization statement confirming personal/financial secrets were removed without destroying project linkage.

Then run the existing count-only profile first, generate the candidate CSV, review every ambiguous/unmatched/cancelled match, and calculate linked financial exposure before any proposed backfill. No writes should occur during profiling or candidate generation.

## 7. Safety and phase boundary

- `custom.db` is a legacy source only, never the final ERP database or schema baseline.
- The empty uploaded snapshot is not evidence that live source data is empty.
- No source or target database was modified.
- No project IDs were backfilled.
- No production import or cutover was performed.
- No Phase B code/schema/test/UI work was performed.

**Disposition:** Phase A project-string profiling tooling and reconciliation policy are documented. Actual populated-data profiling and financial reconciliation remain blocked until the required sanitized source export is supplied. Phase B remains FROZEN pending explicit A8 approval.
