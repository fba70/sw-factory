/**
 * What a failed `fetch` carries. Node throws a bare `TypeError: fetch failed` and puts the socket or TLS error, with its
 * code, on `cause`. Only a TypeError is opened, so a database error a query library wraps never reads as a network failure.
 */
const transportError = (error: Error): Error => (error instanceof TypeError && error.cause instanceof Error ? error.cause : error);

/** The transport code of a network failure, such as ECONNREFUSED or CERT_HAS_EXPIRED; null when the error has none. */
export function transportCode(error: Error): string | null {
  const { code } = transportError(error) as { code?: unknown };
  return typeof code === "string" ? code : null;
}

/** An error's text for a person, with the network failure behind a bare `fetch failed`. */
export function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const transport = transportError(error);
  if (transport === error) return error.message;
  // Node reports a host with several addresses as one error with an empty message and a code.
  return `${error.message}: ${transport.message || (transportCode(error) ?? transport.name)}`;
}
