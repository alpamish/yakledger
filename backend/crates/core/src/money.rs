//! Money types for YakhshiLedger.
//!
//! Posted amounts are `i64` minor units (e.g. 1 AFN = 100 minor units).
//! `rust_decimal::Decimal` is used for rates, quantities, percentages, and FX.
//! `f64` is forbidden in financial paths.

use rust_decimal::prelude::{FromPrimitive, ToPrimitive};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use std::fmt;

/// Number of minor units per major unit for AFN (2 decimal places).
pub const MINOR_PER_UNIT: i64 = 100;

/// Currency code (ISO 4217). AFN is the v1 operating currency.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Currency {
    AFN,
    USD,
    EUR,
}

impl Currency {
    pub fn code(&self) -> &'static str {
        match self {
            Currency::AFN => "AFN",
            Currency::USD => "USD",
            Currency::EUR => "EUR",
        }
    }

    /// Minor units per major unit for this currency.
    pub fn minor_per_unit(&self) -> i64 {
        match self {
            Currency::AFN => 100,
            Currency::USD => 100,
            Currency::EUR => 100,
        }
    }

    pub fn from_code(code: &str) -> Option<Self> {
        match code {
            "AFN" => Some(Currency::AFN),
            "USD" => Some(Currency::USD),
            "EUR" => Some(Currency::EUR),
            _ => None,
        }
    }
}

impl fmt::Display for Currency {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}

/// Amount in minor units. This is the canonical financial amount type.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize,
)]
#[serde(transparent)]
pub struct MoneyMinor(pub i64);

impl MoneyMinor {
    pub const ZERO: Self = Self(0);

    pub fn new(minor: i64) -> Self {
        Self(minor)
    }

    pub fn from_major(amount: f64, currency: Currency) -> Result<Self, MoneyError> {
        let decimal = Decimal::from_f64(amount).ok_or(MoneyError::InvalidDecimal)?;
        Self::from_decimal(decimal, currency)
    }

    pub fn from_decimal(value: Decimal, currency: Currency) -> Result<Self, MoneyError> {
        let scaled = value * Decimal::from(currency.minor_per_unit());
        let rounded = rounded_to_zero(scaled)?;
        let minor = rounded
            .to_i64()
            .ok_or(MoneyError::Overflow)?;
        Ok(Self(minor))
    }

    pub fn to_decimal(self, currency: Currency) -> Decimal {
        Decimal::from(self.0) / Decimal::from(currency.minor_per_unit())
    }

    pub fn is_positive(self) -> bool {
        self.0 > 0
    }

    pub fn is_zero(self) -> bool {
        self.0 == 0
    }

    pub fn checked_add(self, other: Self) -> Result<Self, MoneyError> {
        self.0
            .checked_add(other.0)
            .map(Self)
            .ok_or(MoneyError::Overflow)
    }

    pub fn checked_sub(self, other: Self) -> Result<Self, MoneyError> {
        self.0
            .checked_sub(other.0)
            .map(Self)
            .ok_or(MoneyError::Overflow)
    }

    pub fn checked_neg(self) -> Result<Self, MoneyError> {
        self.0.checked_neg().map(Self).ok_or(MoneyError::Overflow)
    }

    pub fn abs(self) -> Self {
        Self(self.0.abs())
    }
}

/// Apply a percentage (for example `10.0000` for ten percent) to a minor-unit
/// amount. The result is rounded half away from zero to a whole minor unit.
/// This keeps rates in `Decimal` and posted money in `i64`.
pub fn percent_of_minor(amount_minor: i64, percent: Decimal) -> Result<i64, MoneyError> {
    if percent < Decimal::ZERO {
        return Err(MoneyError::InvalidDecimal);
    }
    let value = Decimal::from(amount_minor) * percent / Decimal::ONE_HUNDRED;
    value
        .round_dp_with_strategy(0, rust_decimal::RoundingStrategy::MidpointAwayFromZero)
        .to_i64()
        .ok_or(MoneyError::Overflow)
}

impl fmt::Display for MoneyMinor {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} minor", self.0)
    }
}

impl std::ops::Add for MoneyMinor {
    type Output = Result<Self, MoneyError>;
    fn add(self, rhs: Self) -> Self::Output {
        self.checked_add(rhs)
    }
}

impl std::ops::Sub for MoneyMinor {
    type Output = Result<Self, MoneyError>;
    fn sub(self, rhs: Self) -> Self::Output {
        self.checked_sub(rhs)
    }
}

fn rounded_to_zero(value: Decimal) -> Result<Decimal, MoneyError> {
    // Round half away from zero to minor units.
    Ok(value.round_dp_with_strategy(
        0,
        rust_decimal::RoundingStrategy::MidpointAwayFromZero,
    ))
}

/// Errors in money conversion.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum MoneyError {
    #[error("cannot convert f64 to decimal")]
    InvalidDecimal,
    #[error("amount overflows i64 minor units")]
    Overflow,
    #[error("invalid currency")]
    InvalidCurrency,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn minor_rounds_exactly() {
        // 12.34 AFN -> 1234 minor units.
        let m = MoneyMinor::from_decimal(Decimal::new(1234, 2), Currency::AFN).unwrap();
        assert_eq!(m, MoneyMinor(1234));
    }

    #[test]
    fn from_major_rounds_half_up() {
        // 10.005 AFN -> 1001 minor (half up)
        let m = MoneyMinor::from_major(10.005, Currency::AFN).unwrap();
        assert_eq!(m, MoneyMinor(1001));
    }

    #[test]
    fn allocation_sums_exactly() {
        let total = MoneyMinor(1000);
        let parts = allocate_minor(total.0, &[Decimal::ONE, Decimal::ONE, Decimal::ONE]);
        let sum: i64 = parts.iter().sum();
        assert_eq!(sum, total.0);
    }

    fn allocate_minor(total: i64, weights: &[Decimal]) -> Vec<i64> {
        let sum: Decimal = weights.iter().sum();
        let mut out = Vec::with_capacity(weights.len());
        let mut assigned: i64 = 0;
        for (i, w) in weights.iter().enumerate() {
            if i == weights.len() - 1 {
                out.push(total - assigned);
            } else {
                let part = (Decimal::from(total) * w / sum)
                    .round_dp_with_strategy(0, rust_decimal::RoundingStrategy::MidpointAwayFromZero);
                let part = part.to_i64().unwrap_or(0);
                assigned += part;
                out.push(part);
            }
        }
        out
    }

    #[test]
    fn percent_of_minor_rounds_half_away_from_zero() {
        // 10% of 2,000,000 minor units is exactly 200,000.
        assert_eq!(percent_of_minor(2_000_000, Decimal::new(10, 0)).unwrap(), 200_000);
        // 10% of 12,345 is 1,234.5 -> 1,235.
        assert_eq!(percent_of_minor(12_345, Decimal::new(10, 0)).unwrap(), 1_235);
        // Fractional rates are supported: 12.5% of 801 = 100.125 -> 100.
        assert_eq!(percent_of_minor(801, Decimal::new(125, 1)).unwrap(), 100);
    }

    #[test]
    fn percent_of_minor_rejects_negative_rates() {
        assert!(percent_of_minor(1_000, Decimal::new(-1, 0)).is_err());
    }

    #[test]
    fn percent_of_minor_handles_zero() {
        assert_eq!(percent_of_minor(0, Decimal::new(10, 0)).unwrap(), 0);
        assert_eq!(percent_of_minor(1_000, Decimal::ZERO).unwrap(), 0);
    }
}
