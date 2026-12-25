import { asMaybeConflictError } from './couch-error-cleaners'

/**
 * How many times a step may write a document
 * before we give up on conflicts.
 */
const MAX_WRITE_ATTEMPTS = 5

/**
 * Runs a read-then-write step,
 * and runs it again if the write fails with a conflict.
 *
 * Replication or another process can deliver a document between our read
 * and our write, which makes CouchDB reject the write. Reading again usually
 * shows the document we wanted, so the step has nothing left to do.
 * If not, the step writes again, on top of the new revision.
 */
export async function retryOnConflict(
  step: () => Promise<void>
): Promise<void> {
  for (let attempt = 1; ; ++attempt) {
    try {
      await step()
      return
    } catch (error) {
      if (asMaybeConflictError(error) == null) throw error
      if (attempt >= MAX_WRITE_ATTEMPTS) throw error
    }
  }
}
