// src/renderer.typ
// Character box rendering with OpenType vertical glyph features

#import "../components/char-box.typ": char-box
#import "../components/italic.typ": cjk-glyph, slant-cjk
#import "../components/wave.typ": render-wave

#let emphasis-mark = context circle(radius: 0.055em, stroke: none, fill: text.fill)

/// Renders a TCY (tate-chu-yoko / 縦中横) run: short horizontal text displayed
/// with normal horizontal glyphs, centered within a 1em × 1em slot in the
/// vertical column flow. No rotation, no vertical OpenType features.
/// Typically used for 2-digit numbers ("42") or short abbreviations ("IT").
/// Font size adapts to string length so text fits within the 1em column width.
///
/// - token (dictionary): A token with type "tcy" and text field.
/// - config (dictionary): The layout configuration.
/// -> content: Horizontal text in a 1em × 1em box.
#let render-tcy(token, config) = context {
  let f-opt = if config.font != none { (font: config.font) } else { (:) }
  let pitch = measure(box(width: config.sizing.char-box)).width
  let inner = text(..f-opt, features: (vert: 0, vrt2: 0), token.text)
  if token.at("bold", default: false) { inner = strong(inner) }
  if token.at("italic", default: false) { inner = emph(inner) }
  let size = token.at("size", default: auto)
  if size != auto { inner = text(size: size, inner) }
  if token.at("fit", default: true) {
    let measured = measure(inner)
    let factor = pitch / calc.max(pitch, measured.width, measured.height)
    if factor < 1.0 { inner = scale(x: factor * 100%, y: factor * 100%, reflow: true, inner) }
  }
  box(
    width: pitch,
    height: pitch,
    align(token.at("align", default: center) + horizon, inner),
  )
}

#let decorate-vertical(rendered, token, emphasis-edge) = context {
  let size = measure(rendered)
  let dot-x = if token.at("emphasis-dot", default: false) {
    calc.max(size.width, emphasis-edge) + 0.07em
  }
  let width = if dot-x == none { size.width } else { dot-x + measure(emphasis-mark).width }
  box(width: width, height: size.height, {
    place(left + top, rendered)
    if token.at("strike", default: false) {
      place(left + top, dx: size.width / 2, line(
        start: (0pt, 0pt), end: (0pt, size.height),
        stroke: (paint: text.fill, thickness: 0.055em),
      ))
    }
    if dot-x != none {
      place(left + horizon, dx: dot-x, emphasis-mark)
    }
  })
}

/// Renders hanging punctuation (kinsoku shori): the character is drawn
/// in a zero-height box so it visually overflows into the gutter below
/// the column without affecting the column height.
///
/// - token (dictionary): A token with type "hanging" and text field.
/// - config (dictionary): The layout configuration.
/// -> content: Zero-height box with the character.
#let render-hanging(token, config) = {
  box(
    width: config.sizing.char-box,
    height: 0pt,
    clip: false,
    place(center + top, char-box(token.text, config.font, config)),
  )
}

#import "ruby.typ": render-ruby

/// Renders a single token based on its type.
/// Dispatches "char" → char-box, "tcy" → render-tcy, "hanging" → render-hanging, "ruby" → render-ruby.
///
/// - token (dictionary): A token dictionary with at least a `type` and `text` field.
/// - config (dictionary): The layout configuration.
/// -> content: Rendered content for the token.
#let render-char-token(token, config, emphasis-edge: 0pt) = {
  let f-opt = if config.font != none { (font: config.font) } else { (:) }

  let rendered = none
  for render-module in config.rendering {
    if (
      "node-renderers" in render-module
        and token.type in render-module.node-renderers
    ) {
      rendered = (render-module.node-renderers.at(token.type))(token, config)
      break
    }
  }

  if rendered == none {
    let heading-level = token.at("heading", default: none)
    let scales = config.sizing.heading-scales
    let font-scale = if heading-level == 1 { scales.at(0) } else if (
      heading-level == 2
    ) { scales.at(1) } else if (
      heading-level == 3
    ) { scales.at(2) } else { 1.0 }

    rendered = if token.type == "char" {
      let cb = config.at("char-box-abs", default: config.sizing.char-box)
      let base = token.at("base-width", default: 1.0)
      let applied = token.at("compression-applied", default: 0pt)
      let box-height = base * cb - applied

      if heading-level != none {
        // Heading characters: scaled box
        let sz = config.sizing.char-box * font-scale
        box(
          width: sz,
          height: sz,
          align(center + horizon, text(
            ..f-opt,
            size: config.sizing.char-box * font-scale,
            features: config.features,
            weight: "bold",
            token.text,
          )),
        )
      } else {
        char-box(
          token.text,
          config.font,
          config,
          height: box-height,
        )
      }
    } else if token.type == "tcy" {
      render-tcy(token, config)
    } else if token.type == "hanging" {
      render-hanging(token, config)
    } else if token.type == "ruby" {
      render-ruby(token, config, render-char-token, emphasis-edge)
    } else if token.type == "wave" {
      render-wave(token, config)
    } else if token.type == "heading-anchor" {
      box(
        width: 0pt,
        height: 0pt,
        clip: true,
        heading(
          level: token.level,
          outlined: true,
          bookmarked: true,
          token.body,
        ),
      )
    } else {
      none
    }
  }

  if rendered != none {
    if token.type not in ("turn", "tcy") {
      if token.at("bold", default: false) { rendered = strong(rendered) }
      if token.type != "ruby" and token.at("italic", default: false) {
        rendered = emph(rendered)
        if token.type == "char" and type(token.text) == str and token.text.match(cjk-glyph) != none {
          rendered = slant-cjk(rendered, family: config.font)
        }
      }
    }
    if token.type not in ("ruby", "spacing", "heading-anchor") and token.at("text", default: "") != " " and (
      token.at("strike", default: false) or token.at("emphasis-dot", default: false)
    ) {
      rendered = decorate-vertical(rendered, token, emphasis-edge)
    }
    if "dest" in token { rendered = link(token.dest, rendered) }
    for style in token.at("styles", default: ()).rev() {
      rendered = (style.apply)(rendered, style.value)
    }
  }

  let space-after = token.at("space-after", default: 0pt)
  if space-after != 0pt and rendered != none {
    rendered = stack(dir: ttb, spacing: 0pt, rendered, box(
      width: config.sizing.char-box,
      height: space-after,
    ))
  }

  rendered
}
