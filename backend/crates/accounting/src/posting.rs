//! Double-entry posting pipeline.
//!
//! Posting is atomic: period validation, account resolution, source
//! uniqueness, journal numbering, line insertion, audit, and outbox all run
//! inside the caller's transaction. Posted journals are immutable; corrections
//! are made by posting a reversal.

use chrono::NaiveDate;
use rust_decimal::Decimal;
use sqlx::PgConnection;
use uuid::Uuid;

use yl_core::account_role::RootType;
use yl_core::errors::{AppError, AppResult};
use yl_core::MoneyMinor;
use yl_domain::{AccountSelector, JournalCommand, JournalType, PartyRef};

use crate::model::{JournalEntry, JournalLine, PostedJournal};
use crate::{accounts, periods};

struct ResolvedLine {
    account_id: Uuid,
    debit: MoneyMinor,
    credit: MoneyMinor,
    project_id: Option<Uuid>,
    cost_center_id: Option<Uuid>,
    root_type: String,
    party_type: Option<String>,
    party_id: Option<Uuid>,
    description: Option<String>,
}

pub fn journal_type_str(kind: JournalType) -> &'static str {
    match kind {
        JournalType::Manual => "MANUAL",
        JournalType::Opening => "OPENING",
        JournalType::Expense => "EXPENSE",
        JournalType::Payment => "PAYMENT",
        JournalType::Receipt => "RECEIPT",
        JournalType::Transfer => "TRANSFER",
        JournalType::PayrollAccrual => "PAYROLL_ACCRUAL",
        JournalType::PayrollPayment => "PAYROLL_PAYMENT",
        JournalType::Claim => "CLAIM",
        JournalType::Retention => "RETENTION",
        JournalType::Advance => "ADVANCE",
        JournalType::Stock => "STOCK",
        JournalType::Depreciation => "DEPRECIATION",
        JournalType::Disposal => "DISPOSAL",
        JournalType::Closing => "CLOSING",
        JournalType::Reversal => "REVERSAL",
    }
}

fn party_parts(party: &Option<PartyRef>) -> (Option<&'static str>, Option<Uuid>) {
    match party {
        Some(PartyRef::Contractor(id)) => (Some("CONTRACTOR"), Some(*id)),
        Some(PartyRef::Employee(id)) => (Some("EMPLOYEE"), Some(*id)),
        Some(PartyRef::Supplier(id)) => (Some("SUPPLIER"), Some(*id)),
        Some(PartyRef::Client(id)) => (Some("CLIENT"), Some(*id)),
        Some(PartyRef::Other(id)) => (Some("OTHER"), Some(*id)),
        None => (None, None),
    }
}

fn root_type_str(root_type: RootType) -> &'static str {
    match root_type {
        RootType::Asset => "ASSET",
        RootType::Liability => "LIABILITY",
        RootType::Equity => "EQUITY",
        RootType::Income => "INCOME",
        RootType::Expense => "EXPENSE",
    }
}

