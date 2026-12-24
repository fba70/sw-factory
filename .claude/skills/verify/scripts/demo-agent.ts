/**
 * Builds scripted ACP sessions for the demo seed. `fake-acp.ts` replays one through the real driver, so the dashboard
 * renders a believable task instead of the recorded hello.txt turn. The work is scripted: no model runs. The session
 * reports a cost, as Claude Code's adapter does, so the job pages and /spend show model spend.
 */
export type Harness = "claude" | "codex" | "cursor" | "grok";
type PlanStatus = "pending" | "in_progress" | "completed";

export type Beat =
  | { plan: [string, PlanStatus][] }
  | { stage: "investigating" | "implementing" | "verifying" | "waiting" | "failed"; summary: string; question?: { text: string; options: string[] } }
  | { say: string }
  | { run: string; output: string; description?: string }
  | { read: string; output?: string }
  | { search: string; output: string }
  | { edit: string; oldText: string; newText: string }
  | { pr: { title: string; body: string; interpretation: string; assumptions: string[] } };

/** `hang` leaves the last tool running and never answers the prompt, so the job stays mid-turn. `usd` is the session's cost at the end. */
export type Script = { beats: Beat[]; end: "end_turn" | "hang"; hangOn?: { run: string; description?: string }; usd: number };

const SESSION = "6f1c2a9e-3b7d-4e0a-9c41-d2b8f05e7a13";
const CWD = "/workspace/repo";

const AGENTS: Record<Harness, Record<string, unknown>> = {
  claude: {
    protocolVersion: 1,
    agentCapabilities: { loadSession: true, promptCapabilities: { image: true, embeddedContext: true }, mcpCapabilities: { http: true, sse: true } },
    agentInfo: { name: "@agentclientprotocol/claude-agent-acp", title: "Claude Agent", version: "0.110.1" },
    authMethods: [],
  },
  codex: {
    protocolVersion: 1,
    agentInfo: { name: "@agentclientprotocol/codex-acp", title: "Codex", version: "2.12.1" },
    agentCapabilities: { loadSession: true, promptCapabilities: { embeddedContext: true, image: true }, mcpCapabilities: { http: true, sse: false } },
    authMethods: [],
  },
  cursor: {
    protocolVersion: 1,
    agentCapabilities: { loadSession: true, mcpCapabilities: { http: true, sse: true }, promptCapabilities: { audio: false, embeddedContext: false, image: true } },
    authMethods: [],
  },
  grok: {
    protocolVersion: 1,
    agentCapabilities: { loadSession: true, promptCapabilities: { image: true, audio: false, embeddedContext: true }, mcpCapabilities: { http: true, sse: true } },
    authMethods: [],
    _meta: { agentVersion: "1.0.92" },
  },
};

export function demoFixture(harness: Harness, script: Script): string {
  const lines: unknown[] = [];
  let t = 0;
  const out = (frame: Record<string, unknown>) => lines.push({ dir: "out", t: (t += 5), frame: { jsonrpc: "2.0", ...frame } });
  const inn = (frame: Record<string, unknown>) => lines.push({ dir: "in", t: (t += 100), frame: { jsonrpc: "2.0", ...frame } });
  const update = (u: Record<string, unknown>) => inn({ method: "session/update", params: { sessionId: SESSION, update: u } });
  const report = (tool: "report_stage" | "request_pr", args: Record<string, unknown>) => lines.push({ dir: "report", t: (t += 5), frame: { tool, args } });
  const text = (s: string) => [{ type: "content", content: { type: "text", text: s } }];

  const steps = script.beats.filter((beat) => !("plan" in beat) && !("stage" in beat)).length + 1;
  let step = 0;
  /** The session's running cost and context after each step, so the header's spend climbs while the job runs. */
  const usage = () => {
    step += 1;
    const amount = Math.round(((script.usd * step) / steps) * 10_000) / 10_000;
    update({ sessionUpdate: "usage_update", used: 18_000 + step * 4_200, size: 200_000, cost: { amount, currency: "USD" } });
  };

  out({ id: 0, method: "initialize", params: {} });
  inn({ id: 0, result: AGENTS[harness] });
  out({ id: 1, method: "session/new", params: {} });
  inn({ id: 1, result: { sessionId: SESSION, ...(harness === "claude" ? { modes: { currentModeId: "auto", availableModes: [] } } : {}) } });
  let promptId = 2;
  if (harness === "claude") {
    out({ id: 2, method: "session/set_mode", params: {} });
    inn({ id: 2, result: {} });
    promptId = 3;
  }
  out({ id: promptId, method: "session/prompt", params: {} });

  let toolN = 0;
  const tool = (title: string, kind: string, rawInput: Record<string, unknown>, done: unknown[] | null) => {
    const id = `toolu_demo${String(++toolN).padStart(4, "0")}`;
    update({ sessionUpdate: "tool_call", toolCallId: id, title, kind, status: "pending", rawInput, content: [] });
    if (!done) return;
    update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", content: done });
    usage();
  };

  for (const beat of script.beats) {
    if ("plan" in beat) update({ sessionUpdate: "plan", entries: beat.plan.map(([content, status]) => ({ content, status, priority: "medium" })) });
    else if ("stage" in beat) report("report_stage", { stage: beat.stage, summary: beat.summary, ...(beat.question ? { question: beat.question } : {}) });
    else if ("pr" in beat) {
      const { title, body, interpretation, assumptions } = beat.pr;
      report("request_pr", { title, body, assessment: { recommendation: "merge", interpretation, assumptions, confidence: { confident: true } } });
    } else if ("say" in beat) {
      const words = beat.say.split(/(?<= )/);
      for (let i = 0; i < words.length; i += 4) update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: words.slice(i, i + 4).join("") } });
      usage();
    } else if ("run" in beat) tool(beat.run, "execute", { command: beat.run, ...(beat.description ? { description: beat.description } : {}) }, text(`\`\`\`console\n${beat.output}\n\`\`\``));
    else if ("read" in beat) tool(`Read ${beat.read}`, "read", { file_path: `${CWD}/${beat.read}` }, text(beat.output ?? ""));
    else if ("search" in beat) tool(`grep ${beat.search}`, "search", { pattern: beat.search }, text(beat.output));
    else tool(`Edit ${beat.edit}`, "edit", { file_path: `${CWD}/${beat.edit}` }, [{ type: "diff", path: `${CWD}/${beat.edit}`, oldText: beat.oldText, newText: beat.newText }]);
  }

  if (script.end === "hang") {
    const hang = script.hangOn;
    if (hang) tool(hang.run, "execute", { command: hang.run, ...(hang.description ? { description: hang.description } : {}) }, null);
  } else {
    usage();
    const output = 1_200 + toolN * 310;
    const cached = 90_000 + toolN * 14_000;
    inn({ id: promptId, result: { stopReason: "end_turn", usage: { inputTokens: 64, outputTokens: output, cachedReadTokens: cached, cachedWriteTokens: 8_400, totalTokens: 64 + output + cached + 8_400 } } });
  }
  return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
}
