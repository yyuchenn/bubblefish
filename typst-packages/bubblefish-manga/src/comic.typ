// Compact manga dialogue layout used by Bubblefish's render preview.
#import "config.typ": default-opts, merge-config
#import "components/italic.typ": cjk-glyph, slant-cjk
#import "components/wave.typ": horizontal-wave, wave-character
#import "layout/page.typ": render-column
#import "layout/paginate.typ": paginate
#import "pipeline/prepare.typ": prepare
#import "renderer/renderer.typ": render-char-token, emphasis-mark
#import "renderer/ruby.typ": horizontal-ruby
#import "utils/validate.typ": validate-config

#let horizontal-dots(body, char-box) = {
  show regex("[^\\s\\p{M}](?:\\p{M}|\u{200d}[^\\s\\p{M}])*"): it => box(
    baseline: 0.2em,
    stack(dir: ttb, spacing: 0.08em, it, align(center, emphasis-mark)),
  )
  show wave-character: _ => horizontal-wave(char-box, dot: emphasis-mark)
  body
}

#let horizontal-content(body, char-box) = [
  #show wave-character: _ => horizontal-wave(char-box)
  #show emph: it => {
    show cjk-glyph: slant-cjk
    it
  }
  #show metadata: it => {
    let value = it.value
    if type(value) != dictionary { return it }
    let kind = value.at("type", default: none)
    if kind == "ruby" {
      horizontal-ruby(value.text, value.ruby)
    } else if kind == "bubblefish-emphasis-dot" {
      horizontal-dots(value.text, char-box)
    } else if kind in ("tcy", "turn", "vblock", "hblock") {
      value.text
    } else {
      it
    }
  }
  #body
]

/// Typesets dialogue in compact, finite-width lines or finite-height RTL columns.
/// The result grows on the cross axis so the embedding preview can detect overflow.
#let layout(body, vertical: true, width: 220pt, height: 220pt, config: (:)) = context {
  let x-padding = measure(box(width: 0.10em)).width
  let y-padding = measure(box(height: 0.18em)).height
  if not vertical {
    let char-box = config.at("sizing", default: (:)).at("char-box", default: default-opts.sizing.char-box)
    let content = horizontal-content(body, char-box)
    let line-limit = calc.max(1pt, calc.min(width - 2 * x-padding, measure(box(width: 24em)).width))
    let actual-width = calc.min(line-limit, measure(content).width)
    return pad(x: x-padding, y: y-padding, block(width: actual-width, content))
  }

  let cfg = merge-config(default-opts, config)
  validate-config(cfg)
  cfg.rendering.push(cfg.list.bullet)
  cfg.rendering.push(cfg.list.numbered)
  let pitch = measure(box(height: cfg.sizing.char-box)).height
  let limit = calc.max(1pt, calc.min(height - 2 * y-padding, 18 * pitch))
  cfg.insert("char-box-abs", pitch)
  cfg.insert("usable-height", limit)
  cfg.insert("paragraph-indent-abs", measure(box(height: cfg.layout.paragraph-indent)).height)
  cfg.insert("paragraph-spacing-abs", measure(box(height: cfg.layout.paragraph-spacing)).height)

  let wave-limit = calc.max(1, int(calc.floor(limit / pitch)))
  let tokens = prepare(body, cfg).map(t => {
    if t.type != "wave" { return (t,) }
    let chars = t.text.clusters()
    range(0, chars.len(), step: wave-limit).map(i => {
      t + (text: chars.slice(i, count: calc.min(wave-limit, chars.len() - i)).join(),)
    })
  }).flatten()
  let heights = tokens.map(t => {
    if t.type in ("newline", "parbreak", "heading-anchor") { 0pt } else {
      measure(render-char-token(t, cfg)).height
    }
  })
  let columns = paginate(tokens, heights, limit, cfg)
  if tokens.len() > 0 {
    if tokens.first().type in ("newline", "parbreak") { columns.insert(0, ()) }
    if tokens.last().type in ("newline", "parbreak") { columns.push(()) }
  }
  let rendered = ()
  let used-width = 2 * x-padding
  let gap = measure(box(width: cfg.layout.gap)).width
  for column in columns {
    // Keep the first partially visible column so the resulting frame signals
    // overflow without constructing every column in a long translation.
    if rendered.len() > 0 and used-width > width { break }
    let has-ruby = column.any(t => t.type == "ruby")
    let has-dot = column.any(t => t.at("emphasis-dot", default: false) or t.type == "ruby")
    let framed = pad(
      left: if has-dot { 0.25em } else { 0pt },
      right: if has-ruby { 0.6em } else { 0pt },
      render-column(column, cfg),
    )
    if rendered.len() > 0 { used-width += gap }
    used-width += measure(framed).width
    rendered.push(framed)
  }
  pad(x: x-padding, y: y-padding, stack(dir: rtl, spacing: cfg.layout.gap, ..rendered))
}
