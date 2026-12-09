use crate::{RichText, RubyReading, TextMark, TextRun};
use serde::{Deserialize, Deserializer};
use std::fmt::Write;
use typst_syntax::{ast, SyntaxKind, SyntaxNode};

impl<'de> Deserialize<'de> for RichText {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        struct Input {
            #[serde(default)]
            runs: Vec<TextRun>,
            raw: Option<String>,
            snippet: Option<String>,
        }
        let Input { runs, raw, snippet } = Input::deserialize(deserializer)?;
        let mut value = match snippet {
            Some(snippet) => Self::from_snippet(snippet),
            None => Self {
                runs,
                ..Self::default()
            },
        };
        value.raw = raw;
        Ok(value)
    }
}

impl RichText {
    pub fn from_snippet(snippet: String) -> Self {
        if snippet.is_empty() {
            return Self::default();
        }
        let visual = (snippet.len() <= 1024 * 1024)
            .then(|| typst_syntax::parse(&snippet))
            .and_then(|root| {
                if root.diagnosis().either() || has_comments(&root) {
                    return None;
                }
                let mut projection = Projection::default();
                projection.markup(root.cast()?, &[], None)?;
                Some(projection.runs)
            });
        Self {
            source_only: visual.is_none().then_some(true),
            runs: visual.unwrap_or_default(),
            snippet: Some(snippet),
            raw: None,
        }
    }

    pub fn to_snippet(&self) -> String {
        self.snippet
            .clone()
            .unwrap_or_else(|| encode_runs(&self.runs))
    }

    pub fn from_runs(runs: Vec<TextRun>) -> Self {
        Self::from_snippet(encode_runs(&runs))
    }
}

fn has_comments(node: &SyntaxNode) -> bool {
    matches!(
        node.kind(),
        SyntaxKind::LineComment | SyntaxKind::BlockComment
    ) || node.children().any(has_comments)
}

#[derive(Default)]
struct Projection {
    runs: Vec<TextRun>,
    next_group: u32,
}

impl Projection {
    fn push(&mut self, text: &str, marks: &[TextMark], ruby: Option<&RubyReading>) {
        if text.is_empty() {
            return;
        }
        if let Some(last) = self
            .runs
            .last_mut()
            .filter(|last| last.marks == marks && last.ruby.as_ref() == ruby)
        {
            last.text.push_str(text);
        } else {
            self.runs.push(TextRun {
                text: text.into(),
                marks: marks.to_vec(),
                ruby: ruby.cloned(),
            });
        }
    }

    fn markup(
        &mut self,
        markup: ast::Markup<'_>,
        marks: &[TextMark],
        ruby: Option<&RubyReading>,
    ) -> Option<()> {
        for expr in markup.exprs() {
            match expr {
                ast::Expr::Text(node) => self.push(node.get(), marks, ruby),
                ast::Expr::Escape(node) => {
                    self.push(node.get().encode_utf8(&mut [0; 4]), marks, ruby)
                }
                ast::Expr::Shorthand(node) => {
                    self.push(node.get().encode_utf8(&mut [0; 4]), marks, ruby)
                }
                ast::Expr::Space(_) => self.push(" ", marks, ruby),
                ast::Expr::Linebreak(_) => self.push("\n", marks, ruby),
                ast::Expr::Parbreak(_) => self.push("\n\n", marks, ruby),
                ast::Expr::Strong(node) => {
                    self.markup(node.body(), &with_mark(marks, TextMark::Bold)?, ruby)?
                }
                ast::Expr::Emph(node) => {
                    self.markup(node.body(), &with_mark(marks, TextMark::Italic)?, ruby)?
                }
                ast::Expr::FuncCall(node) => self.call(node, marks, ruby)?,
                _ => return None,
            }
        }
        Some(())
    }

    fn content(
        &mut self,
        expr: ast::Expr<'_>,
        marks: &[TextMark],
        ruby: Option<&RubyReading>,
    ) -> Option<()> {
        match expr {
            ast::Expr::ContentBlock(node) => self.markup(node.body(), marks, ruby),
            ast::Expr::Str(node) => {
                self.push(&node.get(), marks, ruby);
                Some(())
            }
            _ => None,
        }
    }

