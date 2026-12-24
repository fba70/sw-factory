import { ActorId, QuestionId } from "@factory/core";
import { describe, expect, test } from "@factory/testing/test";
import { renderToStaticMarkup } from "react-dom/server";
import { ActorNamesProvider } from "@/components/activity/actor-names";
import { ComputeRateProvider } from "@/components/compute-rate";
import { MeProvider } from "@/components/me";
import { boardCard } from "@/components/palette/test-cards";
import { BoardCard } from "./board-card";

const render = (card: ReturnType<typeof boardCard>) =>
  renderToStaticMarkup(
    <ComputeRateProvider usdPerHour={0.158}>
      <MeProvider me={{ actor: ActorId.parse("user:me"), role: "owner" }}>
        <ActorNamesProvider names={{}}>
          <BoardCard card={card} now={Date.now()} movedAt={undefined} />
        </ActorNamesProvider>
      </MeProvider>
    </ComputeRateProvider>,
  );

describe("the board card", () => {
  test("shows the agent with its model, or Default for the harness default", () => {
    const card = boardCard({ n: 1, title: "Rename MAX_ITEMS", stage: "implementing", minutesAgo: 3 });
    expect(render({ ...card, harness: "codex", model: "gpt-6.2-sol" })).toContain("Codex · GPT-6.2 Sol");
    expect(render(card)).toContain("Claude Code · Default");
  });

  test("a card from an older server without a model field reads as the default", () => {
    const { model: _model, ...older } = boardCard({ n: 2, title: "Old snapshot", stage: "queued", minutesAgo: 1 });
    expect(render(older as ReturnType<typeof boardCard>)).toContain("Claude Code · Default");
  });

  test("reads as one status, the checks mark and the spend, and leaves the question's sentence to the panel", () => {
    const card = boardCard({ n: 3, title: "Fix the login race", stage: "waiting", minutesAgo: 5 });
    const html = render({
      ...card,
      attention: { kind: "question", id: QuestionId.parse("q:turn_a:pr"), text: "No PR: the workspace has no GitHub remote.", options: [] },
      evidence: { text: "Verified at abc1234 · 2/2 checks", tone: "success" },
      spend: { ...card.spend, awake: [{ from: Date.now() - 20 * 60_000, to: null }] },
    });
    expect(html).toContain(">Question<");
    expect(html).toContain('title="Verified at abc1234 · 2/2 checks"');
    expect(html).toContain("~$0.05 compute");
    expect(html).not.toContain("No PR: the workspace");
  });
});
