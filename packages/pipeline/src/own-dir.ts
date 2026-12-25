const q = (arg: string) => `'${arg.replaceAll("'", `'\\''`)}'`;

/** Makes a directory only this user owns, or fails: anything else at the path could be the agent's. */
export const ownDir = (dir: string, mode: "0700" | "0755") => [
  `install -d -m ${mode} ${q(dir)}`,
  `if [ -L ${q(dir)} ] || [ -z "$(find ${q(dir)} -maxdepth 0 -type d -user "$(id -u)" -perm ${mode.slice(1)})" ]; then echo ${q(`${dir} is not a directory only this user owns`)} >&2; exit 1; fi`,
];
