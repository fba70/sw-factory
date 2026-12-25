import { randomBytes } from "node:crypto";

type Status = "creating" | "running" | "suspending" | "suspended" | "resuming" | "errored" | "terminated";
type Policy = { type: "allow-all" | "deny-all" } | { type: "allow-list"; hosts: readonly string[]; headers?: Readonly<Record<string, Readonly<Record<string, string>>>> };

export interface FakeSandbox {
  id: string;
  name: string | null;
  status: Status;
  /** As given at create, with the headers no read returns. */
  networkPolicy: Policy;
  env: Record<string, string>;
  snapshotId: string | null;
  persistent: boolean;
  timeoutSeconds: number | null;
  files: Map<string, Uint8Array>;
  commands: string[];
  createdAt: Date;
}

export interface FakeExecResult {
  exitCode?: number;
  stdout?: string;
  stderr?: string;
}

type Method = "create" | "get" | "list" | "exec" | "upload" | "download" | "stop" | "setTimeout" | "terminate" | "snapshots.create" | "snapshots.get" | "snapshots.delete";

const id = (prefix: string) => `${prefix}-${randomBytes(10).toString("hex")}`;
const notFound = (what: string) => Object.assign(new Error(`${what} not found`), { statusCode: 404 });

export class FakeSandboxApi {
  readonly sandboxes = new Map<string, FakeSandbox>();
  readonly snapshotList: { id: string; sourceSandboxId: string; status: "available" | "failed" }[] = [];
  readonly calls: Method[] = [];
  /** Snapshots deleted through the API, in order. */
  readonly deletedSnapshots: string[] = [];
  onExec: (command: string, sandbox: FakeSandbox) => FakeExecResult | Promise<FakeExecResult> = () => ({});
  private readonly stalled = new Set<Method>();
  private readonly failures = new Map<Method, unknown[]>();

  stall(method: Method): void {
    this.stalled.add(method);
  }

  failNext(method: Method, ...errors: unknown[]): void {
    this.failures.set(method, [...(this.failures.get(method) ?? []), ...errors]);
  }

  private async enter(method: Method): Promise<void> {
    this.calls.push(method);
    if (this.stalled.has(method)) await new Promise(() => {});
    const error = this.failures.get(method)?.shift();
    if (error !== undefined) throw error;
  }

  private sandbox(sandboxId: string): FakeSandbox {
    const sandbox = this.sandboxes.get(sandboxId);
    if (!sandbox) throw notFound(`sandbox ${sandboxId}`);
    return sandbox;
  }

  private view(sandbox: FakeSandbox) {
    const { id, name, status, networkPolicy, createdAt } = sandbox;
    const shown = networkPolicy.type === "allow-list" ? { type: networkPolicy.type, hosts: networkPolicy.hosts } : networkPolicy;
    return { id, name, status, networkPolicy: shown, createdAt: createdAt.toISOString() };
  }

  deleteSnapshot(snapshotId: string): void {
    const index = this.snapshotList.findIndex((snapshot) => snapshot.id === snapshotId);
    if (index === -1) throw notFound(`snapshot ${snapshotId}`);
    this.snapshotList.splice(index, 1);
  }

  async create(input: { snapshotId?: string; name?: string; networkPolicy?: Policy; env?: Record<string, string>; timeoutSeconds?: number; persistent?: boolean }) {
    await this.enter("create");
    if (input.snapshotId !== undefined && !this.snapshotList.some((snapshot) => snapshot.id === input.snapshotId)) {
      throw notFound(`snapshot ${input.snapshotId}`);
    }
    const sandbox: FakeSandbox = {
      id: id("sbx"),
      name: input.name ?? null,
      status: "running",
      networkPolicy: input.networkPolicy ?? { type: "allow-all" },
      env: input.env ?? {},
      snapshotId: input.snapshotId ?? null,
      persistent: input.persistent ?? false,
      timeoutSeconds: input.timeoutSeconds ?? null,
      files: new Map(),
      commands: [],
      createdAt: new Date(),
    };
    this.sandboxes.set(sandbox.id, sandbox);
    return { ...this.view(sandbox), status: "creating" as const };
  }

