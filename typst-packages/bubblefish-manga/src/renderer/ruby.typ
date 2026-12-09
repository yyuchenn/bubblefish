// Ruby renderers for both writing directions.
#import "../pipeline/prepare.typ": prepare

#let render-ruby(token, config, render-token, emphasis-edge) = context {
  let make-stack(body, cfg, decorate: false, emphasis-edge: 0pt) = {
    let tokens = prepare(body, cfg)
      .filter(t => t.type not in ("newline", "parbreak", "heading-anchor"))
    stack(dir: ttb, ..tokens.map(t => {
      if decorate {
        for mark in ("italic", "strike", "emphasis-dot") {
          if token.at(mark, default: false) { t.insert(mark, true) }
        }
      }
      align(left, render-token(t, cfg, emphasis-edge: emphasis-edge))
    }))
  }
  let reading-config = config
  let _ = reading-config.remove("char-box-abs", default: none)
  let reading = text(size: config.sizing.ruby-size, make-stack(token.ruby, reading-config))
  let reading-size = measure(reading)
  let reading-offset = config.sizing.ruby-offset.to-absolute()
  let reading-edge = reading-offset + reading-size.width
  let base = make-stack(
    token.text, config, decorate: true, emphasis-edge: calc.max(emphasis-edge, reading-edge),
  )
  let base-size = measure(base)
  let width = calc.max(config.sizing.char-box.to-absolute(), base-size.width, reading-edge)
  let height = calc.max(base-size.height, reading-size.height)
  box(width: width, height: height, {
    place(left + horizon, base)
    place(left + horizon, dx: reading-offset, reading)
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
