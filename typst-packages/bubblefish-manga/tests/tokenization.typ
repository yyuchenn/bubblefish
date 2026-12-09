#import "../src/config.typ": default-opts
#import "../src/pipeline/prepare.typ": prepare

#let types(body) = prepare(body, default-opts).map(token => token.type)
#let visible(body) = prepare(body, default-opts).map(token => token.text)

#assert.eq(types([甲ABC乙12丙？！丁!!!戊ABCD己！？？！]), (
  "char", "tcy", "char", "tcy", "char", "tcy", "char", "tcy", "char", "turn", "char",
  "char", "char", "char", "char",
))
#assert.eq(visible([甲～〜\~\~乙]), ("甲", "～〜~~", "乙"))
#assert.eq(types([甲#text("A")B#text("C")乙]), ("char", "tcy", "char"))
#assert.eq(types([甲#text("e\u{0301}12")乙]), ("char", "tcy", "char"))

#let punct = [甲！乙？丙？！丁……#strong[…]‥]
#assert.eq(visible(punct), ("甲", "！", "乙", "？", "丙", "？！", "丁", "…", "…", "…", "‥"))
#assert.eq(types(punct), (
  "char", "char", "char", "char", "char", "tcy", "char", "char", "char", "char", "char",
))
#let ellipses = prepare(punct, default-opts).filter(t => t.text == "…")
#assert(ellipses.slice(0, 2).all(t => not t.justification-point))

#import "../lib.typ": emphasis-dot, ruby, tcy, turn, vert

#assert.eq(types([#tcy[ABCD]#vert[AB]#turn[12]#ruby("漢字", "かんじ")]), (
  "tcy", "char", "char", "turn", "ruby",
))
#let decorated = prepare([#strike[#emphasis-dot[#strong[#emph[字]]]]], default-opts).first()
#assert(decorated.bold and decorated.italic and decorated.strike and decorated.emphasis-dot)

#let styled = prepare([#text(fill: red)[甲#vert[ABC]乙]], default-opts)
#assert.eq(styled.map(t => t.text), ("甲", "A", "B", "C", "乙"))
#assert(styled.all(t => t.styles.len() == 1))
