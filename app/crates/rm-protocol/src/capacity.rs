//! How many runners one machine may host (`shared/capacity.ts`).

use serde_json::Value;

pub const MIN_SLOTS: u8 = 1;
pub const MAX_SLOTS: u8 = 8;
pub const DEFAULT_SLOTS: u8 = 1;

/// A whole number from 1 to 8, as JSON carries it.
pub fn is_slot_count(value: &Value) -> bool {
    slot_count(value).is_some()
}

pub fn slot_count(value: &Value) -> Option<u8> {
    let number = value.as_f64()?;
    (number.fract() == 0.0 && number >= f64::from(MIN_SLOTS) && number <= f64::from(MAX_SLOTS)).then_some(number as u8)
}