/// Post a balanced journal. Returns the existing journal when the source was
/// already posted (exactly-once source semantics).
pub async fn post(
    conn: &mut PgConnection,
    actor_id: Uuid,
    cmd: &JournalCommand,
) -> AppResult<PostedJournal> {
    if cmd.source_type.trim().is_empty() {
        return Err(AppError::Validation("source_type is required".to_string()));
    }
    if cmd.lines.len() < 2 {
        return Err(AppError::Validation(
            "a journal requires at least two lines".to_string(),
        ));
    }

    let mut total_debit = 0i64;
    let mut total_credit = 0i64;
    for line in &cmd.lines {
        let debit = line.debit.0;
        let credit = line.credit.0;
        if debit < 0 || credit < 0 {
            return Err(AppError::Validation("amounts cannot be negative".to_string()));
        }
        match (debit > 0, credit > 0) {
            (true, false) => {
                total_debit = total_debit.checked_add(debit).ok_or_else(|| {
                    AppError::Validation("journal debit total overflow".to_string())
                })?;
            }
            (false, true) => {
                total_credit = total_credit.checked_add(credit).ok_or_else(|| {
                    AppError::Validation("journal credit total overflow".to_string())
                })?;
            }
            _ => return Err(AppError::InvalidLineDirection),
        }
        if line.project_id.is_none() && line.cost_center_id.is_none() {
            return Err(AppError::MissingDimension);
        }
    }

    if total_debit != total_credit {
        return Err(AppError::Unbalanced { debit: total_debit, credit: total_credit });
    }

    // Serialize duplicate posts for the same source within this transaction.
    // The unique constraint remains the final integrity guard; this lock makes
    // concurrent retries wait, then observe and return the winning journal.
    // Hash collisions only serialize unrelated sources and cannot compromise
    // correctness. Callers must pass a connection borrowed from an open tx.
    let source_lock_key = format!(
        "yakledger:journal-source:{}:{}:{}",
        cmd.company_id, cmd.source_type, cmd.source_id
    );
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(&source_lock_key)
        .execute(&mut *conn)
        .await?;

    // Exactly-once: a source document has at most one journal.
    if let Some(existing_id) = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM accounting.journal_entry WHERE company_id = $1 AND source_type = $2 AND source_id = $3",
    )
    .bind(cmd.company_id)
    .bind(&cmd.source_type)
    .bind(cmd.source_id)
    .fetch_optional(&mut *conn)
    .await?
    {
        return load(conn, cmd.company_id, existing_id).await;
    }

    let period = periods::resolve(&mut *conn, cmd.company_id, cmd.posting_date).await?;

    let mut resolved = Vec::with_capacity(cmd.lines.len());
    for line in &cmd.lines {
        let (account_id, resolved_root_type) = match line.account {
            AccountSelector::Role(role) => {
                let acct = accounts::resolve_role(&mut *conn, cmd.company_id, role).await?;
                (acct.id, root_type_str(role.root_type()).to_string())
            }
            AccountSelector::Account(id) => {
                let account = accounts::by_id(&mut *conn, cmd.company_id, id).await?;
                accounts::validate_account(&account, cmd.company_id)?;
                (account.id, account.root_type.clone())
            }
        };
        let (party_type, party_id) = party_parts(&line.party);
        resolved.push(ResolvedLine {
            account_id,
            debit: line.debit,
            credit: line.credit,
            project_id: line.project_id,
            cost_center_id: line.cost_center_id,
            root_type: resolved_root_type,
            party_type: party_type.map(str::to_string),
            party_id,
            description: line.description.clone(),
        });
    }

    // Budget controls apply to expense documents, not reversals or unrelated
    // journal types. The expense route performs the same check to return
    // structured WARN details; this posting-layer guard keeps direct Expense
    // journal callers from bypassing STOP/WARN/IGNORE policy.
    if cmd.journal_type == JournalType::Expense {
        check_budget(&mut *conn, cmd.company_id, &cmd.posting_date, &cmd.currency.code(), &resolved)
            .await?;
    }

    let journal_no = next_sequence(&mut *conn, cmd.company_id, "journal", "JE-", 6).await?;
    let description = if cmd.description.trim().is_empty() {
        "Journal entry".to_string()
    } else {
        cmd.description.clone()
    };

    let entry = insert_entry(
        &mut *conn,
        InsertEntry {
            company_id: cmd.company_id,
            journal_no: &journal_no,
            journal_type: journal_type_str(cmd.journal_type),
            posting_date: cmd.posting_date,
            period_id: period.id,
            source_type: &cmd.source_type,
            source_id: Some(cmd.source_id),
            reversal_of_id: cmd.reversal_of_id,
            description: &description,
            currency: cmd.currency.code(),
            total_debit,
            total_credit,
        },
    )
    .await?;

    insert_lines(&mut *conn, cmd.company_id, entry.id, cmd.currency.code(), &resolved).await?;
    mark_entry_posted(&mut *conn, cmd.company_id, entry.id, actor_id).await?;
    let posted = load(&mut *conn, cmd.company_id, entry.id).await?;

    let after = serde_json::to_value(&posted.entry).ok();
    let audit = yl_core::audit::AuditEvent::new("journal.posted", "journal_entry")
        .entity(posted.entry.id)
        .before_after(None, after);
    yl_core::audit::record(&mut *conn, cmd.company_id, Some(actor_id), audit).await?;

    sqlx::query(
        r#"
        INSERT INTO core.outbox_event
            (company_id, aggregate_type, aggregate_id, event_type, payload)
        VALUES ($1, 'journal_entry', $2, 'journal.posted', $3)
        "#,
    )
    .bind(cmd.company_id)
    .bind(posted.entry.id)
    .bind(serde_json::to_value(&posted.entry).unwrap_or(serde_json::Value::Null))
    .execute(&mut *conn)
    .await?;

    Ok(posted)
}

