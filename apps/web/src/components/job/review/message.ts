import { MESSAGE_TEXT_MAX } from "@factory/core";
import type { Anchor } from "./lines";

/** A line comment written in the review, before it is sent. `code` is the line's text, quoted in the message so the agent sees what was meant. */
export interface Draft {
  id: string;
  anchor: Anchor;
  code: string;
  body: string;
}

/** A draft as a send carried it. Its body is kept so a draft edited while the send was pending is not cleared. */
export type SentDraft = Pick<Draft, "id" | "body">;

/** The drafts left after a send: every draft except those it carried unchanged. */
export const unsent = (drafts: readonly Draft[], sent: readonly SentDraft[]): Draft[] => drafts.filter((d) => !sent.some((s) => s.id === d.id && s.body === d.body));

export interface ComposedReview {
  text: string;
  /** The comments `text` carries, so a send clears only those. */
  sent: SentDraft[];
  /** Comments that did not fit and are not in `text`. */
  left: number;
  summaryCut: boolean;
}

const sentDraft = ({ id, body }: Draft): SentDraft => ({ id, body });

const HEADING = "Comments on the diff:";
const CODE_MAX = 240;

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = isHighSurrogate(text.charCodeAt(max - 2)) ? max - 2 : max - 1;
  return `${text.slice(0, end).trimEnd()}…`;
}

export const anchorLabel = ({ path, side, line }: Anchor) => `${path}:${line}${side === "old" ? " (removed line)" : ""}`;

function commentBlock(draft: Draft): string {
  return `${anchorLabel(draft.anchor)}\n> ${clip(draft.code.trim(), CODE_MAX)}\n${draft.body.trim()}`;
}

const leftOutNotice = (n: number, max: number) => `[${n} more ${n === 1 ? "comment" : "comments"} left out to stay under ${max} characters]`;

function join(summary: string, blocks: readonly string[]): string {
  return [summary, ...(blocks.length > 0 ? [HEADING, ...blocks] : [])].filter((part) => part !== "").join("\n\n");
}

/**
 * The review as one steer message: the summary, then each comment as `path:line`, the quoted line and the comment.
 * Over `max`, whole comments drop from the end and a notice says how many; a summary that alone is too long is cut.
 */
export function composeReview(summary: string, drafts: readonly Draft[], max: number = MESSAGE_TEXT_MAX): ComposedReview {
  const said = summary.trim();
  const written = drafts.filter((d) => d.body.trim() !== "");
  const blocks = written.map(commentBlock);
  const whole = join(said, blocks);
  if (whole.length <= max) return { text: whole, sent: written.map(sentDraft), left: 0, summaryCut: false };
  const room = max - (blocks.length > 0 ? leftOutNotice(blocks.length, max).length + 2 : 0);
  const kept = clip(said, room);
  let fit = 0;
  while (fit < blocks.length && join(kept, blocks.slice(0, fit + 1)).length <= room) fit++;
  const left = blocks.length - fit;
  const text = join(kept, blocks.slice(0, fit));
  const notice = left > 0 ? leftOutNotice(left, max) : "";
  return { text: [text, notice].filter((part) => part !== "").join("\n\n"), sent: written.slice(0, fit).map(sentDraft), left, summaryCut: kept !== said };
}
