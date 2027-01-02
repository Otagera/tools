//! Colours, fonts and icons.

use std::sync::OnceLock;

use rune::{Color, El, Family, Icon, Shadow, SystemMaterial, TextStyle, el, icon};

pub struct Look {
    pub ink: Color,
    pub ink2: Color,
    pub ink3: Color,
    pub tint: Color,
    pub chip: Color,
    pub card: Color,
    pub line: Color,
    pub accent: Color,
    pub accent_ink: Color,
    pub green: Color,
    pub bad: Color,
    /// Behind words that match a search.
    pub mark: Color,
    /// Behind the selected row.
    pub pick: Color,
}

pub fn look(dark: bool) -> Look {
    let hex = |s| rune::color::hex(s).expect("a valid colour");
    if dark {
        Look {
            ink: hex("#f3f5f8"),
            ink2: hex("#dbe0e8"),
            ink3: hex("#c8cfd9"),
            tint: hex("#141922").alpha(0.34),
            chip: Color::WHITE.alpha(0.12),
            card: Color::WHITE.alpha(0.16),
            line: Color::WHITE.alpha(0.14),
            accent: hex("#4f6794"),
            accent_ink: hex("#dbe5f8"),
            green: hex("#2a7f50"),
            bad: hex("#ffb4a6"),
            mark: hex("#9db4e0").alpha(0.34),
            pick: Color::WHITE.alpha(0.2),
        }
    } else {
        Look {
            ink: hex("#1b2028"),
            ink2: hex("#2f3640"),
            ink3: hex("#3d4551"),
            tint: hex("#f6f9fc").alpha(0.36),
            chip: Color::WHITE.alpha(0.5),
            card: Color::WHITE.alpha(0.75),
            line: hex("#1e2a3c").alpha(0.14),
            accent: hex("#4a628c"),
            accent_ink: hex("#34496f"),
            green: hex("#1f7044"),
            bad: hex("#96281a"),
            mark: hex("#4a628c").alpha(0.26),
            pick: hex("#4a628c").alpha(0.17),
        }
    }
}

pub fn sans(size: f32, weight: f32) -> TextStyle {
    TextStyle::new(size, weight)
}
pub fn serif(size: f32) -> TextStyle {
    TextStyle::new(size, 700.0).family(Family::Named(".New York"))
}

/// Apple's own UI fonts, read from the system rather than bundled.
pub fn fonts() -> &'static [&'static [u8]] {
    static FONTS: OnceLock<Vec<&'static [u8]>> = OnceLock::new();
    FONTS.get_or_init(|| {
        ["SFNS", "NewYork"]
            .iter()
            .filter_map(|f| std::fs::read(format!("/System/Library/Fonts/{f}.ttf")).ok())
            .map(|bytes| &*bytes.leak())
            .collect()
    })
}

/// A sheet of system glass with a light tint, so text stays readable on it.
pub fn glass(size: (f32, f32), at: (f32, f32), radius: f32, l: &Look, inner: El) -> El {
    el().w_full().h_full().child(
        el().key("sheet")
            .absolute(at.0, at.1)
            .size(size.0, size.1)
            .radius(radius)
            .continuous_corners()
            .box_shadow(Shadow::core_animation(
                0.0,
                10.0,
                22.0,
                Color {
                    r: 0.0,
                    g: 0.0,
                    b: 0.0,
                    a: 0.28,
                },
            ))
            .system_material(SystemMaterial::Glass)
            .child(
                inner
                    .w_full()
                    .h_full()
                    .radius(radius)
                    .continuous_corners()
                    .clip_rounded(radius)
                    .fill(l.tint),
            ),
    )
}

pub fn glyph(which: &'static Icon, size: f32, color: Color) -> El {
    icon(which, size).color(color)
}

macro_rules! glyphs {
    ($($name:ident $path:literal)*) => {$(
        pub static $name: Icon = Icon {
            name: stringify!($name),
            view: 24.0,
            body: concat!(
                r#"<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d=""#,
                $path,
                r#""/>"#
            ),
        };
    )*};
}
glyphs! {
    DROP "M12 4v11M7 10l5 5 5-5M5 20h14"
    LINK "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"
    TEXT "M5 7h14M5 12h14M5 17h9"
    IMAGE "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 9h.01"
    FILE "M6 3h8l4 4v14H6zM14 3v4h4"
    SEARCH "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4"
    SEND "M12 19V5M6 11l6-6 6 6"
    CLIP "M9 4h6v3H9zM9 5H6v16h12V5h-3"
    PIN "M9 4h6l-1 6 4 3H6l4-3zM12 13v7"
    GEAR "M10.1 5.3L10.4 2.5L13.6 2.5L13.9 5.3L15.5 5.9L17.5 4.2L19.8 6.5L18.1 8.5L18.7 10.1L21.5 10.4L21.5 13.6L18.7 13.9L18.1 15.5L19.8 17.5L17.5 19.8L15.5 18.1L13.9 18.7L13.6 21.5L10.4 21.5L10.1 18.7L8.5 18.1L6.5 19.8L4.2 17.5L5.9 15.5L5.3 13.9L2.5 13.6L2.5 10.4L5.3 10.1L5.9 8.5L4.2 6.5L6.5 4.2L8.5 5.9zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"
    KEYS "M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M8 14h8"
    CROSS "M6 6l12 12M18 6L6 18"
    CHECK "M5 12.5l4.5 4.5L19 7.5"
    BACK "M15 5l-7 7 7 7"
    OUT "M14 4h6v6M20 4l-9 9M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"
    RETRY "M20 11a8 8 0 1 0-2.3 6.300M20 5v6h-6"
}
