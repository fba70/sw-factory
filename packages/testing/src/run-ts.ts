/** The command that runs a TypeScript file in its own process, from any working directory: `[...RUN_TS, "/path/file.ts"]`. */
export const RUN_TS: readonly [string, ...string[]] = [process.execPath, "--import", import.meta.resolve("tsx")];

/** RUN_TS for use inside a shell command line. */
export const RUN_TS_SHELL = RUN_TS.map((part) => `'${part}'`).join(" ");
