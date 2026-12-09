use std::collections::BTreeMap;

use serde::Serialize;
use typst::{
    foundations::{Bytes, Content, Smart},
    layout::{Abs, Em, Frame, FrameItem, FrameKind, Point, Sides, Size},
    syntax::Span,
    text::{Font, FontStyle, FontVariations, Glyph, Lang, TextItem},
    visualize::Color,
};
use typst_layout::Page;

const MAX_COLLECTION_FACES: u32 = 256;
const MAX_SAMPLE_GLYPHS: usize = 20;
const MAX_SAMPLE_SVG_BYTES: usize = 32 * 1024;
const SAMPLE: &str = "Aa 0123 三大欲望 あア 한글 !?";

#[derive(Debug, Serialize)]
pub struct FamilyPreview {
    family: String,
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    sample: Option<Sample>,
}

#[derive(Debug, Serialize)]
struct Sample {
    svg: String,
    width: f64,
    height: f64,
}

pub fn inspect(bytes: &[u8]) -> Result<Vec<FamilyPreview>, &'static str> {
    // Font::iter visits every declared collection index, even when all faces are invalid.
    if bytes.starts_with(b"ttcf") {
        let count = bytes.get(8..12).ok_or("Invalid Typst font")?;
        let count = u32::from_be_bytes(count.try_into().unwrap());
        if count > MAX_COLLECTION_FACES {
            return Err("Typst font collection has too many faces");
        }
    }
    let mut families = BTreeMap::<String, Font>::new();
    for font in Font::iter(Bytes::new(bytes.to_vec())) {
        let family = families
            .entry(font.info().family.to_lowercase())
            .or_insert_with(|| font.clone());
        if regular_rank(&font) < regular_rank(family) {
            *family = font;
        }
    }
    if families.is_empty() {
        return Err("Invalid Typst font");
    }
    let previews = families
        .into_values()
        .map(|font| FamilyPreview {
            family: font.info().family.clone(),
            sample: render(font),
        })
        .collect();
    comemo::evict(16);
    Ok(previews)
}

fn regular_rank(font: &Font) -> (bool, u16) {
    let variant = font.info().variant;
    (
        variant.style != FontStyle::Normal,
        variant.weight.to_number().abs_diff(400),
    )
}

fn render(font: Font) -> Option<Sample> {
    let variant = font.info().variant;
    let size = Abs::pt(20.0);
    let font = font.instantiate(variant, size, &FontVariations::default());
    let face = font.ttf();
    let mut characters: String = SAMPLE
        .chars()
        .filter(|&c| face.glyph_index(c).is_some())
        .take(MAX_SAMPLE_GLYPHS)
        .collect();
    if characters.trim().is_empty() {
        characters = font
            .font()
            .info()
            .coverage
            .iter()
            .take(256)
            .filter_map(char::from_u32)
            .filter(|c| !c.is_control() && !c.is_whitespace())
            .filter(|&c| face.glyph_index(c).is_some())
            .take(MAX_SAMPLE_GLYPHS)
            .collect();
    }
    let characters = characters.trim();
    let glyphs = characters
        .char_indices()
        .filter_map(|(offset, c)| {
            let id = face.glyph_index(c)?.0;
            if id == 0 {
                return None;
            }
            Some(Glyph {
                id,
                x_advance: font.x_advance(id).unwrap_or_default(),
                x_offset: Em::zero(),
                y_advance: Em::zero(),
                y_offset: Em::zero(),
                range: offset as u16..(offset + c.len_utf8()) as u16,
                span: (Span::detached(), 0),
            })
        })
        .collect::<Vec<_>>();
    if glyphs.is_empty() {
        return None;
    }
    let text = TextItem {
        font,
        size,
        fill: Color::from_u8(114, 127, 148, 255).into(),
        stroke: None,
        lang: Lang::ENGLISH,
        region: None,
        text: characters.into(),
        glyphs,
    };
    let bounds = text.bbox();
    // Sort the corners after the font's Y-up bounds have been converted to Y-down.
    let top_left = bounds.min.min(bounds.max);
    let bottom_right = bounds.min.max(bounds.max);
    let ink_size = Size::new(bottom_right.x - top_left.x, bottom_right.y - top_left.y);
    let (top_left, ink_size) = if ink_size.x.to_pt().is_finite() && ink_size.y.to_pt().is_finite() {
        (top_left, ink_size)
    } else {
        // A bitmap-only font may have drawable glyphs without outline bounds.
        (
            Point::new(Abs::zero(), -size),
            Size::new(text.width(), size),
        )
    };
    let padding = Abs::pt(2.0);
    let dimensions = Size::new(
        (ink_size.x + padding * 2.0).clamp(Abs::pt(1.0), Abs::pt(340.0)),
        (ink_size.y + padding * 2.0).clamp(Abs::pt(1.0), Abs::pt(40.0)),
    );
    let mut frame = Frame::new(dimensions, FrameKind::Hard);
    frame.push(Point::splat(padding) - top_left, FrameItem::Text(text));
    let page = Page {
        frame,
        bleed: Sides::splat(Abs::zero()),
        fill: Smart::Custom(None),
        numbering: None,
        supplement: Content::empty(),
        number: 1,
    };
    let svg = typst_svg::svg(&page, &typst_svg::SvgOptions::default());
    if svg.len() > MAX_SAMPLE_SVG_BYTES || !svg.contains("<use") && !svg.contains("<image") {
        return None;
    }
    Some(Sample {
        svg,
        width: dimensions.x.to_pt() / super::POINTS_PER_CSS_PIXEL,
        height: dimensions.y.to_pt() / super::POINTS_PER_CSS_PIXEL,
    })
}
