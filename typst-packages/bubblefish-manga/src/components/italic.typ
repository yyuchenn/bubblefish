// The bundled Noto Sans CJK families do not have native italic outlines.
#let cjk-glyph = regex("[\\p{Han}\\p{Hiragana}\\p{Katakana}\\p{Hangul}]\\p{M}*")

#let slant-cjk(body, family: none) = context {
  let font = if family != none { family } else { text.font }
  let primary = if type(font) == array { font.first() } else { font }
  let name = if type(primary) == dictionary { primary.name } else { primary }
  if lower(name) in (
    "noto sans sc", "noto sans tc", "noto sans jp", "noto sans kr",
    "noto sans cjk sc", "noto sans cjk tc", "noto sans cjk jp", "noto sans cjk kr",
  ) {
    box(skew(ax: -12deg, body))
  } else { body }
}
