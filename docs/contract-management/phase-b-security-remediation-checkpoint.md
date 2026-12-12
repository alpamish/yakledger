# Phase B security remediation checkpoint

Date: 2026-12-12

## Branch and release controls

- Implementation branch: `phase-b/security-remediation`
- CI-trigger branch: `phase2a/phase-b-security-remediation`
- Draft review: PR #2, targeting `phase2a/contractor-contract-management`
- No production database, migration, deployment, or merge was performed.

## Committed implementation slices

1. Employee roster queries now apply employee record scope. Employee financial summaries require `employees:salary:view`.
2. Machinery supply issue, replay, list, detail, installation, reversal, consumption and settlement paths now apply recipient-resource scope. Settlement detach is bound to the route claim ID.
3. Employee-to-employee and employee-to-company-wallet transfers validate employee scope. Employee transfer writes, balance recomputation and audit are atomic. Forced transfers require `cashAdvance:approve`.
4. Employee wallet account listing applies scope in the database rather than performing per-account employee lookups.
5. Employee, machinery and contractor upload endpoints validate parent-resource access. Employee contract/document uploads validate employee scope. The upload-serving route now authenticates requests and applies resource checks for employee, machinery, contractor and expense files.
6. New expense uploads are stored under the uploader's directory. Employee upload path segments are validated.
7. Regression tests were added for employee salary/roster scope, machinery issue/list/detail and cross-claim settlement isolation, wallet transfer authorization, and uploaded-file access.

## Verification still required

- No local typecheck or Vitest run has been executed by this work session.
- No GitHub Actions run or commit status was reported for the current implementation branch. The frontend workflow is configured for pushes to `phase1a/**` through `phase2a/**`, but the repository's workflow files are not present on the default branch, so no run has been observed.
- Confirm the production Next.js runtime cannot bypass the authenticated upload catch-all through direct `public/` static-file serving. Sensitive uploads still reside beneath `public/uploads`; private storage migration remains an open P0 item.
- Asset uploads remain in a flat shared directory and are currently gated by `assets:view`, not per-asset scope.
- Machinery installation and pending-settlement history remain capped at 500 rows and need pagination metadata.
- Machinery supply reversal now executes stock reversal, supply/settlement status changes, draft-claim deduction cleanup, and audit inside one caller transaction; regression coverage is added for blocked reversal on a submitted claim.
- Re-run typecheck, test typechecking, Vitest and browser acceptance before considering A8 closed or merging.

## Release decision

This checkpoint is not a closure declaration. Keep the PR draft and do not merge until the remaining P0 items and verification gates are satisfied.
