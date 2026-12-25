import { SnapshotId } from "@factory/core";
import { describe, expect, test } from "@factory/testing/test";
import { randomBytes } from "node:crypto";
import type { CreateSandbox, SandboxClient, SandboxInfo } from "./client";
import { connectPlatform } from "./platform";

const live = process.env.VERCEL_LIVE_TESTS === "1";
const BASE_SCRIPT = "/opt/factory/base.sh";

describe.skipIf(!live)("a real sandbox, which costs money", () => {
  async function withSandboxes(use: (sandboxes: SandboxClient, create: (spec?: Partial<CreateSandbox>) => Promise<SandboxInfo>) => Promise<void>) {
    const sandboxes = await connectPlatform(process.env, "the live test").sandboxes();
    const name = `live-test-${randomBytes(4).toString("hex")}`;
    const create = async (spec: Partial<CreateSandbox> = {}) => {
      const { id } = await sandboxes.create({ name, source: { kind: "image" }, networkPolicy: { type: "allow-all" }, timeoutSeconds: 900, ...spec });
      return sandboxes.waitUntilRunning(id);
    };
    try {
      await use(sandboxes, create);
    } finally {
      for (const left of await sandboxes.listAll({ name })) await sandboxes.terminate(left.id);
    }
  }

  test("runs as root, moves files both ways, contains the agent, and resumes with its files", () =>
    withSandboxes(async (sandboxes, create) => {
      const { id, name } = await create({ persistent: true });
      expect((await sandboxes.listAll({ name: name! })).map((s) => s.id)).toEqual([id]);
      expect(await sandboxes.exec(id, "id -u; pwd; echo warn >&2; exit 3")).toEqual({ exitCode: 3, stdout: "0\n/\n", stderr: "warn\n" });
      await expect(sandboxes.exec(id, "sleep 60", { timeoutMs: 3_000 })).rejects.toThrow("timed out after 3000 ms");
      await sandboxes.execOrThrow(id, `bash ${BASE_SCRIPT} verify-live`);

      const bytes = new Uint8Array(randomBytes(3_000_000));
      await sandboxes.writeFile(id, "/opt/factory/live.bin", bytes);
      expect(await sandboxes.execOrThrow(id, "stat -c '%U:%G %a' /opt/factory/live.bin")).toBe("root:root 644\n");
      await sandboxes.execOrThrow(id, "chmod 0600 /opt/factory/live.bin");
      expect(Buffer.compare(await sandboxes.readFile(id, "/opt/factory/live.bin"), bytes)).toBe(0);
      await expect(sandboxes.readFile(id, "/opt/factory/none")).rejects.toMatchObject({ statusCode: 404 });

      await sandboxes.setTimeout(id, 1_800);
      await sandboxes.stop(id);
      expect(["suspending", "suspended"]).toContain((await sandboxes.get(id)).status);
      expect(await sandboxes.execOrThrow(id, "sha256sum < /opt/factory/live.bin | wc -l")).toBe("1\n");
      expect(Buffer.compare(await sandboxes.readFile(id, "/opt/factory/live.bin"), bytes)).toBe(0);

      await sandboxes.terminate(id);
      await sandboxes.terminate(id);
      await expect(sandboxes.get(id)).rejects.toMatchObject({ statusCode: 404 });
    }),
    { timeout: 900_000 },
  );

  test("reaches only the hosts it is allowed, and the firewall replaces a header in any letter case", () =>
    withSandboxes(async (sandboxes, create) => {
      const { id } = await create({ networkPolicy: { type: "allow-list", hosts: ["registry.npmjs.org", "postman-echo.com"], headers: { "postman-echo.com": { authorization: "Bearer from-firewall" } } } });
      await sandboxes.execOrThrow(id, "curl -fsS --max-time 20 -o /dev/null https://registry.npmjs.org/left-pad");
      expect((await sandboxes.exec(id, "curl -fsS --max-time 20 -o /dev/null https://example.com")).exitCode).not.toBe(0);
      for (const header of ["authorization", "Authorization"]) {
        const echoed = await sandboxes.execOrThrow(id, `curl -fsS --http1.1 --max-time 20 -H '${header}: Bearer placeholder' https://postman-echo.com/headers`);
        expect(echoed).toContain("Bearer from-firewall");
        expect(echoed).not.toContain("placeholder");
      }
      expect(JSON.stringify(await sandboxes.get(id))).not.toContain("from-firewall");
    }),
    { timeout: 600_000 },
  );

  test("a snapshot outlives its builder and starts another sandbox", () =>
    withSandboxes(async (sandboxes, create) => {
      const builder = await create();
      await sandboxes.execOrThrow(builder.id, "echo warm > /opt/factory/warm");
      const snapshot = await sandboxes.snapshot(builder.id);
      try {
        await sandboxes.terminate(builder.id);
        expect(await sandboxes.getSnapshot(snapshot.id)).toMatchObject({ status: "available" });
        const restored = await create({ source: { kind: "snapshot", snapshotId: snapshot.id } });
        expect(await sandboxes.execOrThrow(restored.id, "cat /opt/factory/warm")).toBe("warm\n");
      } finally {
        await sandboxes.deleteSnapshot(SnapshotId.parse(snapshot.id));
      }
      expect(await sandboxes.getSnapshot(snapshot.id)).toBeNull();
    }),
    { timeout: 900_000 },
  );
});
