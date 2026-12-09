#import "../lib.typ": default-opts, layout, ruby, emphasis-dot
#import "../src/renderer/renderer.typ": emphasis-mark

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

#let emphasis-sample = (
  [#emphasis-dot[甲]#ruby([乙#emphasis-dot[丙]], [あ])#linebreak()]
  + [#emphasis-dot[#ruby([丁戊], [い])]]
)
#let probe(kind, body) = [#metadata(kind) <emphasis-position>#body]

#{
  show circle: it => probe("dot", it)
  show "甲": it => probe("plain-base", it)
  show "丙": it => probe("marked-base", it)
  show "丁": it => probe("outer-first", it)
  show "戊": it => probe("outer-second", it)
  show "あ": it => probe("inner-reading", it)
  show "い": it => probe("outer-reading", it)
  layout(emphasis-sample, width: 60pt, height: 60pt)
}

#context {
  let probes = query(<emphasis-position>)
  let position(kind) = probes.find(it => it.value == kind).location().position()
  let dots = probes.filter(it => it.value == "dot")
    .map(it => it.location().position())
    .sorted(key: it => it.x)
  assert.eq(dots.len(), 4)

  let base = position("plain-base")
  let marked = position("marked-base")
  let right-dots = dots.slice(2).sorted(key: it => it.y)
  let sizing = default-opts.sizing
  let base-width = measure(box(width: sizing.char-box)).width
  let reading-width = measure(text(size: sizing.ruby-size, box(width: sizing.char-box))).width
  let dot-width = measure(emphasis-mark).width
  let preview-width = measure(layout(emphasis-sample, width: 60pt, height: 60pt)).width
  let in-cell(dot, base) = base.y <= dot.y and dot.y < base.y + base-width

  assert(right-dots.first().x > base.x + base-width)
  assert(right-dots.last().x > position("inner-reading").x + reading-width)
  assert(in-cell(right-dots.last(), marked))
  let left-dots = dots.slice(0, 2).sorted(key: it => it.y)
  for (dot, kind) in left-dots.zip(("outer-first", "outer-second")) {
    assert(dot.x > position("outer-reading").x + reading-width)
    assert(in-cell(dot, position(kind)))
    assert(dot.x + dot-width < base.x)
  }
  assert(dots.last().x + dot-width <= preview-width)
}
