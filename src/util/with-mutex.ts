/**
 * Causes the passed function to never run in parallel.
 *
 * Each call waits for the previous call to settle, then runs.
 * A call that fails only rejects its own caller,
 * so the calls queued behind it still run.
 */
export function withMutex<A extends unknown[], R>(
  f: (...args: A) => Promise<R>
): (...args: A) => Promise<R> {
  // Settles once the most recent call settles, and never rejects.
  // Chaining onto a rejected promise would skip `f` and hand every
  // later caller the same old error:
  let tail: Promise<unknown> = Promise.resolve()

  return async (...args: A): Promise<R> => {
    const out = tail.then(async () => await f(...args))
    tail = out.then(
      () => undefined,
      () => undefined
    )
    return await out
  }
}
