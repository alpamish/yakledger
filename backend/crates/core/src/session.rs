//! Session and authentication primitives.
//!
//! - `AuthUser` is the authenticated actor extracted from the session cookie.
//!   It carries permissions and project scope.
//! - Password hashing uses Argon2id.
//! - Sessions are server-side rows; the browser only holds an HttpOnly cookie.

use crate::errors::{AppError, AppResult};
use argon2::{
    self, Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString,
};
use chrono::{Utc, Duration};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sqlx::{PgPool, Row};
use tracing::debug;
use uuid::Uuid;

/// Authenticated user extracted from a valid session.
#[derive(Debug, Clone)]
pub struct AuthUser {
    pub user_id: Uuid,
    pub company_id: Uuid,
    pub email: String,
    pub session_id: Uuid,
    pub is_super_admin: bool,
    pub permissions: PermissionSet,
    pub project_scope: ProjectScope,
}

impl AuthUser {
    /// Returns true when the user holds `permission`. Super admins hold all.
    pub fn has_permission(&self, permission: &str) -> bool {
        self.is_super_admin
            || self.permissions.contains(permission)
            || self.permissions.contains("*")
    }
}

/// Set of permissions held by the user (union of roles + direct grants/denies).
#[derive(Debug, Clone, Default)]
pub struct PermissionSet(pub Vec<String>);

impl PermissionSet {
    pub fn empty() -> Self {
        Self(Vec::new())
    }

    pub fn contains(&self, permission: &str) -> bool {
        self.0.iter().any(|p| p == permission)
    }
}

/// Project access scope. `all = true` means every project in the company.
#[derive(Debug, Clone, Default)]
pub struct ProjectScope {
    pub all: bool,
    pub ids: Vec<Uuid>,
}

impl ProjectScope {
    pub fn allows(&self, project_id: Uuid) -> bool {
        self.all || self.ids.contains(&project_id)
    }
}

/// Password hash output stored in the database.
#[derive(Debug, Serialize, Deserialize)]
pub struct PasswordHashStored(pub String);

/// Hash a plaintext password with Argon2id.
pub fn hash_password(password: &str) -> AppResult<String> {
    let argon2 = Argon2::default();
    let salt = SaltString::generate(&mut rand::thread_rng());
    let hash = argon2.hash_password(password.as_bytes(), &salt)?;
    Ok(hash.to_string())
}

/// Verify a plaintext password against a stored Argon2 hash.
pub fn verify_password(password: &str, stored_hash: &str) -> AppResult<bool> {
    let parsed = PasswordHash::new(stored_hash)?;
    Ok(Argon2::default().verify_password(password.as_bytes(), &parsed).is_ok())
}

/// Generate a random 256-bit session token (raw bytes).
pub fn generate_session_token() -> [u8; 32] {
    let mut token = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut token);
    token
}

/// Create a session row and return independent access and refresh tokens.
///
/// When `family_id` is `None` (login) a new refresh family is created. When
/// `Some` (refresh rotation) the new session joins the existing family so the
/// refresh-token rotation chain is preserved.
pub async fn create_session(
    pool: &PgPool,
    user_id: Uuid,
    company_id: Uuid,
    access_ttl: Duration,
    refresh_ttl: Duration,
    family_id: Option<Uuid>,
    ip_address: Option<std::net::IpAddr>,
    user_agent: Option<String>,
) -> AppResult<(Uuid, String, String)> {
    let session_id = Uuid::now_v7();
    let access_token_bytes = generate_session_token();
    let refresh_token_bytes = generate_session_token();
    let access_token_hex = hex::encode(access_token_bytes);
    let refresh_token_hex = hex::encode(refresh_token_bytes);
    // Store independent raw BLAKE3 digests for access and refresh credentials.
    let access_token_hash = blake3::hash(&access_token_bytes).as_bytes().to_vec();
    let token_hash = blake3::hash(&refresh_token_bytes).as_bytes().to_vec();
    let family_id = family_id.unwrap_or_else(Uuid::now_v7);
    let now = Utc::now();
    let access_expires_at = now + access_ttl;
    let expires_at = now + refresh_ttl;

    sqlx::query(
        r#"
        INSERT INTO core.session (id, user_id, company_id, token_hash, access_token_hash, family_id, created_at, access_expires_at, expires_at, ip_address, user_agent)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        "#,
    )
    .bind(session_id)
    .bind(user_id)
    .bind(company_id)
    .bind(token_hash)
    .bind(access_token_hash)
    .bind(family_id)
    .bind(now)
    .bind(access_expires_at)
    .bind(expires_at)
    .bind(ip_address.map(|ip| ip.to_string()))
    .bind(user_agent)
    .execute(pool)
    .await?;

    debug!(session_id = %session_id, user_id = %user_id, "session created");
    Ok((session_id, access_token_hex, refresh_token_hex))
}

