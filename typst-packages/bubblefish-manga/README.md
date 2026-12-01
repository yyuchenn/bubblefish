# Bubblefish Manga

This local Typst package is a fork of Bashō 0.1.0 by KoyaTofu. The upstream
source is pinned to the Typst Universe release archive and distributed under
the included MIT license.

- [Bashō on Typst Universe](https://typst.app/universe/package/basho/)
- [Upstream source](https://github.com/KoyaTofu42/typst-basho/tree/0f49f8bbd95b5b2cc62d4393a3bccc25127f7ea3)
- [Original release archive](https://packages.typst.org/preview/basho-0.1.0.tar.gz)

Bubblefish imports this package as `@local/bubblefish-manga:0.1.0` and calls
`layout(body, vertical: true, width: 220pt, height: 220pt)`. The caller provides
the page and font settings. The layout uses a short dialogue measure, unindented
paragraphs, and tighter vertical column spacing. Its result grows across lines
or columns so a caller can detect overflow. The `config` option accepts Bashō's
layout settings, including the vertical character box and column gap.

```typ
#import "@local/bubblefish-manga:0.1.0": layout, ruby, emphasis-dot, tcy, vert, turn
#set page(width: auto, height: auto, margin: 0pt)
#set text(font: "Noto Sans JP", size: 10.5pt)

#layout[
  #ruby([漢字], [かんじ]) ABC 12 ？！～～\~
  #linebreak()
  #strong[強調]、#emph[Italic]、#strike[削除]、#emphasis-dot[傍点]
  #linebreak()
  #tcy(size: 0.65em, fit: true, align: center)[ABCD]
  #vert[XYZ] #turn[XY]
]
```

Ruby accepts text or markup and follows the writing direction. Three or fewer
consecutive Latin characters or digits occupy one horizontal cell in a vertical
column. The same applies to runs of two or three question and exclamation
marks, including fullwidth forms. Use `tcy`, `vert`, or `turn` to control a run
explicitly. Use `\~` for a literal ASCII tilde in markup, since Typst interprets
an unescaped tilde as a non-breaking space. The bundled Noto sans-serif CJK
families use a synthetic slant for italic CJK glyphs and keep their original
character advance.

Run the tokenization assertions and generate the two preview fixture pages
with Typst 0.15.1 from this package directory. The preview fixture uses Noto
Sans JP.

```sh
typst compile --root . tests/tokenization.typ tokenization.pdf
typst compile --root . tests/layout.typ layout.pdf
typst compile --root . tests/preview.typ 'preview-{p}.svg'
```
