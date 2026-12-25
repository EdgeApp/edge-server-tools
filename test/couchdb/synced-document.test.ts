import { expect } from 'chai'
import { asNumber, asObject, asOptional, asString } from 'cleaners'
import { describe, it } from 'mocha'
import { DocumentScope } from 'nano'

import { syncedDocument } from '../../src/couchdb/synced-document'

const asConfig = asObject({
  name: asOptional(asString, 'default'),
  count: asOptional(asNumber, 0)
})

type Config = ReturnType<typeof asConfig>

/**
 * Pretends to be a CouchDB database.
 * Like CouchDB, it rejects a write unless it carries the current `_rev`.
 * The `beforeWrite` callback runs before that check,
 * so it can pretend to be another writer that gets there first.
 */
function makeMockDb(
  store: Record<string, { _rev: string; [key: string]: unknown }> = {},
  beforeWrite: () => void = () => {}
): DocumentScope<unknown> {
  let revCounter = 0
  return {
    get: async (id: string) => {
      const doc = store[id]
      if (doc == null)
        throw Object.assign(new Error('not_found'), { error: 'not_found' })
      return { _id: id, ...doc }
    },
    insert: async (doc: {
      _id: string
      _rev?: string
      [key: string]: unknown
    }) => {
      beforeWrite()
      const { _id, ...rest } = doc
      if (store[_id]?._rev !== doc._rev) {
        throw Object.assign(new Error('Document update conflict.'), {
          error: 'conflict'
        })
      }
      const rev = `${++revCounter}-abc`
      store[_id] = { ...rest, _rev: rev }
      return { ok: true, id: _id, rev }
    }
  } as any
}

