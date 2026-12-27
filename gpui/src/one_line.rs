//! One line of text that ends with "…" when it is wider than its box, for titles, paths and other one-line texts.
//!
//! gpui 0.2.2 has two ways, and neither is right for these:
//!   - `truncate()` only clips. With `whitespace_nowrap`, a text element keeps its first measurement, which layout
//!     asks for before the width is known (`MinContent`), so the "…" is never made.
//!   - `text_ellipsis().line_clamp(1)` makes one, but where it cuts comes from adding up the widths of single `char`s.
//!     Mixed Japanese and Latin text is shaped wider than that sum, so the "…" itself can be clipped; and a flag or a
//!     family emoji is cut inside.
//!
//! gpui's own "…" can also crash the app: `truncate_line` shortens the element's text runs and leaves them so. When the
//! same text is measured again at another width, the runs no longer match it, and their end can fall inside a Japanese
//! character ("not a char boundary"). So no text here uses it. gpui 0.3.0 cuts a copy of the runs instead.
//!
//! So this element shapes the text itself, and cuts it in `prepaint`, when its final width is known.

use gpui::{
    px, size, App, AvailableSpace, Bounds, Element, ElementId, GlobalElementId, InspectorElementId, IntoElement,
    LayoutId, Pixels, ShapedLine, SharedString, Style, Window,
};
use unicode_segmentation::UnicodeSegmentation;

/// `text` as it is when it fits in `max`, else its longest start that fits together with a "…", cut between grapheme
/// clusters (what a reader sees as one character). `width` measures a text. When not even one character fits, "…".
fn fit(text: &str, max: Pixels, width: impl Fn(&str) -> Pixels) -> String {
    if width(text) <= max {
        return text.to_string();
    }
    let cut = |end: usize| format!("{}…", text[..end].trim_end());
    let ends: Vec<usize> = text.grapheme_indices(true).map(|(start, _)| start).collect();
    // a longer start is a wider one, so a binary search: a few measurements even for a long title
    let fitting = ends.partition_point(|&end| width(&cut(end)) <= max);
    cut(fitting.checked_sub(1).map_or(0, |ix| ends[ix]))
}

/// The element. Its parent needs `overflow_hidden` (or `min_w_0`), so that it can be narrower than the text.
pub struct OneLine(SharedString);

pub fn one_line(text: impl Into<SharedString>) -> OneLine {
    let text = text.into();
    // shape_line takes one line only
    OneLine(if text.contains('\n') { text.replace('\n', " ").into() } else { text })
}

/// The text shaped in the style of the elements around it.
fn shape(text: SharedString, window: &Window) -> ShapedLine {
    let style = window.text_style();
    let run = style.to_run(text.len());
    window.text_system().shape_line(text, style.font_size.to_pixels(window.rem_size()), &[run], None)
}

impl IntoElement for OneLine {
    type Element = Self;
    fn into_element(self) -> Self::Element {
        self
    }
}

impl Element for OneLine {
    type RequestLayoutState = ();
    type PrepaintState = ShapedLine;

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, window: &mut Window,
                      _: &mut App) -> (LayoutId, ()) {
        // as wide as the whole text, or as the room there is
        let (whole, line_height) = (shape(self.0.clone(), window).width.ceil(), window.line_height());
        let id = window.request_measured_layout(Style::default(), move |known, available, _, _| {
            let width = known.width.unwrap_or(match available.width {
                AvailableSpace::Definite(room) => whole.min(room.max(px(0.))),
                _ => whole,
            });
            size(width, line_height)
        });
        (id, ())
    }

    fn prepaint(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, bounds: Bounds<Pixels>,
                _: &mut (), window: &mut Window, _: &mut App) -> ShapedLine {
        let text = fit(&self.0, bounds.size.width, |t| shape(t.to_string().into(), window).width);
        shape(text.into(), window)
    }

    fn paint(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, bounds: Bounds<Pixels>, _: &mut (),
             line: &mut ShapedLine, window: &mut Window, cx: &mut App) {
        // an error here is one text not drawn, as in gpui's own text element
        let _ = line.paint(bounds.origin, window.line_height(), window, cx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A stand-in for shaping: ASCII and "…" are 1 wide, every other character (a whole emoji too) 2.
    fn width(text: &str) -> Pixels {
        px(text.graphemes(true).map(|g| if g.is_ascii() || g == "…" { 1. } else { 2. }).sum())
    }

    fn fitted(text: &str, max: f32) -> String {
        fit(text, px(max), width)
    }

    #[test]
    fn a_text_that_fits_stays_as_it_is() {
        assert_eq!(fitted("", 0.), "");
        assert_eq!(fitted("title", 5.), "title");
        assert_eq!(fitted("題名 ab", 7.), "題名 ab");
    }

    #[test]
    fn a_text_that_does_not_fit_ends_with_an_ellipsis_within_the_width() {
        assert_eq!(fitted("a long title", 7.), "a long…");
        assert_eq!(fitted("a long title", 8.), "a long…"); // no space before the ellipsis
        assert_eq!(fitted("title", 1.), "…");
        assert_eq!(fitted("title", 0.), "…"); // nothing fits: the box clips it
        for title in ["収まらないタイトル mixed with 英数字 (6/10)", "国旗🇯🇵🇫🇷 と家族👨‍👩‍👧‍👦👨‍👩‍👧‍👦です"] {
            let whole = width(title) / px(1.);
            for max in 1..whole as usize {
                let text = fitted(title, max as f32);
                assert!(text.ends_with('…') && width(&text) <= px(max as f32), "{max}: {text}");
            }
        }
    }

    #[test]
    fn japanese_and_emoji_are_never_cut_inside() {
        assert_eq!(fitted("日本語のタイトル", 6.), "日本…"); // 5 wide: half of 語 would fit
        assert_eq!(fitted("か\u{3099}き\u{3099}く", 4.), "か\u{3099}…"); // a combining mark stays with its letter
        assert_eq!(fitted("🇯🇵🇫🇷🇯🇵", 5.), "🇯🇵🇫🇷…");
        assert_eq!(fitted("👨‍👩‍👧‍👦👨‍👩‍👧‍👦", 3.), "👨‍👩‍👧‍👦…");
        assert_eq!(fitted("👨‍👩‍👧‍👦👨‍👩‍👧‍👦", 2.), "…");
    }
}