/// Result of rotating a refresh credential.
#[derive(Debug)]
pub struct RotatedSession {
    pub user_id: Uuid,
    pub company_id: Uuid,
    pub access_token: String,
    pub refresh_token: String,
}

/// Atomically rotate a refresh token and issue independent access/refresh
/// credentials. A replay revokes every still-active session in the family.
pub async fn rotate_refresh_session(
    pool: &PgPool,
    refresh_token: &str,
    access_ttl: std::time::Duration,
    refresh_ttl: std::time::Duration,
) -> AppResult<RotatedSession> {
    let token_bytes = hex::decode(refresh_token).map_err(|_| AppError::Unauthorized)?;
    let token_hash = blake3::hash(&token_bytes).as_bytes().to_vec();

    let mut tx = pool.begin().await?;
    let family_id: Uuid = sqlx::query_scalar(
        "SELECT family_id FROM core.session WHERE token_hash = $1",
    )
    .bind(&token_hash)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::Unauthorized)?;

    // Serialize all refresh operations in this family. This prevents a
    // concurrent replay from racing between old-token revocation and insert.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(family_id.to_string())
        .execute(&mut *tx)
        .await?;

    let row = sqlx::query(
        r#"
        SELECT s.id, s.user_id, s.company_id, s.family_id, s.expires_at, s.revoked_at,
               u.status
        FROM core.session s
        JOIN core.app_user u ON u.id = s.user_id
        WHERE s.token_hash = $1
        FOR UPDATE OF s
        "#,
    )
    .bind(&token_hash)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::Unauthorized)?;

    let row_family_id: Uuid = row.try_get("family_id")?;
    if row_family_id != family_id {
        return Err(AppError::Unauthorized);
    }

    let revoked_at: Option<chrono::DateTime<Utc>> = row.try_get("revoked_at")?;
    if revoked_at.is_some() {
        sqlx::query(
            "UPDATE core.session SET revoked_at = $1 WHERE family_id = $2 AND revoked_at IS NULL",
        )
        .bind(Utc::now())
        .bind(family_id)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Err(AppError::Unauthorized);
    }

    let expires_at: chrono::DateTime<Utc> = row.try_get("expires_at")?;
    if expires_at <= Utc::now() {
        return Err(AppError::Unauthorized);
    }
    let status: String = row.try_get("status").unwrap_or_default();
    if status != "ACTIVE" {
        return Err(AppError::Unauthorized);
    }

    let user_id: Uuid = row.try_get("user_id")?;
    let company_id: Uuid = row.try_get("company_id")?;
    let old_session_id: Uuid = row.try_get("id")?;

    let revoked = sqlx::query(
        "UPDATE core.session SET revoked_at = $1 WHERE id = $2 AND revoked_at IS NULL",
    )
    .bind(Utc::now())
    .bind(old_session_id)
    .execute(&mut *tx)
    .await?;
    if revoked.rows_affected() != 1 {
        return Err(AppError::Unauthorized);
    }

    // Convert lifetimes after revocation but before insert. Any conversion or
    // insert error drops the transaction and rolls the old-session revocation
    // back, preserving the last usable refresh credential.
    let access_ttl = Duration::from_std(access_ttl)
        .map_err(|e| AppError::Internal(e.into()))?;
    let refresh_ttl = Duration::from_std(refresh_ttl)
        .map_err(|e| AppError::Internal(e.into()))?;

    let access_token_bytes = generate_session_token();
    let refresh_token_bytes = generate_session_token();
    let access_token = hex::encode(access_token_bytes);
    let refresh_token = hex::encode(refresh_token_bytes);
    let access_token_hash = blake3::hash(&access_token_bytes).as_bytes().to_vec();
    let refresh_token_hash = blake3::hash(&refresh_token_bytes).as_bytes().to_vec();
    let new_session_id = Uuid::now_v7();
    let now = Utc::now();

    sqlx::query(
        r#"
        INSERT INTO core.session
            (id, user_id, company_id, token_hash, access_token_hash, family_id,
             created_at, access_expires_at, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        "#,
    )
    .bind(new_session_id)
    .bind(user_id)
    .bind(company_id)
    .bind(refresh_token_hash)
    .bind(access_token_hash)
    .bind(family_id)
    .bind(now)
    .bind(now + access_ttl)
    .bind(now + refresh_ttl)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok(RotatedSession {
        user_id,
        company_id,
        access_token,
        refresh_token,
    })
}

