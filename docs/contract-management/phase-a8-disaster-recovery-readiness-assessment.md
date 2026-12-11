# A8 Phase A Evidence — Disaster-Recovery and Operational Readiness Assessment

**Repository:** `alpamish/yakledger`  
**Branch:** `phase2a/contractor-contract-management`  
**Evidence basis:** Phase 1D audit, native deployment runbook, backup/restore scripts, systemd templates and historical CI evidence recorded in the audit.  
**Status:** **BACKUP/RESTORE IMPLEMENTATION AND CI DRILL RECORDED; OPERATIONAL DR READINESS NOT APPROVED**  
**Authorization:** no host deployment, backup timer activation, production backup, restore, service restart or migration is authorized. Phase B remains frozen.

## 1. Executive result

The repository has distinct backup/restore paths for the legacy SQLite/Prisma application and Rust PostgreSQL backend. The Phase 1D audit records hardening of both paths and a native PostgreSQL restore drill. It also records passing Rust and frontend CI on implementation commit `8346ac5c3408be03fbb0f5e5ff9a9720b14fca86`:
- Rust validation / PostgreSQL backup-restore drill: run `47872167928`.
- Frontend validation: run `47872167667`.

Those runs are historical evidence for that commit, not current-head checks for this A8 documentation branch.

The operational DR decision remains **NOT READY FOR PRODUCTION** until offsite encrypted storage/key recovery, measurable RPO/RTO, installation approval for native systemd units and representative production-sized restore drills are completed.

## 2. Database ownership and backup boundaries

| Runtime | Database | Backup mechanism | Required separation |
|---|---|---|---|
| Next.js / legacy Prisma | SQLite | `bun scripts/backup.ts` | Legacy `DATABASE_URL=file:...` and SQLite artifact |
| Rust / SQLx | PostgreSQL | `backend/scripts/db-backup.sh` | Backend PostgreSQL `DATABASE_URL` and PostgreSQL archive/manifest |

Do not treat a successful backup of one database as coverage of the other. The final ERP PostgreSQL database remains distinct from the legacy `custom.db` source.

## 3. Implementation evidence recorded in Phase 1D

### PostgreSQL
- Custom-format `pg_dump`, archive validation with `pg_restore --list`, SHA-256/size/version manifest and atomic publication.
- Restrictive backup directory/artifact permissions and configurable retention.
- URI parsing supports encoded credentials and SSL parameters; temporary libpq passfile avoids exposing credentials in command arguments.
- Restore verifies manifest type/name/database/size/hash and only restores to a unique scratch database.
- Restore uses fail-fast transactional `pg_restore`; unsafe schema-remapping fallback was removed.
- Restore drill discovers application schemas/tables and compares row counts, constraints, indexes, SQLx migration history and recorded financial invariants.

### SQLite
- Online backup, compressed artifact, manifest and integrity checks.
- Restore confines inputs to configured backup directory and verifies checksum/size before touching the live database.
- Destructive restore requires admin re-authentication, creates a guard backup, verifies after swap and attempts guard rollback after a post-swap failure.
- Retention classification and safe minimum retention are recorded as corrected.

### Native deployment templates
- `backend/deploy/systemd/yakledger-api.service`
- `backend/deploy/systemd/yakledger-postgres-backup.service` and `.timer`
- `backend/deploy/systemd/yakledger-sqlite-backup.service` and `.timer`

The runbook specifies separate protected environment files for the Next.js SQLite process and Rust PostgreSQL process, loopback binding behind a reverse proxy, HTTPS cookie/CORS requirements, release backup gate, readiness checks and rollback guidance. No Docker/container dependency is introduced.

## 4. Operational readiness matrix

| Gate | Current evidence | Required action | Status |
|---|---|---|---|
| PostgreSQL archive creation and verification | Script + historical CI restore drill | Reconfirm on intended current code head | Historical CI evidence only |
| PostgreSQL isolated restore | Scratch-only restore and fail-fast behavior recorded | Repeat with representative production-sized data and retain measured logs | Operational drill pending |
| SQLite backup/restore safety | Manifest, path, re-auth, guard backup and rollback tests recorded | Reconfirm on current intended head and actual deployment filesystem | Historical CI evidence only |
| Offsite backup destination | No provider selected; repository is local-only | Choose encrypted offsite destination, separate credentials, retention and restore access | **Open — owner decision** |
| Encryption and key recovery | No offsite encryption/key-escrow design selected | Approve encryption-at-rest/in-transit, key ownership, escrow, rotation and recovery test | **Open — owner/security decision** |
| RPO | Not specified | Define acceptable maximum data loss per database and business process | **Open — business decision** |
| RTO | Not specified | Define acceptable restore/service recovery time and measurement method | **Open — business decision** |
| Systemd unit installation | Templates exist; not installed | Review paths, service account, permissions, env files and maintenance window | **Open — operator approval** |
| Backup timers | Daily examples exist; not enabled | Confirm schedule/retention against RPO and enable only in approved window | **Open — operator approval** |
| Production-sized restore drill | No representative production-sized drill evidence | Rehearse both SQLite and PostgreSQL restores using sanitized representative volumes; record elapsed time and invariants | **Open — data-dependent** |
| Production restore procedure | PostgreSQL helper intentionally scratch-only; no live restore mode | Separate approved operator procedure, communications and guard-backup checklist | **Open — operational governance** |
| NOT VALID historical constraints | Historical row review remains outstanding | Profile affected rows and resolve exceptions before validating constraints | **Open — data-dependent** |
| Same-head CI provenance | Historical runs passed on commit 8346ac5; A8 docs commits have no CI | Run required Rust/Postgres and frontend/browser workflows on one authoritative intended code head | **Open — verification gate** |

