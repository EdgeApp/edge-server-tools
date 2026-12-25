import { Cleaner, uncleaner } from 'cleaners'
import { DocumentScope } from 'nano'
import { makeEvent, OnEvent } from 'yavent'

import { matchJson } from '../util/match-json'
import { withMutex } from '../util/with-mutex'
import { asMaybeNotFoundError } from './couch-error-cleaners'
import { retryOnConflict } from './retry-on-conflict'

/**
 * Babysits a Couch document, ensuring it exists and is clean.
 *
 * The `sync` method fetches, cleans, and updates the document
 * on the database (which might involve creating the document).
 * It then updates the babysitter object with the final result
 * and calls `onChange` if the contents or rev differ.
 */
export interface SyncedDocument<T> {
  doc: T
  rev?: string

  readonly id: string
  readonly onChange: OnEvent<T>

  /**
   * Syncs the document with the database.
   * Creates or repairs missing or unclean documents.
   *
   * If another writer changes the document first, `sync` reads it again,
   * and writes again only if it still needs to, up to 5 attempts in all.
   * If the last attempt conflicts too, `sync` throws that conflict.
   * It throws all other database failures right away.
   */
  readonly sync: (db: DocumentScope<unknown>) => Promise<void>
}

/**
 * Babysits a Couch document, ensuring it exists and is clean.
 *
 * The cleaner should be able to turn the empty object (`{}`)
 * into a valid fallback value, such as by using `asMaybe`.
 * The fallback will be the initial value of the returned babysitter,
 * until `sync` is called to sync with the database.
 */
export interface SyncedDocumentOptions {
  cleanFailStrategy?: 'preserve' | 'reset'
  onCleanFail?: (error: unknown) => void
}

export function syncedDocument<T>(
  id: string,
  cleaner: Cleaner<T>,
  opts: SyncedDocumentOptions = {}
): SyncedDocument<T> {
  const { cleanFailStrategy = 'reset', onCleanFail } = opts
  const wasDocument = uncleaner(cleaner)
  const [on, emit] = makeEvent<T>()

  const out: SyncedDocument<T> = {
    doc: cleaner({}),
    rev: undefined,
    id,
    onChange: on,

    sync: withMutex(async (db: DocumentScope<unknown>): Promise<void> => {
      await retryOnConflict(async () => {
        const { _id, _rev, ...rest } = await db.get(id).catch(error => {
          if (asMaybeNotFoundError(error) == null) throw error
          return { _id: id, _rev: undefined }
        })

        let clean: T
        try {
          clean = cleaner(rest)
        } catch (error) {
          try {
            onCleanFail?.(error)
          } catch {}
          clean = cleanFailStrategy === 'preserve' ? out.doc : cleaner({})
        }

        const dirty = wasDocument(clean)
        if (_rev == null || !matchJson(dirty, rest)) {
          const result = await db.insert({ _id, _rev, ...dirty })
          out.rev = result.rev
          out.doc = clean
          emit(clean)
        } else if (out.rev !== _rev) {
          out.rev = _rev
          out.doc = clean
          emit(clean)
        }
      })
    })
  }
  return out
}