/// Budget consumption enforcement during posting.
///
/// For each expense debit line that carries both a project and a cost center,
/// look up the approved budget line for that project + account + cost center
/// whose period covers the posting date, sum the actuals already posted in
/// that period, and enforce the line's `control_action`:
///   - STOP: reject when actuals + this debit would exceed the budget amount
///   - WARN: log only, do not block
///   - IGNORE: skip
async fn check_budget(
    conn: &mut PgConnection,
    company_id: Uuid,
    posting_date: &NaiveDate,
    currency: &str,
    lines: &[ResolvedLine],
) -> AppResult<()> {
    for line in lines {
        if line.debit.0 <= 0 || line.root_type != "EXPENSE" {
            continue;
        }
        let Some(project_id) = line.project_id else { continue };

        // Match the expense endpoint's project-before-budget lock order. This
        // prevents approval/version changes racing with a journal post.
        let project_currency = sqlx::query_scalar::<_, String>(
            "SELECT currency FROM projects.project WHERE company_id = $1 AND id = $2 FOR SHARE",
        )
        .bind(company_id)
        .bind(project_id)
        .fetch_optional(&mut *conn)
        .await?;
        let Some(project_currency) = project_currency else { continue };
        if project_currency != currency {
            return Err(AppError::Validation(
                "expense currency must match the project currency when a project budget controls the expense".to_string(),
            ));
        }

        // Exact nullable cost-center matching; NULL is a dimension, not a
        // wildcard. Evaluate every approved matching budget, not just the
        // newest version, so overlapping periods and STOP precedence work.
        let budgets = sqlx::query_as::<_, (Uuid, i32, i64, String, NaiveDate, NaiveDate)>(
            r#"
            SELECT b.id, b.version_no, bl.amount_minor, bl.control_action,
                   b.period_start, b.period_end
            FROM projects.project_budget b
            JOIN projects.budget_line bl ON bl.budget_id = b.id
            WHERE b.company_id = $1
              AND b.project_id = $2
              AND b.status = 'APPROVED'
              AND b.period_start <= $3
              AND b.period_end >= $3
              AND bl.account_id = $4
              AND bl.cost_center_id IS NOT DISTINCT FROM $5
            ORDER BY b.id, bl.id
            FOR UPDATE OF b
            "#,
        )
        .bind(company_id)
        .bind(project_id)
        .bind(posting_date)
        .bind(line.account_id)
        .bind(line.cost_center_id)
        .fetch_all(&mut *conn)
        .await?;

        for (budget_id, version_no, amount, control_action, period_start, period_end) in budgets {
            let actuals = sqlx::query_scalar::<_, i64>(
                r#"
                SELECT COALESCE(SUM(jl.debit_minor), 0)::bigint
                FROM accounting.journal_line jl
                JOIN accounting.journal_entry je ON je.id = jl.journal_id
                WHERE je.company_id = $1
                  AND je.status = 'POSTED'
                  AND je.posting_date BETWEEN $2 AND $3
                  AND jl.project_id = $4
                  AND jl.cost_center_id IS NOT DISTINCT FROM $5
                  AND jl.account_id = $6
                "#,
            )
            .bind(company_id)
            .bind(period_start)
            .bind(period_end)
            .bind(project_id)
            .bind(line.cost_center_id)
            .bind(line.account_id)
            .fetch_one(&mut *conn)
            .await?;

            let projected = actuals.checked_add(line.debit.0).ok_or_else(|| {
                AppError::BudgetExceeded("budget amount overflow".to_string())
            })?;
            if projected <= amount {
                continue;
            }
            let over = projected - amount;
            match control_action.as_str() {
                "STOP" => {
                    return Err(AppError::BudgetExceeded(format!(
                        "budget STOP: project {project_id}, budget version {version_no}, account {} exceeds its limit by {over} minor units",
                        line.account_id
                    )));
                }
                "WARN" => tracing::warn!(
                    company_id = %company_id,
                    project_id = %project_id,
                    budget_id = %budget_id,
                    budget_version = version_no,
                    account_id = %line.account_id,
                    actuals = actuals,
                    debit = line.debit.0,
                    budget = amount,
                    over_budget = over,
                    "project expense exceeds budget (WARN; posting allowed)"
                ),
                "IGNORE" => {}
                other => return Err(AppError::Validation(format!(
                    "unsupported persisted budget control action {other}"
                ))),
            }
        }
    }
    Ok(())
}

