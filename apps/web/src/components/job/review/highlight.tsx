import type { ReactNode } from "react";

/** How a file's lines are coloured: as C-like code, as Markdown headings, or not at all. */
export type Grammar = "code" | "markdown" | "plain";

const GRAMMAR: Record<string, Grammar> = {
  ts: "code",
  tsx: "code",
  mts: "code",
  cts: "code",
  js: "code",
  jsx: "code",
  mjs: "code",
  cjs: "code",
  json: "code",
  jsonc: "code",
  css: "code",
  scss: "code",
  go: "code",
  rs: "code",
  java: "code",
  kt: "code",
  swift: "code",
  c: "code",
  h: "code",
  cc: "code",
  cpp: "code",
  cs: "code",
  php: "code",
  dart: "code",
  scala: "code",
  md: "markdown",
  mdx: "markdown",
};

export const grammarOf = (path: string): Grammar => GRAMMAR[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "plain";

const KEYWORDS =
  /^(import|from|export|const|let|var|return|if|else|await|async|function|type|interface|new|throw|try|catch|for|of|in|true|false|null|undefined)$/;

/** devl's tokenizer: comments, strings, numbers, keywords, capitalised names and calls. It colours a line on its own, so a string or comment that spans lines is coloured per line. */
export function highlight(text: string, grammar: Grammar): ReactNode[] {
  if (grammar === "plain") return [text];
  if (grammar === "markdown") {
    return text.startsWith("#") ? [<span className="font-semibold text-syntax-type" key="h">{text}</span>] : [text];
  }
  const out: ReactNode[] = [];
  const re = /(\/\/.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b\d[\d_]*\b)|([A-Za-z_$][\w$]*)/g;
  let last = 0;
  let k = 0;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const [token] = m;
    if (m[1]) out.push(<span className="text-muted-foreground italic" key={k++}>{token}</span>);
    else if (m[2]) out.push(<span className="text-syntax-string" key={k++}>{token}</span>);
    else if (m[3]) out.push(<span className="text-syntax-number" key={k++}>{token}</span>);
    else if (KEYWORDS.test(token)) out.push(<span className="text-syntax-keyword" key={k++}>{token}</span>);
    else if (/^[A-Z]/.test(token)) out.push(<span className="text-syntax-type" key={k++}>{token}</span>);
    else if (text[re.lastIndex] === "(") out.push(<span className="text-syntax-call" key={k++}>{token}</span>);
    else out.push(token);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
