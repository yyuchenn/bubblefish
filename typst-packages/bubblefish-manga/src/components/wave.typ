// One period per source character. Adjacent periods share endpoints and tangents.
#let wave-curve(pitch, count, vertical, stroke) = {
  let amp = 0.16 * pitch
  let point(along, across) = if vertical { (across, along) } else { (along, 2 * amp - across) }
  let segments = (curve.move(point(0pt, amp)),)
  for index in range(count) {
    let start = index * pitch
    segments.push(curve.cubic(
      point(start + 0.12 * pitch, 2 * amp),
      point(start + 0.38 * pitch, 2 * amp),
      point(start + 0.5 * pitch, amp),
    ))
    segments.push(curve.cubic(
      point(start + 0.62 * pitch, 0pt),
      point(start + 0.88 * pitch, 0pt),
      point(start + pitch, amp),
    ))
  }
  curve(stroke: stroke, ..segments)
}

#let render-wave(token, config) = context {
  let pitch = measure(box(height: config.sizing.char-box)).height
  let count = token.text.clusters().len()
  box(width: config.sizing.char-box, height: count * pitch, align(
    center + horizon,
    wave-curve(pitch, count, true, (paint: text.fill, thickness: 0.06em)),
  ))
}

#let wave-character = regex("[~～〜]")

#let horizontal-wave(char-box, dot: none) = context {
  let pitch = measure(box(width: char-box)).width
  // The caps overlap where inline boxes meet, including across style boundaries.
  let stroke = (paint: text.fill, thickness: 0.06em, cap: "square")
  // A blank glyph supplies the baseline and carries native text decorations.
  let blank = text(top-edge: 0.73em, bottom-edge: 0pt, spacing: 100%, "\u{00a0}")
  let blank-width = measure(blank).width
  box(width: pitch, height: 0.73em, baseline: bottom, {
    if blank-width > 0pt { scale(x: (pitch / blank-width) * 100%, reflow: true, blank) }
    place(left + horizon, wave-curve(pitch, 1, false, stroke))
    if dot != none { place(center + bottom, dy: 0.08em, dot) }
  })
}