    fn call(
        &mut self,
        node: ast::FuncCall<'_>,
        marks: &[TextMark],
        ruby: Option<&RubyReading>,
    ) -> Option<()> {
        use ast::{Arg::Pos, Expr};
        let Expr::Ident(name) = node.callee() else {
            return None;
        };
        let items: Vec<_> = node.args().items().collect();
        if let Some(mark) = match name.get().as_str() {
            "strong" => Some(TextMark::Bold),
            "emph" => Some(TextMark::Italic),
            "strike" => Some(TextMark::Strike),
            "emphasis-dot" => Some(TextMark::Emphasis),
            _ => None,
        } {
            let [Pos(body)] = items.as_slice() else {
                return None;
            };
            return self.content(*body, &with_mark(marks, mark)?, ruby);
        }
        match (name.get().as_str(), items.as_slice()) {
            ("linebreak", []) => self.push("\n", marks, ruby),
            ("text", [Pos(Expr::Str(body))]) => self.push(&body.get(), marks, ruby),
            ("ruby", [Pos(base), Pos(reading)]) if ruby.is_none() => {
                let mut read = Self::default();
                read.content(*reading, &[], None)?;
                let [run] = read.runs.as_slice() else {
                    return None;
                };
                if !run.marks.is_empty()
                    || run.ruby.is_some()
                    || run.text.trim().is_empty()
                    || run.text.contains(['\r', '\n'])
                {
                    return None;
                }
                let ruby = RubyReading {
                    group: self.next_group,
                    text: run.text.clone(),
                };
                self.next_group += 1;
                let start = self.runs.len();
                self.content(*base, marks, Some(&ruby))?;
                if self.runs.len() == start
                    || self.runs[start..]
                        .iter()
                        .any(|run| run.text.contains(['\r', '\n']))
                {
                    return None;
                }
            }
            _ => return None,
        }
        Some(())
    }
}

const MARKS: [TextMark; 4] = [
    TextMark::Bold,
    TextMark::Italic,
    TextMark::Strike,
    TextMark::Emphasis,
];

fn with_mark(marks: &[TextMark], mark: TextMark) -> Option<Vec<TextMark>> {
    if marks.contains(&mark) {
        return None;
    }
    Some(
        MARKS
            .into_iter()
            .filter(|m| *m == mark || marks.contains(m))
            .collect(),
    )
}

fn literal(text: &str, output: &mut String) {
    if text.is_empty() {
        return;
    }
    if text.chars().all(char::is_alphanumeric) {
        output.push_str(text);
        return;
    }
    output.push_str("#text(\"");
    for ch in text.chars() {
        match ch {
            '\\' => output.push_str("\\\\"),
            '"' => output.push_str("\\\""),
            '\n' => output.push_str("\\n"),
            '\r' => output.push_str("\\r"),
            '\t' => output.push_str("\\t"),
            ch if ch.is_control() => {
                let _ = write!(output, "\\u{{{:x}}}", ch as u32);
            }
            ch => output.push(ch),
        }
    }
    output.push_str("\")");
}

fn marked(run: &TextRun, output: &mut String) {
    for (mark, name) in MARKS
        .into_iter()
        .zip(["strong", "emph", "strike", "emphasis-dot"])
    {
        if run.marks.contains(&mark) {
            output.push('#');
            output.push_str(name);
            output.push('[');
        }
    }
    for (index, line) in run.text.split('\n').enumerate() {
        if index != 0 {
            output.push_str("#linebreak()");
        }
        literal(line, output);
    }
    for mark in MARKS {
        if run.marks.contains(&mark) {
            output.push(']');
        }
    }
}

fn encode_runs(mut runs: &[TextRun]) -> String {
    let mut output = String::new();
    while let Some((run, rest)) = runs.split_first() {
        if let Some(ruby) = &run.ruby {
            let len = 1 + rest
                .iter()
                .take_while(|run| run.ruby.as_ref() == Some(ruby))
                .count();
            output.push_str("#ruby([");
            for run in &runs[..len] {
                marked(run, &mut output);
            }
            output.push_str("], [");
            literal(&ruby.text, &mut output);
            output.push_str("])");
            runs = &runs[len..];
        } else {
            marked(run, &mut output);
            runs = rest;
        }
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn visual_markup_projects_ruby_with_nested_marks_and_literal_text() {
        let input =
            "#ruby([*漢*字], [かんじ])#ruby([語], [かんじ])#linebreak()#text(\"~[]# $\\t\")";
        let translation = RichText::from_snippet(input.into());
        assert_eq!(translation.to_snippet(), input);
        assert_eq!(translation.source_only, None);
        assert_eq!(translation.runs[0].marks, [TextMark::Bold]);
        assert_eq!(translation.runs[0].ruby, translation.runs[1].ruby);
        assert_ne!(translation.runs[1].ruby, translation.runs[2].ruby);
        assert_eq!(translation.runs[3].text, "\n~[]# $\t");
        assert_eq!(
            RichText::from_runs(translation.runs.clone()).runs,
            translation.runs
        );
    }

    #[test]
    fn complex_or_unfinished_typst_keeps_exact_source() {
        for input in [
            "前#tcy[!?]後",
            "// remark\r\nabc",
            "#ruby([?!",
            "#text(size: 20pt)[Hi]",
        ] {
            let translation = RichText::from_snippet(input.into());
            assert_eq!(translation.source_only, Some(true));
            assert_eq!(translation.to_snippet(), input);
        }
    }
}
