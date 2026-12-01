// Ruby renderers for both writing directions.
#import "../pipeline/prepare.typ": prepare

#let render-ruby(token, config, render-token) = context {
  let make-stack(body, cfg, decorate: false) = {
    let tokens = prepare(body, cfg)
      .filter(t => t.type not in ("newline", "parbreak", "heading-anchor"))
    stack(dir: ttb, ..tokens.map(t => {
      if decorate {
        for mark in ("italic", "strike", "emphasis-dot") {
          if token.at(mark, default: false) { t.insert(mark, true) }
        }
      }
      render-token(t, cfg)
    }))
  }
  let base = make-stack(token.text, config, decorate: true)
  let reading-config = config
  let _ = reading-config.remove("char-box-abs", default: none)
  let reading = text(size: config.sizing.ruby-size, make-stack(token.ruby, reading-config))
  let height = calc.max(measure(base).height, measure(reading).height)
  box(width: config.sizing.char-box, height: height, {
    place(left + horizon, base)
    place(left + horizon, dx: config.sizing.ruby-offset, reading)
  })
}

#let horizontal-ruby(body, reading) = context {
  let small = text(size: 0.5em, reading)
  let width = calc.max(measure(body).width, measure(small).width)
  box(stack(
    dir: ttb,
    spacing: 0.08em,
    box(width: width, align(center, small)),
    box(width: width, align(center, body)),
  ))
}
