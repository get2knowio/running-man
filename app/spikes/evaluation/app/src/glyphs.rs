//! The eight menu bar glyphs: black with transparency only, so the system can
//! draw them as template images for a light or a dark menu bar, and told apart
//! by outline, never by colour (specs/007 data-model, "Indicator").
//!
//! Drawn here rather than loaded, so the evaluation has no asset to ship.

use rm_protocol::snapshot::IndicatorState;

/// Pixels along one side: 18 points at a scale of two.
pub const SIZE: u32 = 36;
pub const SCALE: f64 = 2.0;

const STROKE: f32 = 0.2;

fn ring(x: f32, y: f32, radius: f32) -> bool {
    ((x * x + y * y).sqrt() - radius).abs() <= STROKE / 2.0
}

fn disc(x: f32, y: f32, cx: f32, cy: f32, radius: f32) -> bool {
    (x - cx).powi(2) + (y - cy).powi(2) <= radius * radius
}

/// Within half a stroke of the line from `a` to `b`.
fn stroke(x: f32, y: f32, a: (f32, f32), b: (f32, f32)) -> bool {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let along = (((x - a.0) * dx + (y - a.1) * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
    let (nx, ny) = (a.0 + along * dx - x, a.1 + along * dy - y);
    nx * nx + ny * ny <= (STROKE / 2.0).powi(2)
}

fn triangle(x: f32, y: f32, a: (f32, f32), b: (f32, f32), c: (f32, f32)) -> bool {
    let side = |p: (f32, f32), q: (f32, f32)| (x - q.0) * (p.1 - q.1) - (p.0 - q.0) * (y - q.1);
    let (d1, d2, d3) = (side(a, b), side(b, c), side(c, a));
    !((d1 < 0.0 || d2 < 0.0 || d3 < 0.0) && (d1 > 0.0 || d2 > 0.0 || d3 > 0.0))
}

/// Whether the point (−1…1 on both axes, `y` downwards) is inked for this state.
fn inked(state: IndicatorState, x: f32, y: f32) -> bool {
    match state {
        // An open circle.
        IndicatorState::Idle => ring(x, y, 0.8),
        // A filled circle with a play triangle cut out.
        IndicatorState::Busy => disc(x, y, 0.0, 0.0, 0.9) && !triangle(x, y, (-0.3, -0.48), (-0.3, 0.48), (0.52, 0.0)),
        // Two vertical bars.
        IndicatorState::Held => (0.25..=0.6).contains(&x.abs()) && y.abs() <= 0.8,
        // A circle with a down arrow.
        IndicatorState::Draining => {
            ring(x, y, 0.85)
                || stroke(x, y, (0.0, -0.45), (0.0, 0.45))
                || stroke(x, y, (-0.32, 0.13), (0.0, 0.45))
                || stroke(x, y, (0.32, 0.13), (0.0, 0.45))
        }
        // Three dots.
        IndicatorState::Starting => [-0.66, 0.0, 0.66].iter().any(|cx| disc(x, y, *cx, 0.0, 0.2)),
        // A circle broken in two.
        IndicatorState::OutOfContact => ring(x, y, 0.8) && (x + y).abs() > 0.5,
        // A triangle with an exclamation mark.
        IndicatorState::NeedsYou => {
            let (top, left, right) = ((0.0, -0.85), (-0.92, 0.75), (0.92, 0.75));
            stroke(x, y, top, left)
                || stroke(x, y, left, right)
                || stroke(x, y, right, top)
                || stroke(x, y, (0.0, -0.3), (0.0, 0.2))
                || disc(x, y, 0.0, 0.48, 0.11)
        }
        // A circle with a diagonal stroke.
        IndicatorState::NotRunning => ring(x, y, 0.8) || stroke(x, y, (-0.85, 0.85), (0.85, -0.85)),
    }
}

/// How much of each pixel is inked, 0–255, row by row from the top.
pub fn coverage(state: IndicatorState, size: u32) -> Vec<u8> {
    const SAMPLES: u32 = 4;
    let mut cells = Vec::with_capacity((size * size) as usize);
    for row in 0..size {
        for column in 0..size {
            let mut hits = 0;
            for sub_y in 0..SAMPLES {
                for sub_x in 0..SAMPLES {
                    let at = |cell: u32, sub: u32| ((cell * SAMPLES + sub) as f32 + 0.5) / (size * SAMPLES) as f32 * 2.0 - 1.0;
                    if inked(state, at(column, sub_x), at(row, sub_y)) {
                        hits += 1;
                    }
                }
            }
            cells.push((hits * 255 / (SAMPLES * SAMPLES)) as u8);
        }
    }
    cells
}

/// RGBA: black, with the coverage as transparency. What a template image must be.
pub fn rgba(state: IndicatorState, size: u32) -> Vec<u8> {
    coverage(state, size).into_iter().flat_map(|alpha| [0, 0, 0, alpha]).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::demo::STATES;

    #[test]
    fn every_glyph_is_black_and_transparency_only_and_of_the_asked_size() {
        for state in STATES {
            let pixels = rgba(state, SIZE);
            assert_eq!(pixels.len(), (SIZE * SIZE * 4) as usize);
            assert!(pixels.chunks(4).all(|pixel| pixel[..3] == [0, 0, 0]), "{state:?} uses a colour");
            let inked = pixels.chunks(4).filter(|pixel| pixel[3] > 127).count();
            // Something to see, and not a blot.
            assert!((60..1100).contains(&inked), "{state:?}: {inked} of {} pixels inked", SIZE * SIZE);
        }
    }

    /// Told apart by outline: any two differ over a good part of the image, also with colour ignored.
    #[test]
    fn all_eight_differ_in_silhouette() {
        for (index, first) in STATES.iter().enumerate() {
            for second in &STATES[index + 1..] {
                let (a, b) = (coverage(*first, SIZE), coverage(*second, SIZE));
                let differing = a.iter().zip(&b).filter(|(a, b)| (**a > 127) != (**b > 127)).count();
                assert!(differing >= 90, "{first:?} and {second:?} differ in only {differing} pixels");
            }
        }
    }

    #[test]
    fn the_shapes_are_what_the_design_names() {
        let at = |state, x: f32, y: f32| inked(state, x, y);
        // Open circle: ink on the rim, none in the middle.
        assert!(at(IndicatorState::Idle, 0.8, 0.0) && !at(IndicatorState::Idle, 0.0, 0.0));
        // Filled, with the play triangle cut out of the middle.
        assert!(at(IndicatorState::Busy, -0.6, 0.0) && !at(IndicatorState::Busy, 0.0, 0.0) && !at(IndicatorState::Busy, 0.95, 0.95));
        // Two bars with a gap between them.
        assert!(at(IndicatorState::Held, -0.4, 0.5) && at(IndicatorState::Held, 0.4, -0.5) && !at(IndicatorState::Held, 0.0, 0.0));
        // The arrow's shaft inside the circle.
        assert!(at(IndicatorState::Draining, 0.0, 0.0) && at(IndicatorState::Draining, 0.85, 0.0));
        // Three separate dots.
        assert!(
            at(IndicatorState::Starting, -0.66, 0.0) && at(IndicatorState::Starting, 0.0, 0.0) && !at(IndicatorState::Starting, 0.33, 0.0)
        );
        // The circle is broken where the idle one is whole.
        let diagonal = 0.8 * std::f32::consts::FRAC_1_SQRT_2;
        assert!(at(IndicatorState::Idle, diagonal, -diagonal) && !at(IndicatorState::OutOfContact, diagonal, -diagonal));
        assert!(at(IndicatorState::OutOfContact, diagonal, diagonal));
        // The exclamation mark's dot, and nothing beside it.
        assert!(at(IndicatorState::NeedsYou, 0.0, 0.48) && !at(IndicatorState::NeedsYou, 0.3, 0.3));
        // The stroke through the middle of the circle.
        assert!(at(IndicatorState::NotRunning, 0.0, 0.0) && at(IndicatorState::NotRunning, 0.3, -0.3));
    }
}
