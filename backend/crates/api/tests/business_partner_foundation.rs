//! PostgreSQL integration tests for the Business Partner foundation.
//! Uses only YL_TEST_DATABASE_URL; never falls back to the runtime DATABASE_URL.

use sqlx::{PgPool, postgres::PgPoolOptions};
use uuid::Uuid;

async fn test_pool() -> Option<PgPool> {
    let Some(url) = std::env::var("YL_TEST_DATABASE_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
    else {
        let database_required = std::env::var("YL_TEST_DATABASE_REQUIRED")
            .map(|value| value == "1" || value.eq_ignore_ascii_case("true"))
            .unwrap_or(false);
        if database_required {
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

fn is_constraint_error(result: &Result<sqlx::postgres::PgQueryResult, sqlx::Error>, code: &str) -> bool {
    matches!(
        result,
        Err(sqlx::Error::Database(error)) if error.code().as_deref() == Some(code)
    )
}

#[tokio::test]
async fn business_partner_supports_multiple_roles_without_cross_company_links_or_auto_merge() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let mut tx = pool.begin().await.expect("begin fixture transaction");
    let suffix = Uuid::now_v7().simple().to_string();

    let company_a: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id",
    )
    .bind(format!("BP-A-{suffix}"))
    .bind(format!("Business Partner Test A {suffix}"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert company A");

    let company_b: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id",
    )
    .bind(format!("BP-B-{suffix}"))
    .bind(format!("Business Partner Test B {suffix}"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert company B");

    let partner_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO core.business_partner
            (company_id, party_type, display_name, tax_id)
        VALUES ($1, 'COMPANY', 'Shared Test Partner', $2)
        RETURNING id
        "#,
    )
    .bind(company_a)
    .bind(format!("TAX-{suffix}"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert canonical partner");

    sqlx::query(
        r#"
        INSERT INTO core.business_partner_role
            (company_id, business_partner_id, role_code, status)
        VALUES
            ($1, $2, 'CONTRACTOR', 'ACTIVE'),
            ($1, $2, 'SUPPLIER', 'ACTIVE')
        "#,
    )
    .bind(company_a)
    .bind(partner_id)
    .execute(&mut *tx)
    .await
    .expect("one partner can hold contractor and supplier roles");

    let contractor_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO contractors.contractor
            (company_id, code, name, business_partner_id)
        VALUES ($1, $2, 'Shared Test Partner', $3)
        RETURNING id
        "#,
    )
    .bind(company_a)
    .bind(format!("CTR-{suffix}"))
    .bind(partner_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert contractor role profile");

    let supplier_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO procurement.supplier
            (company_id, code, name, business_partner_id)
        VALUES ($1, $2, 'Shared Test Partner', $3)
        RETURNING id
        "#,
    )
    .bind(company_a)
    .bind(format!("SUP-{suffix}"))
    .bind(partner_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert supplier role profile");

    assert_ne!(contractor_id, supplier_id, "role profile IDs remain independent");
    let role_count: i64 = sqlx::query_scalar(
        "SELECT count(*)::bigint FROM core.business_partner_role WHERE company_id = $1 AND business_partner_id = $2",
    )
    .bind(company_a)
    .bind(partner_id)
    .fetch_one(&mut *tx)
    .await
    .expect("count partner roles");
    assert_eq!(role_count, 2);

    // Same names/tax IDs are not unique identity keys and do not auto-merge.
    let duplicate_candidate_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO core.business_partner
            (company_id, party_type, display_name, tax_id)
        VALUES ($1, 'UNCLASSIFIED', 'Shared Test Partner', $2)
        RETURNING id
        "#,
    )
    .bind(company_a)
    .bind(format!("TAX-{suffix}"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert separate same-name/tax candidate");
    assert_ne!(partner_id, duplicate_candidate_id);

    // A second contractor profile for the same partner is prohibited.
    sqlx::query("SAVEPOINT duplicate_contractor_profile")
        .execute(&mut *tx)
        .await
        .expect("savepoint duplicate profile");
    let duplicate_profile = sqlx::query(
        r#"
        INSERT INTO contractors.contractor
            (company_id, code, name, business_partner_id)
        VALUES ($1, $2, 'Duplicate Contractor Profile', $3)
        "#,
    )
    .bind(company_a)
    .bind(format!("CTR-DUP-{suffix}"))
    .bind(partner_id)
    .execute(&mut *tx)
    .await;
    assert!(
        is_constraint_error(&duplicate_profile, "23505"),
        "one partner may have only one contractor profile per company"
    );
    sqlx::query("ROLLBACK TO SAVEPOINT duplicate_contractor_profile")
        .execute(&mut *tx)
        .await
        .expect("rollback duplicate profile attempt");

    // A company-A contractor cannot reference a company-B partner.
    let foreign_partner_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO core.business_partner
            (company_id, party_type, display_name)
        VALUES ($1, 'PERSON', 'Foreign Partner')
        RETURNING id
        "#,
    )
    .bind(company_b)
    .fetch_one(&mut *tx)
    .await
    .expect("insert company-B partner");

    sqlx::query("SAVEPOINT cross_company_partner")
        .execute(&mut *tx)
        .await
        .expect("savepoint cross-company link");
    let cross_company = sqlx::query(
        r#"
        INSERT INTO contractors.contractor
            (company_id, code, name, business_partner_id)
        VALUES ($1, $2, 'Invalid Cross Company Contractor', $3)
        "#,
    )
    .bind(company_a)
    .bind(format!("CTR-X-{suffix}"))
    .bind(foreign_partner_id)
    .execute(&mut *tx)
    .await;
    assert!(
        is_constraint_error(&cross_company, "23503"),
        "composite FK must reject a partner from another company"
    );
    sqlx::query("ROLLBACK TO SAVEPOINT cross_company_partner")
        .execute(&mut *tx)
        .await
        .expect("rollback cross-company attempt");

    // Source identity is unique per source system/type/ID.
    sqlx::query(
        r#"
        INSERT INTO core.business_partner_source_link
            (company_id, business_partner_id, source_system, source_type, source_id)
        VALUES
            ($1, $2, 'TEST', 'CONTRACTOR', $3),
            ($1, $2, 'TEST', 'SUPPLIER', $4)
        "#,
    )
    .bind(company_a)
    .bind(partner_id)
    .bind(contractor_id.to_string())
    .bind(supplier_id.to_string())
    .execute(&mut *tx)
    .await
    .expect("insert source links");

    // A source record may be linked only once per source system/type/ID.
    sqlx::query("SAVEPOINT duplicate_source_link")
        .execute(&mut *tx)
        .await
        .expect("savepoint duplicate source link");
    let duplicate_source = sqlx::query(
        r#"
        INSERT INTO core.business_partner_source_link
            (company_id, business_partner_id, source_system, source_type, source_id)
        VALUES ($1, $2, 'TEST', 'CONTRACTOR', $3)
        "#,
    )
    .bind(company_a)
    .bind(partner_id)
    .bind(contractor_id.to_string())
    .execute(&mut *tx)
    .await;
    assert!(
        is_constraint_error(&duplicate_source, "23505"),
        "source system/type/ID must be unique within a company"
    );
    sqlx::query("ROLLBACK TO SAVEPOINT duplicate_source_link")
        .execute(&mut *tx)
        .await
        .expect("rollback duplicate source link attempt");

    // Audit actors must belong to the same company as the partner.
    let foreign_user_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO core.app_user (company_id, email, password_hash, full_name)
        VALUES ($1, $2, 'test-hash-not-for-login', 'Foreign Company User')
        RETURNING id
        "#,
    )
    .bind(company_b)
    .bind(format!("foreign-{suffix}@example.test"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert company-B audit actor");

    sqlx::query("SAVEPOINT cross_company_audit_actor")
        .execute(&mut *tx)
        .await
        .expect("savepoint cross-company audit actor");
    let cross_company_actor = sqlx::query(
        r#"
        INSERT INTO core.business_partner
            (company_id, party_type, display_name, created_by)
        VALUES ($1, 'PERSON', 'Invalid Audit Actor Partner', $2)
        "#,
    )
    .bind(company_a)
    .bind(foreign_user_id)
    .execute(&mut *tx)
    .await;
    assert!(
        is_constraint_error(&cross_company_actor, "23503"),
        "composite audit actor FK must reject a user from another company"
    );
    sqlx::query("ROLLBACK TO SAVEPOINT cross_company_audit_actor")
        .execute(&mut *tx)
        .await
        .expect("rollback cross-company audit actor attempt");

    let linked_sources: i64 = sqlx::query_scalar(
        "SELECT count(*)::bigint FROM core.business_partner_source_link WHERE company_id = $1 AND business_partner_id = $2",
    )
    .bind(company_a)
    .bind(partner_id)
    .fetch_one(&mut *tx)
    .await
    .expect("count source links");
    assert_eq!(linked_sources, 2);

    tx.rollback().await.expect("rollback fixture transaction");
}