describe('syncedDocument', function () {
  it('initializes with fallback from cleaner({})', function () {
    const doc = syncedDocument('config', asConfig)
    expect(doc.doc).deep.equals({ name: 'default', count: 0 })
    expect(doc.rev).equals(undefined)
    expect(doc.id).equals('config')
  })

  it('creates missing documents on sync', async function () {
    const doc = syncedDocument('config', asConfig)
    const db = makeMockDb()

    await doc.sync(db)

    expect(doc.doc).deep.equals({ name: 'default', count: 0 })
    expect(doc.rev).to.be.a('string')
  })

  it('creates a missing document that has no contents', async function () {
    const store: Record<string, { _rev: string; [key: string]: unknown }> = {}
    const doc = syncedDocument(
      'config',
      asObject({ name: asOptional(asString) })
    )

    await doc.sync(makeMockDb(store))

    expect(store.config).has.property('_rev', doc.rev)
  })

  it('reads existing clean documents', async function () {
    const store = {
      config: { _rev: '1-existing', name: 'prod', count: 42 }
    }
    const doc = syncedDocument('config', asConfig)
    const db = makeMockDb(store)

    await doc.sync(db)

    expect(doc.doc).deep.equals({ name: 'prod', count: 42 })
    expect(doc.rev).equals('1-existing')
  })

  it('repairs dirty documents (extra fields)', async function () {
    const store = {
      config: { _rev: '1-existing', name: 'prod', count: 42, extra: 'junk' }
    }
    const doc = syncedDocument('config', asConfig)
    const db = makeMockDb(store)

    await doc.sync(db)

    expect(doc.doc).deep.equals({ name: 'prod', count: 42 })
    expect(doc.rev).not.equals('1-existing')
  })

  it('fires onChange when document is created', async function () {
    const doc = syncedDocument('config', asConfig)
    const db = makeMockDb()
    const changes: Config[] = []
    doc.onChange(value => changes.push(value))

    await doc.sync(db)

    expect(changes).to.have.length(1)
    expect(changes[0]).deep.equals({ name: 'default', count: 0 })
  })

  it('does not fire onChange when nothing changed', async function () {
    const store = {
      config: { _rev: '1-existing', name: 'default', count: 0 }
    }
    const doc = syncedDocument('config', asConfig)
    const db = makeMockDb(store)
    await doc.sync(db)

    const changes: Config[] = []
    doc.onChange(value => changes.push(value))
    await doc.sync(db)

    expect(changes).to.have.length(0)
  })

  it('loads the document on a later sync after a failed sync', async function () {
    const store = {
      config: { _rev: '1-existing', name: 'prod', count: 42 }
    }
    const db = makeMockDb(store)
    let couchUp = false
    let getCalls = 0
    const flakyDb = {
      ...db,
      get: async (id: string) => {
        ++getCalls
        if (!couchUp) {
          throw new Error(
            'error happened in your connection. Reason: connect ECONNREFUSED 127.0.0.1:5984'
          )
        }
        return await db.get(id)
      }
    } as any
    const doc = syncedDocument('config', asConfig)

    // The first sync runs while CouchDB is still starting:
    const error = await doc.sync(flakyDb).catch((error: unknown) => error)
    expect(String(error)).contains('ECONNREFUSED')
    expect(doc.rev).equals(undefined)

    // Once CouchDB is up, the next sync must reach it and load the document:
    couchUp = true
    await doc.sync(flakyDb)

    expect(getCalls).equals(2)
    expect(doc.doc).deep.equals({ name: 'prod', count: 42 })
    expect(doc.rev).equals('1-existing')
  })

  describe('write conflicts', function () {
    it('accepts a document that another writer creates during sync', async function () {
      const store: Record<string, { _rev: string; [key: string]: unknown }> = {}
      let writes = 0
      const db = makeMockDb(store, () => {
        ++writes
        store.config = { _rev: '1-other', name: 'prod', count: 42 }
      })
      const doc = syncedDocument('config', asConfig)
      const changes: Config[] = []
      doc.onChange(value => changes.push(value))

      await doc.sync(db)

      expect(writes).equals(1)
      expect(store.config).deep.equals({
        _rev: '1-other',
        name: 'prod',
        count: 42
      })
      expect(doc.doc).deep.equals({ name: 'prod', count: 42 })
      expect(doc.rev).equals('1-other')
      expect(changes).deep.equals([{ name: 'prod', count: 42 }])
    })

    it('repairs a dirty document that arrives during sync', async function () {
      const store: Record<string, { _rev: string; [key: string]: unknown }> = {}
      let writes = 0
      const db = makeMockDb(store, () => {
        if (++writes > 1) return
        store.config = { _rev: '1-other', name: 'prod', extra: 'junk' }
      })
      const doc = syncedDocument('config', asConfig)
      const changes: Config[] = []
      doc.onChange(value => changes.push(value))

      await doc.sync(db)

      expect(writes).equals(2)
      expect(store.config).deep.equals({
        _rev: doc.rev,
        name: 'prod',
        count: 0
      })
      expect(doc.doc).deep.equals({ name: 'prod', count: 0 })
      expect(changes).deep.equals([{ name: 'prod', count: 0 }])
    })

    it('gives up after repeated conflicts', async function () {
      const store: Record<string, { _rev: string; [key: string]: unknown }> = {}
      let writes = 0
      const db = makeMockDb(store, () => {
        store.config = {
          _rev: `${++writes}-other`,
          name: 'other',
          extra: 'junk'
        }
      })
      const doc = syncedDocument('config', asConfig)
      const changes: Config[] = []
      doc.onChange(value => changes.push(value))

      const error = await doc.sync(db).catch((error: unknown) => error)

      expect(error).has.property('error', 'conflict')
      expect(writes).equals(5)
      expect(doc.doc).deep.equals({ name: 'default', count: 0 })
      expect(doc.rev).equals(undefined)
      expect(changes).deep.equals([])
    })

    it('does not retry other write errors', async function () {
      let writes = 0
      const db = makeMockDb({}, () => {
        ++writes
        throw Object.assign(new Error('Only admins may write here.'), {
          error: 'forbidden'
        })
      })
      const doc = syncedDocument('config', asConfig)

      const error = await doc.sync(db).catch((error: unknown) => error)

      expect(error).has.property('error', 'forbidden')
      expect(writes).equals(1)
    })

    it('does not retry a read that fails after a conflict', async function () {
      const store: Record<string, { _rev: string; [key: string]: unknown }> = {
        config: { _rev: '1-existing', name: 'other', extra: 'junk' }
      }
      let reads = 0
      let writes = 0
      const db = makeMockDb(store, () => {
        ++writes
        store.config = { _rev: '2-other', name: 'other', extra: 'junk' }
      })
      const flakyDb = {
        ...db,
        get: async (id: string) => {
          if (++reads > 1) {
            throw Object.assign(new Error('Disk trouble.'), {
              error: 'internal_server_error'
            })
          }
          return await db.get(id)
        }
      } as any
      const doc = syncedDocument('config', asConfig)
      const changes: Config[] = []
      doc.onChange(value => changes.push(value))

      const error = await doc.sync(flakyDb).catch((error: unknown) => error)

      expect(error).has.property('error', 'internal_server_error')
      expect(reads).equals(2)
      expect(writes).equals(1)
      expect(doc.doc).deep.equals({ name: 'default', count: 0 })
      expect(doc.rev).equals(undefined)
      expect(changes).deep.equals([])
    })

    it('writes the last good value when cleanFailStrategy is "preserve"', async function () {
      const store: Record<string, { _rev: string; [key: string]: unknown }> = {
        config: { _rev: '1-existing', name: 'prod', count: 42 }
      }
      let writes = 0
      const db = makeMockDb(store, () => {
        if (++writes > 1) return
        store.config = { _rev: '3-other', name: 'prod', count: 'worse' }
      })
      const doc = syncedDocument('config', asConfig, {
        cleanFailStrategy: 'preserve'
      })
      await doc.sync(db)

      store.config = { _rev: '2-other', name: 'prod', count: 'bad' }
      await doc.sync(db)

      expect(writes).equals(2)
      expect(store.config).deep.equals({
        _rev: doc.rev,
        name: 'prod',
        count: 42
      })
      expect(doc.doc).deep.equals({ name: 'prod', count: 42 })
    })

    it('calls onCleanFail once for each rejected revision', async function () {
      const store: Record<string, { _rev: string; [key: string]: unknown }> = {
        config: { _rev: '1-existing', name: 999, count: 42 }
      }
      let writes = 0
      const db = makeMockDb(store, () => {
        if (++writes > 1) return
        store.config = { _rev: '2-other', name: 'prod', count: 'bad' }
      })
      const errors: unknown[] = []
      const doc = syncedDocument('config', asConfig, {
        onCleanFail: error => errors.push(error)
      })

      await doc.sync(db)

      expect(writes).equals(2)
      expect(errors).has.length(2)
      expect(String(errors[0])).contains('.name')
      expect(String(errors[1])).contains('.count')
    })
  })

  describe('cleanFailStrategy = "reset" (default)', function () {
    it('resets to fallback when document fails cleaner', async function () {
      const store = {
        config: { _rev: '1-existing', name: 'prod', count: 42 }
      }
      const doc = syncedDocument('config', asConfig)
      const db = makeMockDb(store)

      await doc.sync(db)
      expect(doc.doc).deep.equals({ name: 'prod', count: 42 })

      // Corrupt the document:
      store.config = {
        _rev: store.config._rev,
        name: 999 as any,
        count: 'bad' as any
      }

      await doc.sync(db)
      expect(doc.doc).deep.equals({ name: 'default', count: 0 })
    })
  })

  describe('cleanFailStrategy = "preserve"', function () {
    it('preserves last good value when document fails cleaner', async function () {
      const store = {
        config: { _rev: '1-existing', name: 'prod', count: 42 }
      }
      const doc = syncedDocument('config', asConfig, {
        cleanFailStrategy: 'preserve'
      })
      const db = makeMockDb(store)

      await doc.sync(db)
      expect(doc.doc).deep.equals({ name: 'prod', count: 42 })

      store.config = {
        _rev: store.config._rev,
        name: 999 as any,
        count: 'bad' as any
      }

      await doc.sync(db)
      expect(doc.doc).deep.equals({ name: 'prod', count: 42 })
    })

    it('falls back to cleaner({}) when no previous good state exists', async function () {
      const store = {
        config: { _rev: '1-existing', name: 999 as any, count: 'bad' as any }
      }
      const doc = syncedDocument('config', asConfig, {
        cleanFailStrategy: 'preserve'
      })
      const db = makeMockDb(store)

      await doc.sync(db)
      expect(doc.doc).deep.equals({ name: 'default', count: 0 })
    })
  })

  describe('onCleanFail callback', function () {
    it('fires with the error when the cleaner fails', async function () {
      const store = {
        config: { _rev: '1-existing', name: 999 as any, count: 'bad' as any }
      }
      const errors: unknown[] = []
      const doc = syncedDocument('config', asConfig, {
        onCleanFail: error => errors.push(error)
      })
      const db = makeMockDb(store)

      await doc.sync(db)

      expect(errors).to.have.length(1)
      expect(errors[0]).to.be.an('error')
    })

    it('still repairs the document when the callback throws', async function () {
      const store = {
        config: { _rev: '1-existing', name: 999 as any, count: 42 }
      }
      const doc = syncedDocument('config', asConfig, {
        onCleanFail: () => {
          throw new Error('Callback trouble.')
        }
      })

      await doc.sync(makeMockDb(store))

      expect(store.config).deep.equals({
        _rev: doc.rev,
        name: 'default',
        count: 0
      })
    })

    it('does not fire when the cleaner succeeds', async function () {
      const store = {
        config: { _rev: '1-existing', name: 'prod', count: 42 }
      }
      const errors: unknown[] = []
      const doc = syncedDocument('config', asConfig, {
        onCleanFail: error => errors.push(error)
      })
      const db = makeMockDb(store)

      await doc.sync(db)

      expect(errors).to.have.length(0)
    })
  })
})