struct InsertEntry<'a> {
    company_id: Uuid,
    journal_no: &'a str,
    journal_type: &'a str,
    posting_date: NaiveDate,
    period_id: Uuid,
    source_type: &'a str,
    source_id: Option<Uuid>,
    reversal_of_id: Option<Uuid>,
    description: &'a str,
    currency: &'a str,
    total_debit: i64,
    total_credit: i64,
}

async fn insert_entry(conn: &mut PgConnection, e: InsertEntry<'_>) -> AppResult<JournalEntry> {
    let entry = sqlx::query_as::<_, JournalEntry>(
        r#"
        INSERT INTO accounting.journal_entry
            (company_id, journal_no, journal_type, posting_date, period_id, status,
             source_type, source_id, reversal_of_id, description, currency,
             total_debit_minor, total_credit_minor, posted_at, posted_by)
        VALUES ($1, $2, $3, $4, $5, 'DRAFT', $6, $7, $8, $9, $10, $11, $12, NULL, NULL)
        RETURNING id, company_id, journal_no, journal_type, posting_date, period_id,
                  status, source_type, source_id, reversal_of_id, description,
                  currency, total_debit_minor, total_credit_minor, posted_at,
                  posted_by, created_at, version
        "#,
    )
    .bind(e.company_id)
    .bind(e.journal_no)
    .bind(e.journal_type)
    .bind(e.posting_date)
    .bind(e.period_id)
    .bind(e.source_type)
    .bind(e.source_id)
    .bind(e.reversal_of_id)
    .bind(e.description)
    .bind(e.currency)
    .bind(e.total_debit)
    .bind(e.total_credit)
    .fetch_one(conn)
    .await?;
    Ok(entry)
}

async fn mark_entry_posted(
    conn: &mut PgConnection,
    company_id: Uuid,
    journal_id: Uuid,
    actor_id: Uuid,
) -> AppResult<()> {
    let result = sqlx::query(
        r#"
        UPDATE accounting.journal_entry
        SET status = 'POSTED', posted_at = now(), posted_by = $3, version = version + 1
        WHERE company_id = $1 AND id = $2 AND status = 'DRAFT'
        "#,
    )
    .bind(company_id)
    .bind(journal_id)
    .bind(actor_id)
    .execute(&mut *conn)
    .await?;

    if result.rows_affected() != 1 {
        return Err(AppError::Conflict(
            "journal could not transition from DRAFT to POSTED".to_string(),
        ));
    }
    Ok(())
}

