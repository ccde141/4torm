const QUIET_PERIOD_MS = 15_000;

/** Only an authoritative terminal result may interrupt a pending stream read. */
export function watchQuietStream(
  inspect: (signal: AbortSignal) => Promise<Error | undefined>,
  interrupt: (error: Error) => void,
) {
  const lifetime = new AbortController();
  let lastRead = Date.now();
  let generation = 0;
  let timer = setTimeout(check, QUIET_PERIOD_MS);

  async function check() {
    const remaining = QUIET_PERIOD_MS - (Date.now() - lastRead);
    if (remaining > 0) {
      timer = setTimeout(check, remaining);
      return;
    }
    const before = generation;
    const terminal = await inspect(lifetime.signal).catch(() => undefined);
    if (lifetime.signal.aborted) return;
    if (terminal && before === generation) {
      interrupt(terminal);
      return;
    }
    timer = setTimeout(check, QUIET_PERIOD_MS);
  }

  return {
    received() { generation++; lastRead = Date.now(); },
    close() { clearTimeout(timer); lifetime.abort(); },
  };
}
