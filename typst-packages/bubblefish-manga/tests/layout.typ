#import "../lib.typ": layout, ruby, emphasis-dot

#set page(width: auto, height: auto, margin: 0pt)
#set text(font: "Noto Sans JP", size: 10.5pt)

#context {
  let short-vertical = measure(layout([字], width: 60pt, height: 60pt))
  assert(short-vertical.width < 20pt)
  assert(short-vertical.height < 20pt)
  let long-vertical = measure(layout([字] * 100, width: 60pt, height: 60pt))
  assert(long-vertical.width > 60pt)
  assert(long-vertical.width < 80pt)
  assert(long-vertical.height <= 60pt)
  let waves = measure(layout([～～\~] * 20, width: 60pt, height: 60pt))
  assert(waves.width > 60pt)
  assert(waves.height <= 60pt)
  let short-horizontal = measure(layout([字], vertical: false, width: 60pt, height: 60pt))
  assert(short-horizontal.width < 20pt)
  assert(short-horizontal.height < 20pt)
  let long-horizontal = measure(layout([字] * 100, vertical: false, width: 60pt, height: 60pt))
  assert(long-horizontal.width <= 60pt)
  assert(long-horizontal.height > 60pt)
  let short-horizontal-wave = measure(layout([\~～〜], vertical: false, width: 60pt))
  let long-horizontal-wave = measure(layout([\~～〜] * 10, vertical: false, width: 60pt))
  assert(long-horizontal-wave.width <= 60pt)
  assert(long-horizontal-wave.height > short-horizontal-wave.height)
  let styled-waves = [\~#emph[～]#emphasis-dot[〜]#strike[\~]#text(fill: red)[～]]
  assert.eq(
    measure(layout(styled-waves, vertical: false, width: 90pt)),
    measure(layout([\~～〜\~～], vertical: false, width: 90pt)),
  )
  let annotated = measure(layout(ruby("二字", "ふたじ"), width: 60pt, height: 60pt))
  assert(annotated.width > short-vertical.width)
  assert(annotated.height > short-vertical.height)

  for vertical in (false, true) {
    let long = [漫画文字] * 14
    assert.eq(
      measure(layout(long, width: 60pt, height: 90pt, vertical: vertical)),
      measure(layout(emph(long), width: 60pt, height: 90pt, vertical: vertical)),
    )
  }
}
