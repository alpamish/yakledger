//! YakhshiLedger accounting engine.
//!
//! Owns the chart of accounts, fiscal periods, the double-entry posting
//! pipeline, reversals, and the financial statements. The GL is the single
//! source of truth for every financial figure.

pub mod accounts;
pub mod model;
pub mod periods;
pub mod posting;
pub mod reconciliation;
pub mod reports;

pub use model::*;
