/**
 * Runs `fn` for a key only after earlier calls for the same key finish.
 * Stops two players joining one table (or both starting hand N+1) from racing on the same row.
 * shortcut: in-process only, switch to a DB advisory lock if the API runs on several instances.
 */
export function oneAtATime<K, T>(chains: Map<K, Promise<unknown>>, key: K, fn: () => Promise<T>): Promise<T> {
  const run = (chains.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
  chains.set(key, run);
  void run.catch(() => {}).finally(() => { if (chains.get(key) === run) chains.delete(key); });
  return run;
}