/// Validate a session token hash and return the AuthUser if active and not expired.
pub async fn validate_session(
    pool: &PgPool,
    token: &str,
) -> AppResult<Option<(AuthUser, Uuid)>> {
    let token_bytes = hex::decode(token).map_err(|_| crate::errors::AppError::Unauthorized)?;
    let token_hash = blake3::hash(&token_bytes).as_bytes().to_vec();

    let row = sqlx::query(
        r#"
        SELECT s.id, s.user_id, s.company_id, s.access_expires_at, s.revoked_at,
               u.email, u.is_super_admin
        FROM core.session s
        JOIN core.app_user u ON u.id = s.user_id
        WHERE s.access_token_hash = $1
          AND s.revoked_at IS NULL
          AND s.access_expires_at > $2
          AND u.status = 'ACTIVE'
        "#,
    )
    .bind(token_hash)
    .bind(Utc::now())
    .fetch_optional(pool)
    .await?;

    let Some(row) = row else {
        return Ok(None);
    };

    let access_expires_at: chrono::DateTime<Utc> = row.try_get("access_expires_at")?;
    if access_expires_at <= Utc::now() {
        return Ok(None);
    }

    let user_id: Uuid = row.try_get("user_id")?;
    let is_super_admin: bool = row.try_get("is_super_admin")?;

    // Effective permissions = role grants + direct grants - direct denies.
    let permission_rows = sqlx::query_scalar::<_, String>(
        r#"
        (SELECT rp.permission_code
           FROM core.user_role ur
           JOIN core.role_permission rp ON rp.role_id = ur.role_id
          WHERE ur.user_id = $1
         UNION
         SELECT permission_code
           FROM core.user_permission_override
          WHERE user_id = $1 AND effect = 'GRANT')
        EXCEPT
        SELECT permission_code
          FROM core.user_permission_override
         WHERE user_id = $1 AND effect = 'DENY'
        "#,
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;

    let permissions = PermissionSet(permission_rows);

    // Project scope: super admins and holders of a global view permission see
    // every project; everyone else sees only projects they are a member of.
    let company_id: Uuid = row.try_get("company_id")?;

    let project_scope = if is_super_admin || permissions.contains("*") {
        ProjectScope { all: true, ids: Vec::new() }
    } else {
        // Membership lookup is part of authentication's authorization context.
        // A database error must fail session validation, never silently create
        // an empty (and potentially misleading) permission snapshot.
        let ids = sqlx::query_scalar::<_, Uuid>(
            r#"
            SELECT pm.project_id
              FROM projects.project_member pm
              JOIN projects.project p
                ON p.id = pm.project_id
               AND p.company_id = $2
             WHERE pm.user_id = $1
            "#,
        )
        .bind(user_id)
        .bind(company_id)
        .fetch_all(pool)
        .await?;
        ProjectScope { all: false, ids }
    };

    let auth_user = AuthUser {
        user_id,
        company_id,
        email: row.try_get("email")?,
        session_id: row.try_get("id")?,
        is_super_admin,
        permissions,
        project_scope,
    };

    Ok(Some((auth_user, row.try_get("id")?)))
}

/// Revoke a session (logout).
pub async fn revoke_session(pool: &PgPool, session_id: Uuid) -> AppResult<()> {
    sqlx::query(
        r#"
        UPDATE core.session
        SET revoked_at = $1
        WHERE id = $2 AND revoked_at IS NULL
        "#,
    )
    .bind(Utc::now())
    .bind(session_id)
    .execute(pool)
    .await?;
    Ok(())
}

/// Revoke an entire refresh family (used on refresh-token reuse detection).
pub async fn revoke_family(pool: &PgPool, family_id: Uuid) -> AppResult<()> {
    sqlx::query(
        r#"
        UPDATE core.session
        SET revoked_at = $1
        WHERE family_id = $2 AND revoked_at IS NULL
        "#,
    )
    .bind(Utc::now())
    .bind(family_id)
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(test)]
mod project_scope_tests {
    use super::ProjectScope;
    use uuid::Uuid;

    #[test]
    fn project_scope_allows_only_member_projects_unless_global() {
        let allowed = Uuid::new_v4();
        let denied = Uuid::new_v4();
        let scoped = ProjectScope { all: false, ids: vec![allowed] };
        assert!(scoped.allows(allowed));
        assert!(!scoped.allows(denied));

        let global = ProjectScope { all: true, ids: Vec::new() };
        assert!(global.allows(allowed));
        assert!(global.allows(denied));
    }

    #[test]
    fn empty_project_scope_denies_every_project() {
        let scope = ProjectScope { all: false, ids: Vec::new() };
        assert!(!scope.allows(Uuid::new_v4()));
    }
}
