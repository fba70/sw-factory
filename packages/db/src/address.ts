/** Neon's pooler (PgBouncer in transaction mode) answers on the endpoint's own host name with this suffix on its first label. */
const POOLER_SUFFIX = "-pooler";

/** False for text that is not an address: `new URL` would throw an error that carries the password. */
export const isPooled = (address: string): boolean => URL.canParse(address) && new URL(address).hostname.split(".")[0]!.endsWith(POOLER_SUFFIX);

/** Session state (LISTEN, session locks, connection options) is lost behind the pooler, so work that needs it fails here instead of misbehaving later. */
export function requireDirect(address: string, what: string): void {
  if (isPooled(address)) throw new Error(`${what} needs the direct database address, and got the pooled one: set DATABASE_URL_UNPOOLED`);
}

/** The address for live updates, migrations and tasks. DATABASE_URL serves too where it is not a pooled address. */
export function directAddress(env: Record<string, string | undefined>): string {
  const address = env.DATABASE_URL_UNPOOLED || env.DATABASE_URL;
  if (!address) throw new Error("DATABASE_URL_UNPOOLED is not set");
  requireDirect(address, "this process");
  return address;
}
