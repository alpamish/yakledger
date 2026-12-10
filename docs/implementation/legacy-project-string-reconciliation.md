# Legacy project-string profile and reconciliation

## Source and safety

Profiled the previously uploaded `custom.db` as a read-only SQLite database. No writes were made to the source file and no production database was accessed.

The snapshot contains 75 application tables and **zero rows in every table**. In particular:

- `AppSettings`: 0 rows.
- A legacy `Project` table: absent.
- All ten project-related text/identifier columns listed below: 0 rows.

This is a valid schema profile, but it is not a populated-data reconciliation. There are no source project names or identifiers to map. Do not infer that production data is empty from this uploaded snapshot.

## Project-related source columns

| Legacy table | Column | Interpretation | Reconciliation rule |
|---|---|---|---|
| `EmployeeContract` | `project` | Free-text project label | Exact normalized name/code candidate only; ambiguous values require review |
| `EmployeePositionHistory` | `project` | Free-text project label | Exact normalized name/code candidate only; ambiguous values require review |
| `EmployeeProjectAssignment` | `project` | Free-text project label | Exact normalized name/code candidate only; ambiguous values require review |
| `PayrollLineProjectAllocation` | `project` | Free-text project label | Exact normalized name/code candidate only; ambiguous values require review |
| `ContractorContract` | `projectName` | Free-text project label | Exact normalized name/code candidate only; ambiguous values require review |
| `MachineryAssignment` | `projectName` | Free-text project label | Exact normalized name/code candidate only; ambiguous values require review |
| `AssetLog` | `project` | Free-text project label | Exact normalized name/code candidate only; ambiguous values require review |
| `Warehouse` | `projectName` | Free-text project label | Exact normalized name/code candidate only; ambiguous values require review |
| `StockTransaction` | `projectId` | Legacy identifier stored as text | Resolve only through an authoritative legacy ID crosswalk; never treat as a name |
| `MachinerySupply` | `projectId` | Legacy identifier stored as text | Resolve only through an authoritative legacy ID crosswalk; never treat as a name |

Run `scripts/migration/profile-legacy-project-strings.sql` against a read-only copy of the actual source database when a populated export is available. It reports counts and normalized distinct counts without printing project labels.

For candidate generation, use `scripts/migration/reconcile-legacy-project-strings.py` with:
- a sanitized SQLite source copy;
- a target-project CSV with `id,code,name,company_id,status`;
- the intended target company ID;
- an optional explicit legacy-ID crosswalk CSV (`legacy_project_id,target_project_id`).

The tool opens SQLite with `mode=ro`, filters target projects to the selected company, preserves original source values, and writes only a candidate CSV. Text values are matched by exact normalized code/name only. ID values are never fuzzy-matched. Decisions include `MATCHED_EXACT`, `AMBIGUOUS`, `UNMATCHED`, `BLANK`, `NEEDS_ID_CROSSWALK`, and `INVALID_CROSSWALK`, and `REVIEW_CANCELLED_TARGET`. Cancelled project matches are flagged for manual review rather than auto-mapped. It does not update the ERP database.

## Reconciliation policy

1. Preserve the original source value and source row identifier in a staging/export artifact.
2. Normalize only for candidate matching: trim surrounding whitespace and compare case-insensitively. Do not discard the original string.
3. Auto-map only when one and only one non-cancelled target project matches an authoritative project code or an exact normalized project name within the same company. Preserve links to completed/closed projects for historical records; cancelled-project matches require explicit manual review.
4. If multiple target projects match, mark `AMBIGUOUS` and require a reviewer.
5. If no target project matches, mark `UNMATCHED`; do not silently assign a default project.
6. Resolve `projectId` columns using an explicit legacy-ID-to-new-project-ID crosswalk. Do not fuzzy-match identifiers.
7. Validate every resolved target project against the target company and active project status before writing.
8. Record source table, source row ID, original value, normalized key, target project ID, decision, reviewer, and timestamp.
9. Keep unmatched/ambiguous rows out of project-scoped financial posting until resolved.
10. Apply updates only in a transaction with row counts, before/after audit evidence, and a rollback path.

## Rehearsal result

- Schema-level profile: complete for the uploaded snapshot.
- Data-level candidate generation: the reconciliation tool and synthetic tests are in place; the uploaded source itself produces zero candidate rows because all source tables are empty and the legacy Project table is absent.
- Reconciliation writes: none; this is intentional.
- Synthetic tool tests cover unique exact match, ambiguous name, unmatched value, blank value, company isolation, valid/invalid ID crosswalk, and read-only source behavior.
- Remaining evidence required before Phase 2 closure: a populated, sanitized production-like export (or an explicitly approved representative export), target project crosswalk, dry-run candidate report, manual resolution of ambiguous/unmatched rows, and post-import reconciliation counts.

**Do not mark project-string data migration complete on the basis of this empty snapshot.**
