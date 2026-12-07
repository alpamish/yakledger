//! Application configuration. Loaded from environment at startup.
//! Missing required secrets cause a fail-fast error — no fallback secrets.

use serde::Deserialize;
use std::env;
use std::time::Duration;
use tracing::info;

#[derive(Debug, Clone, Deserialize)]
pub struct Config {
    pub environment: Environment,
    pub database_url: String,
    pub database_max_connections: u32,
    pub bind_addr: String,
    pub public_base_url: String,
    pub session_cookie_name: String,
    pub session_ttl: Duration,
    pub refresh_token_ttl: Duration,
    pub cookie_secure: bool,
    pub jwt_access_ttl: Duration,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub enum Environment {
    Development,
    Staging,
    Production,
}

impl Default for Environment {
    fn default() -> Self {
        Self::Development
    }
}

impl Config {
    pub fn load() -> anyhow::Result<Self> {
        // Load a local `.env` if present, without overriding real env vars.
        // Production injects real env vars; this exists for developer ergonomics.
        load_dotenv();

        let environment_name = env::var("YL_ENV")
            .map_err(|_| anyhow::anyhow!("YL_ENV is required; set development, staging, or production explicitly"))?;
        let environment = parse_environment(&environment_name)?;
        let cors_origins = env::var("YL_CORS_ORIGINS").ok();
        validate_production_cors_origins(&environment, cors_origins.as_deref())?;

        // Never silently connect to a fallback database. A typo or missing
        // deployment secret must stop startup rather than target an unintended DB.
        let database_url = env::var("DATABASE_URL")
            .map_err(|_| anyhow::anyhow!("DATABASE_URL is required; configure the PostgreSQL connection explicitly"))?;
        let database_max_connections: u32 = match env::var("YL_DB_MAX_CONNECTIONS") {
            Ok(value) => value.parse().map_err(|_| anyhow::anyhow!("YL_DB_MAX_CONNECTIONS must be a positive integer"))?,
            Err(_) => 10,
        };
        let bind_addr = env::var("YL_BIND_ADDR").unwrap_or_else(|_| "127.0.0.1:8080".to_string());
        let public_base_url = env::var("PUBLIC_BASE_URL")
            .unwrap_or_else(|_| "http://localhost:8080".to_string());
        let session_cookie_name =
            env::var("YL_SESSION_COOKIE").unwrap_or_else(|_| "yl_at".to_string());
        let session_ttl = parse_secs(env::var("YL_SESSION_TTL").ok().as_deref(), 15 * 60, "YL_SESSION_TTL")?;
        let refresh_token_ttl =
            parse_secs(env::var("YL_REFRESH_TTL").ok().as_deref(), 30 * 24 * 60 * 60, "YL_REFRESH_TTL")?;
        let cookie_secure = match env::var("YL_COOKIE_SECURE") {
            Ok(value) if value == "1" || value.eq_ignore_ascii_case("true") => true,
            Ok(value) if value == "0" || value.eq_ignore_ascii_case("false") => false,
            Ok(_) => anyhow::bail!("YL_COOKIE_SECURE must be true or false"),
            Err(_) => false,
        };
        let jwt_access_ttl = parse_secs(env::var("YL_JWT_ACCESS_TTL").ok().as_deref(), 15 * 60, "YL_JWT_ACCESS_TTL")?;

        let config = Self {
            environment,
            database_url,
            database_max_connections,
            bind_addr,
            public_base_url,
            session_cookie_name,
            session_ttl,
            refresh_token_ttl,
            cookie_secure,
            jwt_access_ttl,
        };

        config.validate()?;
        info!(
            "configuration loaded: env={:?} bind={} database_pooled={}",
            config.environment,
            config.bind_addr,
            config.database_max_connections > 0
        );
        Ok(config)
    }