async fn insert_lines(
    conn: &mut PgConnection,
    company_id: Uuid,
    journal_id: Uuid,
    currency: &str,
    lines: &[ResolvedLine],
) -> AppResult<()> {
    for (idx, line) in lines.iter().enumerate() {
        sqlx::query(
            r#"
            INSERT INTO accounting.journal_line
                (company_id, journal_id, line_no, account_id, debit_minor, credit_minor,
                 project_id, cost_center_id, party_type, party_id, description,
                 currency, fx_rate)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
            "#,
        )
        .bind(company_id)
        .bind(journal_id)
        .bind((idx + 1) as i32)
        .bind(line.account_id)
        .bind(line.debit.0)
        .bind(line.credit.0)
        .bind(line.project_id)
        .bind(line.cost_center_id)
        .bind(line.party_type.as_deref())
        .bind(line.party_id)
        .bind(line.description.as_deref())
        .bind(currency)
        .bind(Decimal::ONE)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

pub async fn next_sequence(
    conn: &mut PgConnection,
    company_id: Uuid,
    key: &str,
    prefix: &str,
    padding: i32,
) -> AppResult<String> {
    let row = sqlx::query_as::<_, (i64, String, i32)>(
        r#"
        INSERT INTO core.sequence (company_id, key, next_value, prefix, padding)
        VALUES ($1, $2, 2, $3, $4::smallint)
        ON CONFLICT (company_id, key)
        DO UPDATE SET next_value = core.sequence.next_value + 1
        RETURNING next_value - 1, COALESCE(prefix, ''), padding::int
        "#,
    )
    .bind(company_id)
    .bind(key)
    .bind(prefix)
    .bind(padding as i16)
    .fetch_one(&mut *conn)
    .await?;

    let (value, prefix, padding) = row;
    Ok(format!("{prefix}{value:0width$}", width = padding.max(0) as usize))
}

pub async fn load(
    conn: &mut PgConnection,
    company_id: Uuid,
    journal_id: Uuid,
) -> AppResult<PostedJournal> {
    let entry = sqlx::query_as::<_, JournalEntry>(
        r#"
        SELECT id, company_id, journal_no, journal_type, posting_date, period_id,
               status, source_type, source_id, reversal_of_id, description,
               currency, total_debit_minor, total_credit_minor, posted_at,
               posted_by, created_at, version
        FROM accounting.journal_entry
        WHERE company_id = $1 AND id = $2
        "#,
    )
    .bind(company_id)
    .bind(journal_id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("journal {journal_id}")))?;

    let lines = load_lines(&mut *conn, journal_id).await?;
    Ok(PostedJournal { entry, lines })
}

pub async fn load_lines(
    conn: &mut PgConnection,
    journal_id: Uuid,
) -> AppResult<Vec<JournalLine>> {
    let rows = sqlx::query_as::<_, JournalLine>(
        r#"
        SELECT jl.id, jl.journal_id, jl.line_no, jl.account_id,
               a.code AS account_code, a.name AS account_name,
               jl.debit_minor, jl.credit_minor, jl.project_id,
               jl.cost_center_id, jl.party_type, jl.party_id,
               jl.description, jl.currency
        FROM accounting.journal_line jl
        JOIN accounting.account a ON a.id = jl.account_id
        WHERE jl.journal_id = $1
        ORDER BY jl.line_no
        "#,
    )
    .bind(journal_id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows)
}

/// Verify that a posted source journal reconciles both internally and to
/// the source document's expected amount. Balanced-but-wrong journals must not
/// be reversed because their compensating entry would preserve the wrong GL
/// amount while mutating the source subledger.
pub async fn verify_source_journal_amount(
    conn: &mut PgConnection,
    company_id: Uuid,
    journal_id: Uuid,
    expected_amount_minor: i64,
) -> AppResult<()> {
    let expected = expected_amount_minor.checked_abs().ok_or_else(|| {
        AppError::Conflict("source document amount is outside the supported money range".into())
    })?;
    let header = sqlx::query_as::<_, (String, i64, i64)>(
        r#"
        SELECT status, total_debit_minor, total_credit_minor
        FROM accounting.journal_entry
        WHERE company_id = $1 AND id = $2
        FOR UPDATE
        "#,
    )
    .bind(company_id)
    .bind(journal_id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::Conflict("source journal is missing; manual reconciliation required".into()))?;

    let (line_count, line_debit, line_credit) = sqlx::query_as::<_, (i64, i64, i64)>(
        r#"
        SELECT COUNT(*)::bigint,
               COALESCE(SUM(debit_minor), 0)::bigint,
               COALESCE(SUM(credit_minor), 0)::bigint
        FROM accounting.journal_line
        WHERE company_id = $1 AND journal_id = $2
        "#,
    )
    .bind(company_id)
    .bind(journal_id)
    .fetch_one(&mut *conn)
    .await?;

    if header.0 != "POSTED" || line_count < 2 {
        return Err(AppError::Conflict(
            "source journal is not a complete posted journal; manual reconciliation required".into(),
        ));
    }
    validate_journal_totals(header.1, header.2, line_debit, line_credit)?;
    if header.1 != expected || header.2 != expected {
        return Err(AppError::Conflict(
            "source journal amount does not reconcile with the source document; manual reconciliation required".into(),
        ));
    }
    Ok(())
}

/// Reverse a posted journal by posting an equal-and-opposite journal. The
/// original stays visible with status REVERSED.
fn validate_journal_totals(
    header_debit: i64,
    header_credit: i64,
    line_debit: i64,
    line_credit: i64,
) -> AppResult<()> {
    if header_debit != header_credit {
        return Err(AppError::Conflict(
            "posted journal is not balanced; manual reconciliation required".into(),
        ));
    }
    if header_debit != line_debit || header_credit != line_credit {
        return Err(AppError::Conflict(
            "posted journal header totals do not reconcile with its immutable journal lines; manual reconciliation required".into(),
        ));
    }
    Ok(())
}

fn validate_reversal_line_count(line_count: usize) -> AppResult<()> {
    if line_count < 2 {
        return Err(AppError::Conflict(
            "posted journal has fewer than two lines; manual reconciliation required".into(),
        ));
    }
    Ok(())
}

pub async fn reverse(
    conn: &mut PgConnection,
    company_id: Uuid,
    actor_id: Uuid,
    journal_id: Uuid,
    reversal_date: NaiveDate,
    reason: &str,
) -> AppResult<PostedJournal> {
    let original = sqlx::query_as::<_, JournalEntry>(
        r#"
        SELECT id, company_id, journal_no, journal_type, posting_date, period_id,
               status, source_type, source_id, reversal_of_id, description,
               currency, total_debit_minor, total_credit_minor, posted_at,
               posted_by, created_at, version
        FROM accounting.journal_entry
        WHERE company_id = $1 AND id = $2
        FOR UPDATE
        "#,
    )
    .bind(company_id)
    .bind(journal_id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("journal {journal_id}")))?;

    if original.status != "POSTED" {
        return Err(AppError::AlreadyReversed(original.journal_no));
    }
    let already = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM accounting.journal_entry WHERE reversal_of_id = $1)",
    )
    .bind(journal_id)
    .fetch_one(&mut *conn)
    .await?;
    if already {
        return Err(AppError::AlreadyReversed(original.journal_no));
    }

    // Equipment issues depend on the stock-issue journal remaining posted.
    // The journal row is already locked FOR UPDATE above, which serializes this
    // check against equipment-issue creation (that path locks the journal FOR SHARE).
    let protects_equipment_issue = sqlx::query_scalar::<_, bool>(
        r#"
        SELECT EXISTS (
            SELECT 1
            FROM inventory.stock_move sm
            JOIN inventory.equipment_issue ei
              ON ei.company_id = sm.company_id AND ei.stock_move_id = sm.id
            WHERE sm.company_id = $1 AND sm.journal_id = $2
              AND ei.reversed_at IS NULL
        )
        "#,
    )
    .bind(company_id)
    .bind(journal_id)
    .fetch_one(&mut *conn)
    .await?;
    if protects_equipment_issue {
        return Err(AppError::Conflict(
            "journal cannot be reversed while an equipment issue references its stock movement".into(),
        ));
    }

    let period = periods::resolve(&mut *conn, company_id, reversal_date).await?;
    let lines = load_lines(&mut *conn, journal_id).await?;
    validate_reversal_line_count(lines.len())?;
    let (line_debit, line_credit) = lines
        .iter()
        .try_fold((0_i64, 0_i64), |(debit, credit), line| {
            Some((
                debit.checked_add(line.debit_minor)?,
                credit.checked_add(line.credit_minor)?,
            ))
        })
        .ok_or_else(|| {
            AppError::Conflict("journal line totals overflow; manual reconciliation required".into())
        })?;
    validate_journal_totals(
        original.total_debit_minor,
        original.total_credit_minor,
        line_debit,
        line_credit,
    )?;

    let mut reverse_lines: Vec<ResolvedLine> = Vec::with_capacity(lines.len());
    for l in &lines {
        let account = accounts::by_id(&mut *conn, company_id, l.account_id).await?;
        reverse_lines.push(ResolvedLine {
            account_id: l.account_id,
            debit: MoneyMinor(l.credit_minor),
            credit: MoneyMinor(l.debit_minor),
            project_id: l.project_id,
            cost_center_id: l.cost_center_id,
            root_type: account.root_type.clone(),
            party_type: l.party_type.clone(),
            party_id: l.party_id,
            description: Some(format!("Reversal of {}", original.journal_no)),
        });
    }

    let journal_no = next_sequence(&mut *conn, company_id, "reversal", "RV-", 6).await?;
    let source_type = format!(
        "{}:REVERSAL",
        original.source_type.as_deref().unwrap_or("JOURNAL")
    );
    let description = if reason.trim().is_empty() {
        format!("Reversal of {}", original.journal_no)
    } else {
        format!("Reversal of {} — {}", original.journal_no, reason.trim())
    };

    let reversal = insert_entry(
        &mut *conn,
        InsertEntry {
            company_id,
            journal_no: &journal_no,
            journal_type: "REVERSAL",
            posting_date: reversal_date,
            period_id: period.id,
            source_type: &source_type,
            source_id: Some(original.id),
            reversal_of_id: Some(original.id),
            description: &description,
            currency: &original.currency,
            total_debit: original.total_credit_minor,
            total_credit: original.total_debit_minor,
        },
    )
    .await?;

    insert_lines(&mut *conn, original.company_id, reversal.id, &original.currency, &reverse_lines).await?;
    mark_entry_posted(&mut *conn, company_id, reversal.id, actor_id).await?;

    sqlx::query(
        "UPDATE accounting.journal_entry SET status = 'REVERSED', version = version + 1 WHERE company_id = $1 AND id = $2",
    )
    .bind(company_id)
    .bind(original.id)
    .execute(&mut *conn)
    .await?;

    let audit = yl_core::audit::AuditEvent::new("journal.reversed", "journal_entry")
        .entity(original.id)
        .reason(&description);
    yl_core::audit::record(&mut *conn, company_id, Some(actor_id), audit).await?;

    load(conn, company_id, reversal.id).await
}

#[cfg(test)]
mod reversal_integrity_tests {
    use super::{validate_journal_totals, validate_reversal_line_count};

    #[test]
    fn reversal_rejects_header_totals_that_disagree_with_journal_lines() {
        assert!(validate_journal_totals(100, 100, 100, 100).is_ok());
        assert!(validate_journal_totals(101, 101, 100, 100).is_err());
        assert!(validate_journal_totals(100, 100, 100, 99).is_err());
        assert!(validate_journal_totals(100, 99, 100, 99).is_err());
    }

    #[test]
    fn reversal_requires_at_least_two_journal_lines() {
        assert!(validate_reversal_line_count(2).is_ok());
        assert!(validate_reversal_line_count(1).is_err());
        assert!(validate_reversal_line_count(0).is_err());
    }
}
