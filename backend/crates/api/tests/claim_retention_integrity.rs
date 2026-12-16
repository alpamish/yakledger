//! PostgreSQL regression tests for retention-release idempotency and audit metadata.

use chrono::NaiveDate;
use sqlx::{postgres::PgPoolOptions, PgPool};
use uuid::Uuid;

async fn test_pool() -> Option<PgPool> {
    let Some(url) = std::env::var("YL_TEST_DATABASE_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
    else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED").as_deref() == Ok("1") {
            panic!("YL_TEST_DATABASE_REQUIRED is set but YL_TEST_DATABASE_URL is missing");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };
    Some(
        PgPoolOptions::new()
            .max_connections(4)
            .connect(&url)
            .await
            .expect("connect isolated PostgreSQL test database"),
    )
}

#[tokio::test]
async fn retention_releases_have_claim_scoped_idempotency_and_reversal_metadata() {
    let Some(pool) = test_pool().await else { return };
    let mut tx = pool.begin().await.expect("begin fixture transaction");
    let suffix = Uuid::now_v7().simple().to_string();

    let company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id",
    )
    .bind(format!("RET-{suffix}"))
    .bind(format!("Retention Integrity {suffix}"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert company");

    let project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency) VALUES ($1, $2, $3, 'AFN') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("P-{suffix}"))
    .bind("Retention Test Project")
    .fetch_one(&mut *tx)
    .await
    .expect("insert project");

    let partner_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.business_partner (company_id, party_type, display_name) VALUES ($1, 'UNCLASSIFIED', $2) RETURNING id",
    ).bind(company_id).bind("Retention Test Contractor").fetch_one(&mut *tx).await.expect("insert business partner");
    let contractor_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contractor (company_id, code, name, business_partner_id) VALUES ($1, $2, $3, $4) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("C-{suffix}"))
    .bind("Retention Test Contractor")
    .bind(partner_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert contractor");
    sqlx::query("INSERT INTO core.business_partner_role (company_id, business_partner_id, role_code) VALUES ($1, $2, 'CONTRACTOR')")
        .bind(company_id).bind(partner_id).execute(&mut *tx).await.expect("insert contractor role");
    sqlx::query("INSERT INTO core.business_partner_source_link (company_id, business_partner_id, source_system, source_type, source_id, link_status) VALUES ($1, $2, 'YAKLEDGER_RUST', 'CONTRACTOR', $3, 'LINKED')")
        .bind(company_id).bind(partner_id).bind(contractor_id.to_string()).execute(&mut *tx).await.expect("insert contractor source link");

    let contract_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO contractors.contract
            (company_id, contractor_id, project_id, contract_no, title, start_date)
        VALUES ($1, $2, $3, $4, 'Retention Test Contract', DATE '2026-01-01')
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(contractor_id)
    .bind(project_id)
    .bind(format!("CON-{suffix}"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert contract");

    let claim_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO contractors.claim
            (company_id, claim_no, contract_id, contractor_id, project_id,
             period_start, period_end, gross_minor, retention_minor, net_minor)
        VALUES ($1, $2, $3, $4, $5, DATE '2026-01-01', DATE '2026-01-31',
                500000, 50000, 450000)
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(format!("CLM-{suffix}"))
    .bind(contract_id)
    .bind(contractor_id)
    .bind(project_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert claim");

    let first_release_id = Uuid::now_v7();
    sqlx::query(
        r#"
        INSERT INTO contractors.retention_release
            (id, company_id, claim_id, release_date, amount_minor, idempotency_key)
        VALUES ($1, $2, $3, $4, 10000, 'release-part-1')
        "#,
    )
    .bind(first_release_id)
    .bind(company_id)
    .bind(claim_id)
    .bind(NaiveDate::from_ymd_opt(2026, 2, 1).unwrap())
    .execute(&mut *tx)
    .await
    .expect("insert first partial release");

    sqlx::query("SAVEPOINT duplicate_release_key")
        .execute(&mut *tx)
        .await
        .expect("create duplicate-key savepoint");
    let duplicate = sqlx::query(
        r#"
        INSERT INTO contractors.retention_release
            (company_id, claim_id, release_date, amount_minor, idempotency_key)
        VALUES ($1, $2, DATE '2026-02-02', 10000, 'release-part-1')
        "#,
    )
    .bind(company_id)
    .bind(claim_id)
    .execute(&mut *tx)
    .await;
    let is_unique_violation = matches!(
        duplicate,
        Err(sqlx::Error::Database(ref error)) if error.code().as_deref() == Some("23505")
    );
    assert!(is_unique_violation, "duplicate idempotency key must be rejected");
    sqlx::query("ROLLBACK TO SAVEPOINT duplicate_release_key")
        .execute(&mut *tx)
        .await
        .expect("recover after expected unique violation");

    sqlx::query(
        r#"
        INSERT INTO contractors.retention_release
            (id, company_id, claim_id, release_date, amount_minor, idempotency_key)
        VALUES ($1, $2, $3, DATE '2026-02-02', 15000, 'release-part-2')
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(company_id)
    .bind(claim_id)
    .execute(&mut *tx)
    .await
    .expect("a different partial release key is allowed");

    let (count, has_reversal_columns): (i64, bool) = sqlx::query_as(
        r#"
        SELECT COUNT(*)::bigint,
               bool_and(reversed_at IS NULL AND reversal_journal_id IS NULL)
        FROM contractors.retention_release
        WHERE company_id = $1 AND claim_id = $2
        "#,
    )
    .bind(company_id)
    .bind(claim_id)
    .fetch_one(&mut *tx)
    .await
    .expect("read retention releases and reversal metadata");

    assert_eq!(count, 2);
    assert!(has_reversal_columns);
    tx.rollback().await.expect("rollback retention fixture");
}
