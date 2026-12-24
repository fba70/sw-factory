import { Fragment, type ReactNode } from "react";

/** A piece of agent text: prose, bold prose, a link, a code span, or a fenced block. */
export type TextPart = { kind: "text"; text: string } | { kind: "strong"; text: string } | { kind: "link"; text: string; href: string } | { kind: "code"; text: string } | { kind: "fence"; text: string };

/** A fence opens only on a line of its own (``` plus an optional language, indented as in a list item), and closes only on a ``` line at that same indent, and closes on a line starting with ```. A ``` inside prose stays text. An open fence runs to the end, as a message still streaming. */
const FENCE = /(?<=^|\n)([ \t]*)```[^\n`]*\n([\s\S]*?)(?:(?<=\n)\1```[^\n]*(?=\n|$)|$)/g;
const SPAN = /`([^`\n]+)`/g;
/** `[label](https://…)` with a web address only, and `**bold**` on one line, hugging its text as Markdown requires. */
const INLINE = /\[([^\]\n]+)\]\((https?:\/\/[^\s()<>]+)\)|\*\*(?=\S)([^*\n]*?\S)\*\*/g;

function inline(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > at) parts.push({ kind: "text", text: text.slice(at, match.index) });
    parts.push(match[2] !== undefined ? { kind: "link", text: match[1]!, href: match[2] } : { kind: "strong", text: match[3]! });
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push({ kind: "text", text: text.slice(at) });
  return parts;
}

function spans(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let at = 0;
  for (const match of text.matchAll(SPAN)) {
    if (match.index > at) parts.push(...inline(text.slice(at, match.index)));
    parts.push({ kind: "code", text: match[1]! });
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push(...inline(text.slice(at)));
  return parts;
}

/**
 * The Markdown agents and people write most: code spans, fenced blocks, bold, and links to web addresses. Everything
 * else stays text, so nothing in it can become markup, and a link to anything but http or https stays as written.
 */
export function textParts(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let at = 0;
  for (const match of text.matchAll(FENCE)) {
    if (match.index > at) parts.push(...spans(text.slice(at, match.index)));
    const indent = match[1]!;
    const body = match[2]!.replace(/\n$/, "");
    parts.push({ kind: "fence", text: indent === "" ? body : body.replace(new RegExp(`^${indent}`, "gm"), "") });
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push(...spans(text.slice(at)));
  return parts;
}

function Part({ part }: { part: TextPart }): ReactNode {
  switch (part.kind) {
    case "text":
      return part.text;
    case "strong":
      return <strong className="font-semibold">{part.text}</strong>;
    case "link":
      return (
        <a href={part.href} target="_blank" rel="noreferrer noopener" className="font-medium underline underline-offset-4 decoration-foreground/32 hover:decoration-foreground">
          {part.text}
        </a>
      );
    case "code":
      return <code className="rounded bg-muted px-1 py-px font-mono text-[0.92em] not-italic">{part.text}</code>;
    case "fence":
      return <pre className="my-1 overflow-x-auto rounded-md bg-muted px-2.5 py-2 font-mono text-[11px] leading-relaxed whitespace-pre not-italic">{part.text}</pre>;
  }
}

/** Agent or person text with its code, bold and links drawn as such. */
export function AgentText({ text }: { text: string }): ReactNode {
  return textParts(text).map((part, i) => (
    <Fragment key={i}>
      <Part part={part} />
    </Fragment>
  ));
}

/** A shell tool's input as the command it ran: harnesses send `{"command": "…"}`. Any other input stays as it came. */
export function commandOf(input: string): string {
  try {
    const parsed: unknown = JSON.parse(input);
    if (parsed !== null && typeof parsed === "object" && "command" in parsed && typeof parsed.command === "string") return parsed.command;
  } catch {
    return input;
  }
  return input;
}

export interface InputField {
  key: string;
  value: string;
}

/** A tool's JSON object input as named fields, strings as written and anything nested as compact JSON. Any other input is null, and shows as it came. */
export function inputFields(input: string): InputField[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const fields = Object.entries(parsed).map(([key, value]) => ({ key, value: typeof value === "string" ? value : JSON.stringify(value) }));
  return fields.length > 0 ? fields : null;
}

/** A tool's input in one glance: a shell tool's command, an object's field values, or the input as it came. */
export function inputSummary(toolKind: string, input: string): string {
  if (toolKind === "execute") return commandOf(input);
  const fields = inputFields(input);
  return fields ? fields.map((f) => f.value).join(" · ") : input;
}

/** Text without the fence lines that wrap it, as harnesses print a command's output. */
export const unfenced = (text: string) => text.replace(/^```[^\n]*\n/, "").replace(/\n?```\s*$/, "");
