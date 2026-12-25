import { describe, expect, test } from "@factory/testing/test";
import { type RunControl, type SandboxApi, SandboxClient } from "@factory/sandbox";
import { FAKE_DEFAULT_GROUP, FakeSandboxApi } from "@factory/testing";
import { localFaults, platformFaults } from "./faults";

function fakeRuns(attempts = 3) {
  const cancelled: string[] = [];
  const runs: RunControl = { cancelTaskRun: async (id) => void cancelled.push(id), getTaskRun: async () => ({ attempts: Array.from({ length: attempts }, () => ({})), status: "canceled" }) };
  return { runs, cancelled };
}

const notExpected = (what: string) => () => Promise.reject(new Error(`no ${what} expected`));

describe("platformFaults", () => {
  test("cancelRun cancels the named run and runAttempts counts its attempts", async () => {
    const { runs, cancelled } = fakeRuns(2);
    const faults = platformFaults({ runs, sandboxes: notExpected("sandbox call"), restartWeb: notExpected("restart") });
    await faults.cancelRun("trn-1");
    expect(cancelled).toEqual(["trn-1"]);
    expect(await faults.runAttempts("trn-1")).toBe(2);
    expect(await faults.runStatus("trn-1")).toBe("canceled");
  });

  test("terminateSandbox ends the sandbox and sandboxStatus reads it back", async () => {
    const api = new FakeSandboxApi();
    const created = (await api.create({ sandboxGroupId: FAKE_DEFAULT_GROUP, name: "factory-turn" })) as { id: string };
    const client = new SandboxClient(api as unknown as SandboxApi);
    const faults = platformFaults({ runs: fakeRuns().runs, sandboxes: async () => client, restartWeb: notExpected("restart") });
    expect(await faults.sandboxStatus(created.id)).toBe("running");
    await faults.terminateSandbox(created.id);
    expect(await faults.sandboxStatus(created.id)).toBe("terminated");
    await expect(faults.terminateSandbox("not a sandbox")).rejects.toThrow("expected a sandbox id");
  });
});

describe("localFaults", () => {
  test("reaches the local run API and refuses what only a deployment has", async () => {
    const { runs, cancelled } = fakeRuns(1);
    const faults = localFaults(runs);
    await faults.cancelRun("local-run");
    expect(cancelled).toEqual(["local-run"]);
    expect(await faults.runAttempts("local-run")).toBe(1);
    for (const refused of [faults.restartWeb(), faults.terminateSandbox("sbx-1"), faults.sandboxStatus("sbx-1")]) await expect(refused).rejects.toThrow("needs a live run");
  });
});