    fn validate(&self) -> anyhow::Result<()> {
        if self.database_url.is_empty() {
            anyhow::bail!("DATABASE_URL is required");
        }
        if !self.database_url.starts_with("postgres://")
            && !self.database_url.starts_with("postgresql://")
        {
            anyhow::bail!("Rust backend DATABASE_URL must be a PostgreSQL URL");
        }
        if self.database_max_connections == 0 {
            anyhow::bail!("YL_DB_MAX_CONNECTIONS must be greater than zero");
        }
        if self.public_base_url.is_empty() {
            anyhow::bail!("PUBLIC_BASE_URL is required");
        }
        if self.session_ttl == Duration::ZERO {
            anyhow::bail!("YL_SESSION_TTL must be > 0");
        }
        if self.session_ttl > self.refresh_token_ttl {
            anyhow::bail!("YL_SESSION_TTL must not exceed YL_REFRESH_TTL");
        }
        if self.jwt_access_ttl == Duration::ZERO {
            anyhow::bail!("YL_JWT_ACCESS_TTL must be > 0");
        }
        if self.environment == Environment::Production {
            if !self.cookie_secure {
                anyhow::bail!("YL_COOKIE_SECURE must be enabled in production");
            }
            if !self.public_base_url.starts_with("https://") {
                anyhow::bail!("PUBLIC_BASE_URL must use HTTPS in production");
            }
        }
        Ok(())
    }
}

impl Default for Config {
    fn default() -> Self {
        Self {
            environment: Environment::Development,
            database_url: "postgresql://yl:yl@localhost:5432/yl".to_string(),
            database_max_connections: 10,
            bind_addr: "127.0.0.1:8080".to_string(),
            public_base_url: "http://localhost:8080".to_string(),
            session_cookie_name: "yl_at".to_string(),
            session_ttl: Duration::from_secs(15 * 60),
            refresh_token_ttl: Duration::from_secs(30 * 24 * 60 * 60),
            cookie_secure: false,
            jwt_access_ttl: Duration::from_secs(15 * 60),
        }
    }
}

fn parse_environment(value: &str) -> anyhow::Result<Environment> {
    match value.trim().to_ascii_lowercase().as_str() {
        "dev" | "development" => Ok(Environment::Development),
        "staging" => Ok(Environment::Staging),
        "prod" | "production" => Ok(Environment::Production),
        other => anyhow::bail!(
            "YL_ENV must be development, staging, or production (received '{other}')"
        ),
    }
}

fn validate_production_cors_origins(
    environment: &Environment,
    raw_origins: Option<&str>,
) -> anyhow::Result<()> {
    if *environment != Environment::Production {
        return Ok(());
    }
    let raw_origins = raw_origins.ok_or_else(|| {
        anyhow::anyhow!("YL_CORS_ORIGINS must be explicitly configured in production")
    })?;
    let origins: Vec<&str> = raw_origins
        .split(',')
        .map(str::trim)
        .filter(|origin| !origin.is_empty())
        .collect();
    if origins.is_empty()
        || origins.iter().any(|origin| {
            let authority = origin.strip_prefix("https://").unwrap_or("");
            authority.is_empty()
                || authority.contains('/')
                || authority.contains('?')
                || authority.contains('#')
                || authority.contains('@')
                || origin.contains('*')
        })
    {
        anyhow::bail!(
            "production YL_CORS_ORIGINS must contain explicit HTTPS origins without paths or wildcards"
        );
    }
    Ok(())
}

fn parse_secs(value: Option<&str>, default_secs: u64, name: &str) -> anyhow::Result<Duration> {
    let seconds = match value {
        Some(raw) => raw
            .parse::<u64>()
            .map_err(|_| anyhow::anyhow!("{name} must be a non-negative integer"))?,
        None => default_secs,
    };
    Ok(Duration::from_secs(seconds))
}

/// Minimal `.env` loader (no external crate). Looks in the current directory
/// and the workspace's `backend/` directory. Existing env vars win.
fn load_dotenv() {
    let candidates = [".env", "../.env", "backend/.env", "../../.env"];
    for path in candidates {
        let Ok(contents) = std::fs::read_to_string(path) else {
            continue;
        };
        for raw in contents.lines() {
            let line = raw.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let Some((key, value)) = line.split_once('=') else {
                continue;
            };
            let key = key.trim();
            let value = value
                .trim()
                .trim_matches('"')
                .trim_matches('\'');
            if !key.is_empty() && std::env::var_os(key).is_none() {
                // SAFETY: called once during single-threaded startup, before
                // any worker threads read the environment.
                unsafe { std::env::set_var(key, value) };
            }
        }
        break;
    }
}


#[cfg(test)]
mod security_config_tests {
    use super::{Config, Environment};

    fn production_config(cookie_secure: bool, public_base_url: &str) -> Config {
        Config {
            environment: Environment::Production,
            cookie_secure,
            public_base_url: public_base_url.to_string(),
            ..Config::default()
        }
    }

    #[test]
    fn production_rejects_insecure_auth_cookies() {
        let config = production_config(false, "https://ledger.example.com");
        let error = config.validate().expect_err("production must require Secure cookies");
        assert!(error.to_string().contains("YL_COOKIE_SECURE"));
    }

    #[test]
    fn production_rejects_non_https_public_url() {
        let config = production_config(true, "http://ledger.example.com");
        let error = config.validate().expect_err("production must require HTTPS");
        assert!(error.to_string().contains("HTTPS"));
    }

    #[test]
    fn production_accepts_secure_cookies_and_https_url() {
        let config = production_config(true, "https://ledger.example.com");
        assert!(config.validate().is_ok());
    }

    #[test]
    fn development_keeps_local_http_and_insecure_cookie_defaults() {
        assert!(Config::default().validate().is_ok());
        assert_eq!(Config::default().bind_addr, "127.0.0.1:8080");
    }

    #[test]
    fn environment_names_must_be_explicit_and_known() {
        assert_eq!(super::parse_environment("development").unwrap(), Environment::Development);
        assert_eq!(super::parse_environment("production").unwrap(), Environment::Production);
        assert_eq!(super::parse_environment("staging").unwrap(), Environment::Staging);
        assert!(super::parse_environment("").is_err());
        assert!(super::parse_environment("prodution").is_err());
    }

    #[test]
    fn production_requires_explicit_https_cors_origins() {
        assert!(super::validate_production_cors_origins(&Environment::Production, None).is_err());
        assert!(super::validate_production_cors_origins(
            &Environment::Production,
            Some("https://app.example.com,*")
        ).is_err());
        assert!(super::validate_production_cors_origins(
            &Environment::Production,
            Some("http://app.example.com")
        ).is_err());
        assert!(super::validate_production_cors_origins(
            &Environment::Production,
            Some("https://app.example.com,https://admin.example.com")
        ).is_ok());
    }

    #[test]
    fn database_url_must_target_postgresql() {
        let mut config = Config::default();
        config.database_url = "file:./db.sqlite".to_string();
        assert!(config.validate().unwrap_err().to_string().contains("PostgreSQL"));
    }
}
