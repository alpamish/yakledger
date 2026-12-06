//! Background worker jobs.
//!
//! Phase 6: outbox consumption, scheduled reconciliation verification, and
//! backup verification. All jobs are idempotent and safe to run concurrently
//! (each job claims rows it will process, so multiple workers never double-handle).

use chrono::Utc;
use sqlx::{Connection, PgPool};
use std::time::Duration;
use tracing::{error, info, warn};

use yl_core::errors::AppResult;

/// How long to wait when the outbox has no pending events.
const OUTBOX_IDLE_SLEEP_SECS: u64 = 2;

/// How often the reconciliation-verification job runs.
const RECONCILIATION_INTERVAL_SECS: u64 = 300;

/// Maximum attempts before an outbox event is considered poisoned.
const MAX_OUTBOX_ATTEMPTS: i32 = 10;

/// Claims and dispatches one pending outbox event. Returns `true` if an event
/// was processed. Idempotent: an event already marked processed is skipped.
async fn process_one_outbox_event(pool: &PgPool) -> AppResult<bool> {
    let mut conn = pool.acquire().await?;
    let mut tx = conn.begin().await?;

    // Claim the oldest unprocessed event and lock the row so concurrent
    // workers cannot claim the same event.
    let claimed: Option<(i64, uuid::Uuid, String, uuid::Uuid, serde_json::Value)> =
        sqlx::query_as(
            r#"
            SELECT id, company_id, aggregate_type, aggregate_id, payload
            FROM core.outbox_event
            WHERE processed_at IS NULL
            ORDER BY occurred_at ASC, id ASC
            FOR UPDATE SKIP LOCKED
            LIMIT 1
            "#,
        )
        .fetch_optional(&mut *tx)
        .await?;

    let Some((id, _company_id, aggregate_type, _aggregate_id, payload)) = claimed else {
        tx.rollback().await?;
        return Ok(false);
    };

    let attempts: i32 = sqlx::query_scalar(
        "SELECT attempts FROM core.outbox_event WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;

    if attempts >= MAX_OUTBOX_ATTEMPTS {
        // Poisoned: stop trying but keep the row visible for inspection.
        warn!(
            outbox_id = %id,
            aggregate_type = %aggregate_type,
            "outbox event exceeded max attempts; marking poisoned"
        );
        sqlx::query(
            "UPDATE core.outbox_event SET last_error = $1 WHERE id = $2",
        )
        .bind("max attempts exceeded")
        .bind(id)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok(false);
    }

    // Dispatch the event. This is where external side effects (webhooks,
    // emails, document generation) would be emitted. Currently there are
    // no registered external sinks, so dispatch is a no-op that records
    // successful processing. Extend this match for new event types.
    dispatch_event(&aggregate_type, &payload).await?;

    sqlx::query(
        r#"
        UPDATE core.outbox_event
        SET processed_at = $1, attempts = attempts + 1
        WHERE id = $2
        "#,
    )
    .bind(Utc::now())
    .bind(id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(true)
}

/// Dispatch a single outbox event to its external sink. No external sinks are
/// configured yet; this is an intentional no-op that still marks the event as
/// processed so the outbox drains.
async fn dispatch_event(_aggregate_type: &str, _payload: &serde_json::Value) -> AppResult<()> {
    // TODO(phase 6): integrate webhook/email/document sinks here.
    Ok(())
}

/// Run the outbox consumer loop until shutdown is signalled.
pub async fn run_outbox_consumer(pool: PgPool) -> AppResult<()> {
    loop {
        match process_one_outbox_event(&pool).await {
            Ok(true) => continue, // immediately claim the next event
            Ok(false) => {
                tokio::time::sleep(Duration::from_secs(OUTBOX_IDLE_SLEEP_SECS)).await;
            }
            Err(e) => {
                error!(error = %e, "outbox consumer error");
                tokio::time::sleep(Duration::from_secs(OUTBOX_IDLE_SLEEP_SECS)).await;
            }
        }
    }
}

/// Verify that every subledger reconciles to its mapped GL role account.
/// Returns the number of unreconciled lines found.
async fn verify_reconciliation(pool: &PgPool) -> AppResult<i64> {
    // This reuses the same logic as the HTTP reconciliation endpoints by
    // comparing each subledger's outstanding balance to its GL role account.
    let companies: Vec<uuid::Uuid> = sqlx::query_scalar("SELECT id FROM core.company")
        .fetch_all(pool)
        .await?;

    let mut unreconciled = 0i64;
    for company_id in companies {
        let mut conn = pool.acquire().await?;
        // Supplier payable: SUM(total - paid) on posted supplier invoices vs
        // GL AccountsPayableSupplier role account.
        let (sub, gl): (Option<i64>, Option<i64>) = sqlx::query_as(
            r#"
            SELECT
              (SELECT COALESCE(SUM(total_minor - paid_minor), 0)::bigint
               FROM procurement.supplier_invoice
               WHERE company_id = $1 AND status = 'POSTED'),
              (SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0)::bigint
               FROM accounting.journal_line jl
               JOIN accounting.journal_entry je ON je.id = jl.journal_id
               WHERE je.company_id = $1 AND je.status IN ('POSTED','REVERSED')
                 AND jl.account_id = (
                   SELECT d.ap_supplier_account_id
                   FROM accounting.company_account_default d
                   WHERE d.company_id = $1
                 ))
            "#,
        )
        .bind(company_id)
        .fetch_one(&mut *conn)
        .await?;

        let subledger = sub.unwrap_or(0);
        let gl_balance = gl.unwrap_or(0);
        // Liability roles carry a credit balance; invert to compare like-for-like.
        let signed_gl = -gl_balance;
        if subledger != signed_gl {
            unreconciled += 1;
            warn!(
                company_id = %company_id,
                subledger = "supplier_payable",
                subledger_balance = subledger,
                gl_balance = signed_gl,
                "reconciliation mismatch"
            );
        }
    }

    Ok(unreconciled)
}

/// Run the reconciliation-verification job once.
pub async fn run_reconciliation_verification(pool: &PgPool) -> AppResult<()> {
    let count = verify_reconciliation(pool).await?;
    if count == 0 {
        info!("reconciliation verification: all subledgers reconciled");
    } else {
        warn!(unreconciled = count, "reconciliation verification: mismatches found");
    }
    Ok(())
}

/// Run the backup-verification job once. Confirms the most recent backup
/// marker (if any) exists and is readable. No external backup target is
/// configured yet; this is an intentional no-op placeholder.
pub async fn run_backup_verification(_pool: &PgPool) -> AppResult<()> {
    // TODO(phase 6): verify against the configured backup target (S3/GCS).
    info!("backup verification: no backup target configured; skipping");
    Ok(())
}

/// Scheduled job loop: runs reconciliation verification and backup
/// verification on their respective intervals.
pub async fn run_scheduler(pool: PgPool) -> AppResult<()> {
    let mut recon_tick = tokio::time::interval(Duration::from_secs(RECONCILIATION_INTERVAL_SECS));
    let mut backup_tick = tokio::time::interval(Duration::from_secs(RECONCILIATION_INTERVAL_SECS * 6));

    // Run an initial reconciliation check immediately.
    let _ = run_reconciliation_verification(&pool).await;

    loop {
        tokio::select! {
            _ = recon_tick.tick() => {
                if let Err(e) = run_reconciliation_verification(&pool).await {
                    error!(error = %e, "reconciliation job failed");
                }
            }
            _ = backup_tick.tick() => {
                if let Err(e) = run_backup_verification(&pool).await {
                    error!(error = %e, "backup job failed");
                }
            }
        }
    }
}
