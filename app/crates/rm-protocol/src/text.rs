//! Small text rules that JavaScript and Rust do not share by default.

/// `text.slice(0, max)` as JavaScript counts: in UTF-16 units. A character that
/// would be cut in half is left out.
pub fn js_slice(text: &str, max: usize) -> &str {
    let mut units = 0;
    for (index, character) in text.char_indices() {
        units += character.len_utf16();
        if units > max {
            return &text[..index];
        }
    }
    text
}

/// `text.slice(-max)`: the end, in UTF-16 units.
pub fn js_slice_end(text: &str, max: usize) -> &str {
    let mut units = 0;
    for (index, character) in text.char_indices().rev() {
        units += character.len_utf16();
        if units > max {
            return &text[index + character.len_utf8()..];
        }
    }
    text
}

/// `new Date(ms).toISOString()`.
pub fn iso_time(ms: i64) -> String {
    let (days, in_day) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    let (h, m, s, milli) = (in_day / 3_600_000, in_day / 60_000 % 60, in_day / 1000 % 60, in_day % 1000);
    format!("{year:04}-{month:02}-{day:02}T{h:02}:{m:02}:{s:02}.{milli:03}Z")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slices_as_javascript_counts() {
        assert_eq!(js_slice("abcdef", 3), "abc");
        assert_eq!(js_slice("ab", 3), "ab");
        assert_eq!(js_slice("é✓x", 2), "é✓");
        // An astral character is two units; it is not cut in half.
        assert_eq!(js_slice("a😀b", 2), "a");
        assert_eq!(js_slice("a😀b", 3), "a😀");
        assert_eq!(js_slice_end("abcdef", 2), "ef");
        assert_eq!(js_slice_end("ab", 5), "ab");
    }

    #[test]
    fn prints_times_as_the_old_worker_did() {
        assert_eq!(iso_time(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_time(1_700_000_000_000), "2023-11-14T22:13:20.000Z");
        assert_eq!(iso_time(1_709_251_199_999), "2024-02-29T23:59:59.999Z");
        assert_eq!(iso_time(1_798_329_600_123), "2026-12-27T00:00:00.123Z");
    }
}
