// src/parser.typ
// String → token array conversion

#import "../pipeline/token.typ": token

/// Tokenizes grapheme clusters and keeps each automatic run intact.
#let tokenize(input, config) = {
  let tokens = ()
  for ch in input.clusters() {
    if ch in ("\n", "\r", "\r\n") {
      tokens.push(token("newline", fields: (text: "\n")))
    } else if ch in ("~", "～", "〜") {
      tokens.push(token("wave", fields: (text: ch)))
    } else if ch in ("!", "?", "！", "？") {
      tokens.push(token("tcy", fields: (text: ch, auto-kind: "question")))
    } else if ch.match(config.tcy.first().pattern) != none {
      tokens.push(token("tcy", fields: (text: ch, auto-kind: "western")))
    } else {
      tokens.push(token("char", fields: (text: ch)))
    }
  }
  tokens
}

/// Joins adjacent automatic runs across Typst text node boundaries.
#let group-runs(tokens) = {
  let grouped = ()
  for token in tokens {
    let joinable = "auto-kind" in token or token.type == "wave"
    if joinable and grouped.len() > 0 {
      let prev = grouped.last()
      if prev + (text: "") == token + (text: "") {
        let prev = grouped.pop()
        token.text = prev.text + token.text
      }
    }
    grouped.push(token)
  }
  grouped
}
