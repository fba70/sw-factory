import { describe, expect, test } from "@factory/testing/test";
import { ActorId } from "@factory/core";
import { type ReactNode, useState } from "react";
import { MeProvider } from "@/components/me";
import { EMPTY_VIEW } from "../../live/timeline";
import { type JobTab, jobTabOf } from "./job-tab";
import { JobTabs } from "./tabs";
import { lensDom } from "./test-dom";

const JOB = "dashboard:00000000-0000-4000-8000-000000000001";
const fetched = lensDom(() => ({ attempt: 1, ok: true, takenAt: "2026-11-30T10:00:00.000Z", value: { base: "a".repeat(40), omitted: 0, truncated: false, files: [] } }));

const { act, fireEvent, render, within } = await import("@testing-library/react");
const screen = () => within(document.body);
const settle = () => act(async () => {});

function Page({ initial, lead }: { initial: JobTab; lead?: ReactNode }) {
  const [tab, setTab] = useState(initial);
  return (
    <MeProvider me={{ actor: ActorId.parse("user:me"), role: "owner" }}>
    <JobTabs
      job={JOB}
      view={EMPTY_VIEW}
      tab={tab}
      onTab={setTab}
      timeline={<ol aria-label="Timeline" />}
      command={<textarea aria-label="Command draft" />}
      activity={<p>Activity rows</p>}
      lead={lead}
    />
    </MeProvider>
  );
}

const open = async (name: string) => {
  fireEvent.click(screen().getByRole("tab", { name }));
  await settle();
};

describe("JobTabs", () => {
  test("the page has five tabs in order, and ?tab= opens Command and Activity", () => {
    expect(jobTabOf("command")).toBe("command");
    expect(jobTabOf("activity")).toBe("activity");
    expect(jobTabOf("nope")).toBe("timeline");
    render(<Page initial="activity" />);
    expect(screen().getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Timeline", "Diff", "Files", "Command", "History"]);
    expect(screen().getByText("Activity rows")).toBeTruthy();
  });

  test("Command and Activity read nothing from the sandbox, and Diff reads once when opened", async () => {
    render(<Page initial="timeline" />);
    await open("Command");
    await open("History");
    expect(fetched.urls).toEqual([]);
    await open("Diff");
    expect(fetched.urls).toEqual([`/api/jobs/${encodeURIComponent(JOB)}/lens/diff`]);
  });

  test("a command typed but not run survives a visit to another tab", async () => {
    render(<Page initial="command" />);
    fireEvent.change(screen().getByLabelText("Command draft"), { target: { value: "git status" } });
    await open("History");
    await open("Command");
    expect((screen().getByLabelText("Command draft") as HTMLTextAreaElement).value).toBe("git status");
  });

  test("activating Diff and leaving it keeps the same tab bar mounted, so focus stays on the activated tab and the bar leads every tab", async () => {
    render(<Page initial="timeline" />);
    const tablist = screen().getByRole("tablist");
    for (const name of ["Diff", "History", "Command"]) {
      const tab = screen().getByRole("tab", { name });
      tab.focus();
      fireEvent.click(tab);
      await settle();
      expect(screen().getByRole("tablist")).toBe(tablist);
      expect(document.activeElement).toBe(tab);
      expect(tablist.compareDocumentPosition(screen().getByRole("tabpanel")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen().queryByRole("heading", { level: 1 }), "the job's one header lives above the tabs, not inside a tab").toBeNull();
    }
  });

  test("the next action leads the Files, Command and Activity tabs", async () => {
    render(<Page initial="activity" lead={<p>Next action</p>} />);
    expect(screen().getByText("Next action")).toBeTruthy();
    await open("Command");
    expect(within(screen().getByRole("tabpanel")).getByText("Next action")).toBeTruthy();
  });
});
