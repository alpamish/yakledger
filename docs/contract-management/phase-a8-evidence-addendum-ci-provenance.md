# A8 — Final Evidence Reconciliation Addendum (CI and Repository Provenance)

**Repository:** `alpamish/yakledger`  
**Branch:** `phase2a/contractor-contract-management`  
**Current branch head at review:** `09507d4cd6d732b32599614ee71ee712157ef149`  
**A8 package commit:** `09507d4cd6d732b32599614ee71ee712157ef149`  
**Code/audit baseline:** `3df56191b7c507a0ad2d7c1d9c85914e8184572e`  
**Status:** Evidence correction only — A8 remains HOLD / NOT APPROVED.

## 1. Current branch reference and workflow freshness

The Git reference endpoint confirms that `refs/heads/phase2a/contractor-contract-management` points to `09507d4cd6d732b32599614ee71ee712157ef149`. This is the A8 package commit. Its parent code/audit baseline is `3df56191`; the A3 document commit is `3df56191`, and the earlier implementation/audit baseline is `96bc06b1`.

No GitHub Actions runs or status checks were returned for the current A8 package head `09507d4`. Therefore the A8 package commit is not CI-verified. The fact that it is documentation-only does not make prior workflow results checks on this head.

## 2. Latest observed Phase A branch workflows

The latest observed paired workflow run before the A8 package commit was triggered on commit `6887aa5582cac6ac5701a0c495bc8efa33dad4a8`:

| Workflow | Run | Result |
|---|---:|---|
| Rust validation | [48723180779](https://github.com/alpamish/yakledger/actions/runs/48723180779) | **Failed** |
| Browser acceptance environment | [48723180786](https://github.com/alpamish/yakledger/actions/runs/48723180786) | Passed |

The Rust validation job successfully completed workspace metadata validation, `cargo check`, native PostgreSQL installation, isolated integration-test database creation, SQLx migration application and the pre-0038 Business Partner backfill rehearsal. The workspace test step failed.

The failing tests were:

1. `routes::claims::concurrent_advance_recovery_tests::second_claim_reads_advance_balance_after_first_recovery_commits`
2. `routes::claims::project_scoped_advance_recovery_tests::claim_recovery_reads_only_open_advances_from_the_claim_project`

Both test fixtures attempted to insert a contractor without the now-required `contractors.contractor.business_partner_id`. Migration 0038 adds that NOT NULL requirement. The job reported 42 passed and 2 failed in the affected API library test target. This is a fixture/schema compatibility failure. It does not show that the migration rehearsal itself failed.

Earlier paired runs on commit `fc089ac9742a8f782d35fe12a59a4a576f8cef07` passed:
- Rust validation: [48720552161](https://github.com/alpamish/yakledger/actions/runs/48720552161)
- Browser acceptance: [48720552128](https://github.com/alpamish/yakledger/actions/runs/48720552128)

Those earlier successes predate the failing `6887aa55` run and cannot supersede it. None of these runs is attached to current A8 package head `09507d4`.

## 3. Scope correction — PR #1 is unrelated

The repository's PR #1 is titled **“Phase 1C: harden employee loans and reconciliation”**. It targets base branch `main-branch` from head branch `phase1c/financial-data-integrity`; it is not a PR for `phase2a/contractor-contract-management` or the B1 Business Partner workstream.

Consequently, PR #1 must not be used as a Phase A8 approval gate, and the A8 hold must not be interpreted as a direction to merge or close that unrelated PR. This addendum makes no recommendation about the separate Phase 1C PR.

## 4. Phase B freeze remains unchanged

The branch contains pre-existing B1 artifacts, including migration `0038_business_partner_foundation.sql`, the Business Partner integration test and the Rust workflow's migration rehearsal. The B1 implementation report is also present as historical repository material.

This addendum does not authorize:
- running migration 0038 on any shared, local, staging or production database;
- fixing B1 test fixtures or changing B1 schema/workflow code;
- adding B2–B7 APIs, UI or migrations;
- production-data migration, legacy importer execution, frontend cutover, merge or deployment.

If Phase B is approved later, the two failing fixtures must be corrected in a reviewed implementation change and the required Rust/PostgreSQL and browser workflows must pass on the same intended code head. The B1 migration rehearsal and preservation assertions must be re-run only in a clean disposable PostgreSQL environment under that future authorization.

## 5. A8 decision

**A8 remains HOLD — NOT APPROVED.**

Before a new approval decision:
1. Owner reviews this correction and confirms the authoritative branch/head.
2. The pre-existing B1 artifacts are explicitly retained, isolated or reverted by a separately authorized decision; no automatic action is taken.
3. A future authorized code head receives required same-head CI evidence.
4. The residual security, accounting, project/settings migration, permission, data-reconciliation and disaster-recovery gates in the main A8 package remain visible.

This addendum is an evidence correction only. It is not an approval and does not grant Phase B authority.
