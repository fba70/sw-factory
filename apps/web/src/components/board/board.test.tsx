import { ActorId, type BoardCard, RepoFullName } from "@factory/core";
import { describe, expect, test } from "@factory/testing/test";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { ActorNamesProvider } from "@/components/activity/actor-names";
import { ComputeRateProvider } from "@/components/compute-rate";
import type { BoardFilter } from "@/components/jobs/jobs-model";
import { MeProvider } from "@/components/me";
import { boardCard } from "@/components/palette/test-cards";
import { BoardProvider } from "../../live/board-provider";
import { Board } from "./board";

const READ_AT = new Date("2026-12-14T12:00:00Z").getTime();
const ANY: BoardFilter = { repo: null, harness: null, model: null };

const render = (cards: BoardCard[], filter: BoardFilter, url = "view=board", initialShowEmpty = false) =>
  renderToStaticMarkup(
    <SearchParamsContext.Provider value={new URLSearchParams(url)}>
    <ComputeRateProvider usdPerHour={0.158}>
      <BoardProvider initial={cards} readAt={READ_AT}>
        <MeProvider me={{ actor: ActorId.parse("user:me"), role: "owner" }}>
          <ActorNamesProvider names={{}}>
            <Board filter={filter} initialShowEmpty={initialShowEmpty} />
          </ActorNamesProvider>
        </MeProvider>
      </BoardProvider>
    </ComputeRateProvider>
    </SearchParamsContext.Provider>,
  );

describe("the board's empty state", () => {
  const card = { ...boardCard({ n: 1, title: "Fix the login race", stage: "implementing", minutesAgo: 3 }), repo: RepoFullName.parse("acme/web") };

  test("filters that hide every card say so and offer to clear them", () => {
    const html = render([card], { ...ANY, repo: RepoFullName.parse("acme/api") }, "view=board&repo=acme%2Fapi&period=7d");
    expect(html).toContain("No jobs match these filters");
    expect(html).toContain("Clear filters");
    expect(html, "drops the board's filter and keeps the list-only period").toContain('href="/jobs?view=board&amp;period=7d"');
    expect(html).not.toContain("No jobs on the board");
  });

  test("an empty factory still reads as an empty board, filtered or not", () => {
    expect(render([], ANY)).toContain("No jobs on the board");
    expect(render([], { ...ANY, repo: RepoFullName.parse("acme/api") })).toContain("No jobs on the board");
  });

  test("a filter that matches shows the card", () => {
    const html = render([card], { ...ANY, repo: RepoFullName.parse("acme/web") });
    expect(html).toContain("Fix the login race");
    expect(html).not.toContain("No jobs match");
  });
});

describe("the board's empty stages", () => {
  const card = boardCard({ n: 1, title: "Fix the login race", stage: "implementing", minutesAgo: 3 });

  test("they fold away until a person has asked to see them", () => {
    const html = render([card], ANY);
    expect(html).toMatch(/\d+ empty stages/);
    expect(html).not.toContain("Hide empty stages");
  });

  test("a remembered choice to show them opens the board with every column and the way to hide them again", () => {
    const html = render([card], ANY, "view=board", true);
    expect(html).toContain("Hide empty stages");
    expect(html).not.toMatch(/\d+ empty stages/);
  });
});