  async get(sandboxId: string) {
    await this.enter("get");
    return this.view(this.sandbox(sandboxId));
  }

  async list(input: { status?: Status[]; name?: string; limit?: number; cursor?: string } = {}) {
    await this.enter("list");
    const matches = [...this.sandboxes.values()].filter((sandbox) => (!input.status || input.status.includes(sandbox.status)) && (input.name === undefined || sandbox.name === input.name));
    const limit = input.limit ?? 20;
    const from = input.cursor === undefined ? 0 : matches.findIndex((sandbox) => sandbox.id === input.cursor) + 1;
    const page = matches.slice(from, from + limit);
    return { sandboxes: page.map((sandbox) => this.view(sandbox)), next: from + limit < matches.length ? page.at(-1)!.id : null };
  }

  /** Like the platform, it resumes a suspended sandbox. */
  async exec(sandboxId: string, command: string, _options: { signal?: AbortSignal | undefined; killAfterMs?: number } = {}) {
    await this.enter("exec");
    const sandbox = this.sandbox(sandboxId);
    if (sandbox.status === "terminated") throw Object.assign(new Error(`sandbox ${sandboxId} is terminated`), { statusCode: 410 });
    if (sandbox.status === "suspended") sandbox.status = "running";
    sandbox.commands.push(command);
    const result = await this.onExec(command, sandbox);
    async function* events() {
      if (result.stdout) yield { type: "output" as const, stream: "stdout" as const, data: result.stdout };
      if (result.stderr) yield { type: "output" as const, stream: "stderr" as const, data: result.stderr };
      yield { type: "exit" as const, exit_code: result.exitCode ?? 0 };
    }
    return events();
  }

  async upload(sandboxId: string, path: string, data: string | Uint8Array) {
    await this.enter("upload");
    this.sandbox(sandboxId).files.set(path, typeof data === "string" ? new TextEncoder().encode(data) : data);
  }

  async download(sandboxId: string, path: string) {
    await this.enter("download");
    const data = this.sandbox(sandboxId).files.get(path);
    if (!data) throw notFound(path);
    return { data: Buffer.from(data), size: data.byteLength };
  }

  async stop(sandboxId: string) {
    await this.enter("stop");
    this.halt(this.sandbox(sandboxId));
  }

  private halt(sandbox: FakeSandbox): void {
    if (sandbox.status === "running" || sandbox.status === "creating") sandbox.status = sandbox.persistent ? "suspended" : "terminated";
  }

  async setTimeout(sandboxId: string, seconds: number) {
    await this.enter("setTimeout");
    this.sandbox(sandboxId).timeoutSeconds = seconds;
  }

  async terminate(sandboxId: string) {
    await this.enter("terminate");
    this.sandbox(sandboxId).status = "terminated";
  }

  readonly snapshots = {
    /** Like the platform, a snapshot stops its sandbox. */
    create: async (sandboxId: string) => {
      await this.enter("snapshots.create");
      const source = this.sandbox(sandboxId);
      const snapshot = { id: id("snap"), sourceSandboxId: source.id, status: "available" as const };
      this.snapshotList.push(snapshot);
      this.halt(source);
      return { id: snapshot.id, status: "creating" as const, sizeBytes: null };
    },
    get: async (snapshotId: string) => {
      await this.enter("snapshots.get");
      const snapshot = this.snapshotList.find((candidate) => candidate.id === snapshotId);
      if (!snapshot) throw notFound(`snapshot ${snapshotId}`);
      return { id: snapshot.id, status: snapshot.status, sizeBytes: snapshot.status === "available" ? 380_952_222 : null };
    },
    /** Like the platform, a snapshot already deleted is no error. */
    delete: async (snapshotId: string) => {
      await this.enter("snapshots.delete");
      const index = this.snapshotList.findIndex((candidate) => candidate.id === snapshotId);
      if (index !== -1) this.snapshotList.splice(index, 1);
      this.deletedSnapshots.push(snapshotId);
    },
  };
}
