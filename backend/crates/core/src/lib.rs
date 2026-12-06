//! YakhshiLedger core crate.
//!
//! Shared primitives used by every module:
//!   - config (environment-loaded, fail-fast on missing secrets)
//!   - error model (AppError -> RFC 9457 problem details)
//!   - money (i64 minor units + Decimal for rates/quantities)
//!   - auth (sessions, password hashing, extractor)
//!   - audit (append-only audit events)
//!   - idempotency (Idempotency-Key handling)
//!   - ids (UUIDv7 primary keys, business number sequences)

pub mod account_role;
pub mod audit;
pub mod config;
pub mod errors;
pub mod idempotency;
pub mod money;
pub mod session;

pub use money::{percent_of_minor, Currency, MoneyMinor};
