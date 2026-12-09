import type { RichText, TextMark, TextRun } from '../generated/core';

const macros: [TextMark, string][] = [
  ['emphasis', 'emphasis-dot'],
  ['strike', 'strike'],
  ['italic', 'emph'],
  ['bold', 'strong'],
];

function literal(text: string): string {
  if (!text || /^[\p{L}\p{N}]+$/u.test(text)) return text;
  const quoted = [...text]
    .map((character) => {
      if (character === '\\' || character === '"') return `\\${character}`;
      if (character === '\n') return '\\n';
      if (character === '\r') return '\\r';
      if (character === '\t') return '\\t';
      if (/\p{Cc}/u.test(character)) return `\\u{${character.codePointAt(0)!.toString(16)}}`;
      return character;
    })
    .join('');
  return `#text("${quoted}")`;
}

function marked(run: TextRun): string {
  let snippet = run.text.split('\n').map(literal).join('#linebreak()');
  for (const [mark, name] of macros) if (run.marks.includes(mark)) snippet = `#${name}[${snippet}]`;
  return snippet;
}

export function translationFromRuns(runs: TextRun[]): RichText {
  let snippet = '';
  for (let index = 0; index < runs.length; index++) {
    const run = runs[index];
    if (!run.ruby) {
      snippet += marked(run);
      continue;
    }
    const ruby = run.ruby;
    let base = marked(run);
    while (
      runs[index + 1]?.ruby?.group === ruby.group &&
      runs[index + 1].ruby?.text === ruby.text
    ) {
      base += marked(runs[++index]);
    }
    snippet += `#ruby([${base}], [${literal(ruby.text)}])`;
  }
  return snippet ? { runs, snippet } : { runs: [] };
}

export function translationFromPlainText(text: string): RichText {
  return translationFromRuns(text ? [{ text, marks: [] }] : []);
}

export function translationSnippet(value: RichText): string {
  return value.snippet ?? translationFromRuns(value.runs).snippet ?? '';
}

export function translationText(value: RichText): string {
  return value.sourceOnly ? (value.snippet ?? '') : value.runs.map((run) => run.text).join('');
}
