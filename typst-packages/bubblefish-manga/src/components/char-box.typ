// src/char-box.typ
// Base character box rendering

/// Wraps a single character in a centered box with vertical OpenType features.
///
/// For U+2015 (Horizontal Bar / vertical dash), the text is rendered at
/// `rendering.dash-scale` size so consecutive dashes concatenate seamlessly.
///
/// - body (content): The character content to render.
/// - font (str): Font family name.
/// - config (dictionary): The layout configuration.
/// - h-align (alignment): Horizontal alignment override.
/// -> content: A box containing the vertically-oriented character.
#let char-box(
  body,
  font,
  config,
  h-align: center,
  v-align: horizon,
  height: none,
) = {
  let render-module = config.rendering.first()
  let f-opt = if font != none { (font: font) } else { (:) }

  // Half-width spaces render as a narrow vertical gap (default 0.25em)
  if body == "\u{0020}" {
    let space-width = config.at("space-width", default: 0.25em)
    return box(width: config.sizing.char-box, height: space-width)
  }

  let box-height = if height != none { height } else { config.sizing.char-box }
  let inner = if type(body) == str {
    if body in ("…", "‥") {
      let radius = 0.052em
      let count = if body == "…" { 3 } else { 2 }
      // For U+2026, give every dot the same pitch across adjoining cells.
      let gap = if body == "…" { box-height / count - 2 * radius } else { 0.13em }
      context stack(
        dir: ttb,
        spacing: gap,
        ..range(count).map(_ => circle(radius: radius, fill: text.fill, stroke: none)),
      )
    } else if body in ("！", "？") {
      // The fullwidth glyphs have asymmetric sidebearings in some CJK fonts.
      // Use the centered narrow outline without changing the token or its cell.
      let glyph = if body == "！" { "!" } else { "?" }
      text(..f-opt, features: (vert: 0, vrt2: 0), glyph)
    } else if body == "、" {
      // The small ideographic comma has a centered outline with the upright stroke direction.
      text(..f-opt, features: (vert: 0, vrt2: 0), top-edge: "bounds", bottom-edge: "bounds", "﹑")
    } else if "。，．,.：；:;（）〔〕［］｛｝〈〉《》「」『』【】()[]{}“”‘’".contains(body) {
      // The cross-column width becomes the original glyph's vertical ink
      // extent. Centering that width also centers corner-set CJK punctuation.
      rotate(90deg, reflow: true, text(
        ..f-opt,
        features: (vert: 0, vrt2: 0),
        top-edge: "bounds",
        bottom-edge: "bounds",
        body,
      ))
    } else if body == "―" {
      text(
        ..f-opt,
        size: render-module.dash-scale,
        features: config.features,
        body,
      )
    } else {
      text(
        ..f-opt,
        features: config.features,
        body,
      )
    }
  } else {
    body
  }

  box(
    width: config.sizing.char-box,
    height: box-height,
    clip: false,
    align(h-align + v-align, inner),
  )
}
