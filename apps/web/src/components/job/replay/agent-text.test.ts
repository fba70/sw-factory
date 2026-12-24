import { describe, expect, test } from "@factory/testing/test";
import { prFailureLine } from "./activity";
import { commandOf, inputFields, inputSummary, textParts, unfenced } from "./agent-text";

describe("agent text", () => {
  test("code spans and fenced blocks become code, and the rest stays text", () => {
    expect(textParts("Created `hello.txt` in `/workspace/demo`.")).toEqual([
      { kind: "text", text: "Created " },
      { kind: "code", text: "hello.txt" },
      { kind: "text", text: " in " },
      { kind: "code", text: "/workspace/demo" },
      { kind: "text", text: "." },
    ]);
    expect(textParts("Ran it:\n```console\n?? hello.txt\n```\nDone.")).toEqual([
      { kind: "text", text: "Ran it:\n" },
      { kind: "fence", text: "?? hello.txt" },
      { kind: "text", text: "\nDone." },
    ]);
    expect(textParts("<b>not markup</b>")).toEqual([{ kind: "text", text: "<b>not markup</b>" }]);
  });

  test("``` inside a sentence stays text, and only a fence on its own line opens a block", () => {
    const prose = "Wrap the output in ``` fences, then add the test.\nAll done.";
    expect(textParts(prose)).toEqual([{ kind: "text", text: prose }]);
    expect(textParts("Plan:\n```\n```\nNext.")).toEqual([
      { kind: "text", text: "Plan:\n" },
      { kind: "fence", text: "" },
      { kind: "text", text: "\nNext." },
    ]);
    expect(textParts("Still writing:\n```ts\nconst a = 1;")).toEqual([
      { kind: "text", text: "Still writing:\n" },
      { kind: "fence", text: "const a = 1;" },
    ]);
  });

  test("an indented fence, as in a list item, opens a block and drops its indent", () => {
    expect(textParts("1. Run:\n   ```sh\n   bun test\n     --watch\n   ```\n2. Done.")).toEqual([
      { kind: "text", text: "1. Run:\n" },
      { kind: "fence", text: "bun test\n  --watch" },
      { kind: "text", text: "\n2. Done." },
    ]);
  });

  test("a ``` line indented deeper than the opener is content, not the close", () => {
    expect(textParts("```md\nExample:\n  ```\n  nested\n  ```\n```\nAfter.")).toEqual([
      { kind: "fence", text: "Example:\n  ```\n  nested\n  ```" },
      { kind: "text", text: "\nAfter." },
    ]);
  });

  test("bold and links to web addresses render, and anything else that looks like Markdown stays text", () => {
    expect(textParts("keep it **small** and add a `docs/` link")).toEqual([
      { kind: "text", text: "keep it " },
      { kind: "strong", text: "small" },
      { kind: "text", text: " and add a " },
      { kind: "code", text: "docs/" },
      { kind: "text", text: " link" },
    ]);
    expect(textParts("Generated with [Claude Code](https://claude.com/claude-code).")).toEqual([
      { kind: "text", text: "Generated with " },
      { kind: "link", text: "Claude Code", href: "https://claude.com/claude-code" },
      { kind: "text", text: "." },
    ]);
    expect(textParts("[run](javascript:alert(1)) and [file](file:///etc/passwd)"), "only http and https become links").toEqual([{ kind: "text", text: "[run](javascript:alert(1)) and [file](file:///etc/passwd)" }]);
    expect(textParts("2 ** 3 is 8, and ** loose ** stays")).toEqual([{ kind: "text", text: "2 ** 3 is 8, and ** loose ** stays" }]);
    expect(textParts("`**not bold**`")).toEqual([{ kind: "code", text: "**not bold**" }]);
  });

  test("a shell tool's JSON input reads as its command, and a printed fence drops its fence lines", () => {
    expect(commandOf('{"command":"cd /workspace/demo && git status --short"}')).toBe("cd /workspace/demo && git status --short");
    expect(commandOf("ls -la")).toBe("ls -la");
    expect(commandOf('{"path":"a.txt"}')).toBe('{"path":"a.txt"}');
    expect(unfenced("```console\n?? hello.txt\n```")).toBe("?? hello.txt");
  });

  test("a tool's JSON object input reads as named fields, strings unescaped, and anything else stays as it came", () => {
    expect(inputFields('{"title":"Add hello.txt containing \\"hi\\"","draft":false}')).toEqual([
      { key: "title", value: 'Add hello.txt containing "hi"' },
      { key: "draft", value: "false" },
    ]);
    expect(inputFields("ls -la")).toBeNull();
    expect(inputFields("[1,2]")).toBeNull();
    expect(inputSummary("other", '{"query":"select:report_stage"}')).toBe("select:report_stage");
    expect(inputSummary("execute", '{"command":"git status"}')).toBe("git status");
  });

  test("a failed PR's row words it as its question does, with a short commit hash", () => {
    expect(prFailureLine("scratch_workspace", `base ${"db119efca6335842228fa7eb4020ad97f0f5d5d4"} lives only in the sandbox`)).toBe("No PR: the workspace has no GitHub remote (base db119ef lives only in the sandbox).");
    expect(prFailureLine("no_changes", "")).toBe("No PR: the turn changed no files.");
  });
});
