#import "../lib.typ": layout, ruby, emphasis-dot, tcy, turn, vert

#set page(width: auto, height: auto, margin: 0pt)
#set text(font: "Noto Sans JP", size: 10.5pt)

#let sample = [
  甲！乙？丙……#strong[…]#text(fill: red)[…]丁‥
  #linebreak()
  甲、乙。ABC12？！#ruby([#strong[漢字]], [かんじ])～〜\~\~
  #linebreak()
  甲ABC乙23丙！！丁？！?戊ABCD己！？？！
  #linebreak()
  #emphasis-dot[傍点] #strike[削除] #emph[Italic斜体] #strong[粗体]
  #linebreak()
  #tcy(size: 0.7em, align: left)[ABCD]#turn[XY]#vert[XYZ]#text(fill: red)[赤字]
]

#layout(sample, width: 160pt, height: 160pt)

#pagebreak()
#layout(sample, vertical: false, width: 160pt, height: 160pt)

#pagebreak()
// One glyph fits per column, so the comma hangs below the first column.
#pad(bottom: 1em, layout(
  [甲#text(fill: red)[、]乙],
  height: 18pt,
  config: (kinsoku: (mode: "burasagari")),
))
