import { describe, expect, test } from "@factory/testing/test";
import { type RunControl, type SandboxApi, SandboxClient } from "@factory/sandbox";
import { FakeSandboxApi } from "@factory/testing";
import { localFaults, platformFaults } from "./faults";

function fakeRuns(value?: unknown) {
  const cancelled: string[] = [];
  const runs: RunControl = { cancelTaskRun: async (id) => (cancelled.push(id), "canceled"), getTaskRun: async () => ({ status: "canceled", ...(value === undefined ? {} : { value }) }) };
  return { runs, cancelled };
}

const notExpected = (what: string) => () => Promise.reject(new Error(`no ${what} expected`));

describe("platformFaults", () => {
  test("cancelRun cancels the named run and runAttempts reads how many attempts its result counts", async () => {
    const { runs, cancelled } = fakeRuns({ outcome: "done", attempts: 2 });
    const faults = platformFaults({ runs, sandboxes: notExpected("sandbox call") });
    expect(await faults.cancelRun("wrun-1")).toBe("canceled");
    expect(cancelled).toEqual(["wrun-1"]);
    expect(await faults.runAttempts("wrun-1")).toBe(2);
    expect(await faults.runStatus("wrun-1")).toBe("canceled");
  });

  test("a run with no result yet proves no second attempt", async () => {
    expect(await platformFaults({ runs: fakeRuns().runs, sandboxes: notExpected("sandbox call") }).runAttempts("wrun-1")).toBe(1);
  });

  test("terminateSandbox ends the sandbox and sandboxStatus reads it back", async () => {
    const api = new FakeSandboxApi();
    const created = (await api.create({ name: "factory-turn" })) as { id: string };
    const client = new SandboxClient(api as unknown as SandboxApi);
    const faults = platformFaults({ runs: fakeRuns().runs, sandboxes: async () => client });
    expect(await faults.sandboxStatus(created.id)).toBe("running");
    await faults.terminateSandbox(created.id);
    expect(await faults.sandboxStatus(created.id)).toBe("terminated");
    await expect(faults.terminateSandbox("not a sandbox")).rejects.toThrow("expected a sandbox id");
  });
});

describe("localFaults", () => {
  test("reaches the local run API and refuses what only a deployment has", async () => {
    const { runs, cancelled } = fakeRuns({ outcome: "done", attempts: 1 });
    const faults = localFaults({ runs });
    await faults.cancelRun("local-run");
    expect(cancelled).toEqual(["local-run"]);
    expect(await faults.runAttempts("local-run")).toBe(1);
    for (const refused of [faults.terminateSandbox("sbx-1"), faults.sandboxStatus("sbx-1")]) await expect(refused).rejects.toThrow("needs a live run");
  });
});