## 5. Minimum DR policy to approve

Before production readiness can be claimed, the owner/operator must record:

1. **Data loss objectives:** separate RPO for SQLite legacy data and PostgreSQL target data; include payroll, journals, inventory and project operations.
2. **Recovery time objectives:** maximum acceptable time to restore each database, API, Next.js frontend and reverse proxy.
3. **Backup schedule:** frequency, retention tiers, offsite replication lag and alerting/failed-backup escalation.
4. **Encryption:** encrypted archive storage and transport; separately managed credentials; key escrow/recovery procedure; periodic key recovery test.
5. **Access control:** named backup operators, restore approvers, separation of duties and immutable audit trail.
6. **Restore drill:** isolated restore with schema/migration/constraint validation, journal balance, source/subledger invariants, payroll bounds, inventory/fixed-asset invariants, application readiness and measured duration.
7. **Incident procedure:** incident declaration, writer freeze, source selection, restore target verification, guard backup, restore approval, reconciliation, user communication and post-incident review.

The RPO/RTO values must be selected by the business owner; they must not be guessed from the sample daily timers.

## 6. Safe operational sequence when separately authorized

1. Confirm the exact release commit and green same-head Rust/PostgreSQL, frontend and browser CI.
2. Verify recent local and offsite backups for both active database paths.
3. Restore both backups to isolated scratch targets and inspect manifests, migration history, constraints and financial invariants.
4. Record actual backup and restore durations against approved RPO/RTO.
5. Review every pending SQLx and Prisma migration; identify backward compatibility and rollback limitations.
6. Obtain a named maintenance window and explicit operator approval.
7. Install/enable reviewed systemd units and timers only in that window.
8. After release, verify readiness, authenticated read-only access, service logs, trial balance and subledger reconciliation.
9. Never assume application binary rollback safely reverses database migrations.

No step above has been performed on a production host by this evidence review.

## 7. Decisions and inputs still required

The following are external operational inputs and cannot be completed by repository documentation alone:
- Selected offsite provider/location and backup account ownership.
- Encryption and key-escrow/recovery owner.
- Approved RPO/RTO values for each store and critical workload.
- Production host paths, service account, filesystem/storage capacity and systemd maintenance window.
- Representative sanitized production-sized backup sets for measured drills.
- Named backup/restore approvers and incident communication procedure.

## 8. Phase boundary and disposition

- No production backup or restore was performed.
- No systemd service or timer was installed, enabled or restarted.
- No secret, host environment or production database was accessed or changed.
- No SQLx/Prisma migration was applied.
- No PR was merged or deployment/cutover authorized.
- No Docker/container dependency was introduced.

**Disposition:** technical backup/restore implementation and historical CI evidence are recorded; production disaster-recovery readiness remains **OPEN / NOT APPROVED**. Keep A8 on HOLD until the operational decisions and representative drills are completed. Phase B remains FROZEN pending explicit owner approval.


## 8. Backup route and engine current-source revalidation

Current source files inspected:

| Path | Blob SHA |
|---|---|
| `src/app/api/backup/route.ts` | `a145d80923e58a75eb4c8398a0caf1eeea3ce2af` |
| `src/lib/backup.ts` | `d590cebd8c4dad8549afb6d931fef68ac92f724a` |

Positive controls confirmed:
- Backup endpoints are ADMIN-only; restore requires password re-authentication.
- SQLite backup uses online backup API, private backup directory/file modes, gzip compression, SHA-256 manifest, pre-publish integrity/foreign-key verification, atomic temp-to-final rename and retention rotation.
- Restore requires a manifest, validates the archive/manifest path stays inside backup directory (including symlink realpath), checks manifest metadata and checksum before live swap, creates a guard backup and verifies restored DB before/after swap.
- PostgreSQL is explicitly rejected by the Next backup engine; PostgreSQL uses native Rust backup scripts. Do not represent SQLite backups as PostgreSQL backups.

Remaining operational gaps unchanged: offsite encrypted storage and key recovery are not implemented in this engine; RPO/RTO, installation/service recovery, representative production-sized PostgreSQL restore and independent recovery verification remain open. No backup or restore was executed during this source pass.
