import { expect } from 'chai'
import { EventEmitter } from 'events'
import { describe, it } from 'mocha'
import { ServerScope } from 'nano'

import { CouchPool } from '../../src/couchdb/couch-pool'
import {
  asReplicatorSetupDocument,
  ReplicatorSetupDocument
} from '../../src/couchdb/replicator-setup-document'
import {
  setupDatabase,
  SetupDatabaseOptions
} from '../../src/couchdb/setup-database'
import {
  SyncedDocument,
  syncedDocument
} from '../../src/couchdb/synced-document'

interface FakeDoc {
  _id: string
  _rev: string
  [key: string]: unknown
}

interface FakeCluster {
  /** The documents in the cluster's only database. */
  docs: { [id: string]: FakeDoc }

  /** Every document passed to `insert`, in order. */
  writes: Array<{ _id: string; _rev?: string }>

  /** Runs at the start of each read. */
  beforeRead?: () => void | Promise<void>

  /** Runs at the start of each write, before the cluster checks the rev. */
  beforeWrite?: () => void | Promise<void>

  server: ServerScope
}

/**
 * Makes an error shaped like the ones nano throws.
 */
function couchError(statusCode: number, error: string, reason: string): Error {
  return Object.assign(new Error(reason), { statusCode, error, reason })
}

/**
 * Pretends to be a CouchDB cluster that already has the database.
 * Like CouchDB, it rejects a write unless it carries the current `_rev`.
 */
function makeFakeCluster(): FakeCluster {
  let revCount = 0

  const db = {
    // This changes feed never reports anything:
    changesReader: { start: () => new EventEmitter(), stop: () => {} },

    get: async (id: string) => {
      await cluster.beforeRead?.()

      const doc = cluster.docs[id]
      if (doc == null) throw couchError(404, 'not_found', 'missing')
      return { ...doc }
    },

    insert: async (doc: { _id: string; _rev?: string }) => {
      cluster.writes.push(doc)
      await cluster.beforeWrite?.()

      const { _id, _rev, ...rest } = doc
      if (cluster.docs[_id]?._rev !== _rev) {
        throw couchError(409, 'conflict', 'Document update conflict.')
      }
      const rev = `${++revCount}-fake`
      cluster.docs[_id] = { _id, _rev: rev, ...rest }
      return { ok: true, id: _id, rev }
    }
  }

  const cluster: FakeCluster = {
    docs: {},
    writes: [],
    server: {
      db: {
        get: async (name: string) => ({ db_name: name }),
        use: () => db
      },
      session: async () => ({ userCtx: { name: 'admin' } }),
      use: () => db
    } as any
  }
  return cluster
}

/**
 * Puts fake clusters in a pool, with the first one as the default.
 */
function makeFakePool(clusters: { [name: string]: FakeCluster }): CouchPool {
  const clusterNames = Object.keys(clusters)
  const maybeConnect = (name: string): ServerScope | undefined =>
    clusters[name]?.server
  const connect = (name: string): ServerScope => clusters[name].server

  return {
    default: connect(clusterNames[0]),
    defaultName: clusterNames[0],
    clusterNames,
    connect,
    getCredential: () => undefined,
    maybeConnect
  }
}

/**
 * Waits for a promise to fail, and returns the error.
 */
async function getError(promise: Promise<unknown>): Promise<unknown> {
  return await promise.then(
    () => {
      throw new Error('Expected a failure')
    },
    (error: unknown) => error
  )
}

/**
 * Lets all the work the fake clusters have queued finish.
 */
async function flush(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0))
}

interface HeldWrite {
  release: () => void
  fail: (error: Error) => void
}

/**
 * Makes the cluster's next write wait until the test decides its fate.
 */
function holdNextWrite(cluster: FakeCluster): HeldWrite {
  const out: HeldWrite = { release: () => {}, fail: () => {} }
  const held = new Promise<void>((resolve, reject) => {
    out.release = resolve
    out.fail = reject
  })
  cluster.beforeWrite = async () => {
    cluster.beforeWrite = undefined
    await held
  }
  return out
}

/**
 * Makes clean replicator settings that push to this URL,
 * or that have no peer if the URL is missing.
 */
function makeSettingsDocument(peerUrl?: string): ReplicatorSetupDocument {
  const url = 'http://default.example.com'
  return asReplicatorSetupDocument({
    clusters:
      peerUrl == null
        ? { default: { url } }
        : { default: { url, pushTo: ['peer'] }, peer: { url: peerUrl } }
  })
}

interface FakeSettings {
  replicatorSetup: SyncedDocument<ReplicatorSetupDocument>

  /** Saves the settings `makeSettingsDocument` makes, and syncs them. */
  edit: (peerUrl?: string) => Promise<void>
}

/**
 * Makes a replicator settings document, stored in its own fake cluster.
 */
function makeFakeSettings(): FakeSettings {
  const { docs, server } = makeFakeCluster()
  const replicatorSetup = syncedDocument(
    'replicators',
    asReplicatorSetupDocument
  )
  let editCount = 0

  return {
    replicatorSetup,
    edit: async peerUrl => {
      docs.replicators = {
        _id: 'replicators',
        _rev: `${++editCount}-edit`,
        ...makeSettingsDocument(peerUrl)
      }
      await replicatorSetup.sync(server.use('settings'))
    }
  }
}

describe('setupDatabase', function () {
  const id = '_design/example'
  const designDoc = {
    language: 'javascript',
    views: { byDate: { map: 'function (doc) { emit(doc.date) }' } }
  }
  const setup = { name: 'example', documents: { [id]: designDoc } }

  it('accepts a document that replication delivers during setup', async function () {
    const backup = makeFakeCluster()
    const logs1 = makeFakeCluster()
    const logs5 = makeFakeCluster()

    // Replication copies the document from logs1 to logs5
    // after setup has read it on logs5, but before setup writes it:
    logs5.beforeWrite = () => {
      logs5.docs[id] = { ...logs1.docs[id] }
      logs5.beforeWrite = undefined
    }

    const logs: string[] = []
    await setupDatabase(makeFakePool({ backup, logs1, logs5 }), setup, {
      log: message => logs.push(message)
    })

    expect(logs5.docs[id]).deep.equals(logs1.docs[id])
    expect(logs5.writes).has.length(1)
    expect(logs).deep.equals([
      'Writing document "_design/example" in database "example" on cluster "backup".',
      'Writing document "_design/example" in database "example" on cluster "logs1".',
      'Writing document "_design/example" in database "example" on cluster "logs5".'
    ])
  })

  it('writes again over a different document that arrives during setup', async function () {
    const cluster = makeFakeCluster()
    cluster.beforeWrite = () => {
      cluster.docs[id] = { _id: id, _rev: '1-other', views: {} }
      cluster.beforeWrite = undefined
    }

    await setupDatabase(makeFakePool({ default: cluster }), setup, {
      log: () => {}
    })

    const { _id, _rev, ...rest } = cluster.docs[id]
    expect(rest).deep.equals(designDoc)
    expect(cluster.writes.map(doc => doc._rev)).deep.equals([
      undefined,
      '1-other'
    ])
  })

  it('gives up after repeated conflicts', async function () {
    const cluster = makeFakeCluster()
    let otherRevs = 0
    cluster.beforeWrite = () => {
      cluster.docs[id] = { _id: id, _rev: `${++otherRevs}-other`, views: {} }
    }

    const error = await getError(
      setupDatabase(makeFakePool({ default: cluster }), setup, {
        log: () => {}
      })
    )

    expect(error).has.property('error', 'conflict')
    expect(cluster.writes).has.length(5)
  })

  it('keeps a template document that arrives during setup', async function () {
    const cluster = makeFakeCluster()
    const replicated = { _id: 'settings', _rev: '1-other', mode: 'custom' }
    cluster.beforeWrite = () => {
      cluster.docs.settings = replicated
      cluster.beforeWrite = undefined
    }

    await setupDatabase(
      makeFakePool({ default: cluster }),
      { name: 'example', templates: { settings: { mode: 'default' } } },
      { log: () => {} }
    )

    expect(cluster.docs.settings).deep.equals(replicated)
    expect(cluster.writes).has.length(1)
  })

  it('creates a missing template document', async function () {
    const cluster = makeFakeCluster()

    await setupDatabase(
      makeFakePool({ default: cluster }),
      { name: 'example', templates: { settings: { mode: 'default' } } },
      { log: () => {} }
    )

    const { _id, _rev, ...rest } = cluster.docs.settings
    expect(rest).deep.equals({ mode: 'default' })
    expect(cluster.writes).has.length(1)
  })

  it('gives up on a template document after repeated conflicts', async function () {
    const cluster = makeFakeCluster()
    // Every read still says the document is missing:
    cluster.beforeWrite = () => {
      throw couchError(409, 'conflict', 'Document update conflict.')
    }

    const error = await getError(
      setupDatabase(
        makeFakePool({ default: cluster }),
        { name: 'example', templates: { settings: { mode: 'default' } } },
        { log: () => {} }
      )
    )

    expect(error).has.property('error', 'conflict')
    expect(cluster.writes).has.length(5)
  })

  it('fails when it cannot read a template document', async function () {
    const cluster = makeFakeCluster()
    cluster.beforeRead = () => {
      throw couchError(500, 'internal_server_error', 'Disk trouble.')
    }

    const error = await getError(
      setupDatabase(
        makeFakePool({ default: cluster }),
        { name: 'example', templates: { settings: { mode: 'default' } } },
        { log: () => {} }
      )
    )

    expect(error).has.property('error', 'internal_server_error')
    expect(cluster.writes).has.length(0)
  })

  it('does not retry a read that fails after a conflict', async function () {
    const cluster = makeFakeCluster()
    let failedReads = 0
    cluster.beforeWrite = () => {
      cluster.docs[id] = { _id: id, _rev: '1-other', views: {} }
      cluster.beforeRead = () => {
        ++failedReads
        throw couchError(500, 'internal_server_error', 'Disk trouble.')
      }
    }

    const error = await getError(
      setupDatabase(makeFakePool({ default: cluster }), setup, {
        log: () => {}
      })
    )

    expect(error).has.property('error', 'internal_server_error')
    expect(failedReads).equals(1)
    expect(cluster.writes).has.length(1)
  })

  it('does not retry other write errors', async function () {
    const cluster = makeFakeCluster()
    cluster.beforeWrite = () => {
      throw couchError(403, 'forbidden', 'Only admins may write here.')
    }

    const error = await getError(
      setupDatabase(makeFakePool({ default: cluster }), setup, {
        log: () => {}
      })
    )

    expect(error).has.property('error', 'forbidden')
    expect(cluster.writes).has.length(1)
  })

  it('uses the replicator settings from the setup info', async function () {
    const cluster = makeFakeCluster()
    const { edit, replicatorSetup } = makeFakeSettings()
    await edit('http://peer.example.com')

    await setupDatabase(
      makeFakePool({ default: cluster }),
      { name: 'example', replicatorSetup },
      { disableWatching: true, log: () => {} }
    )

    expect(cluster.docs['example.to.peer'].target).equals(
      'http://peer.example.com/example'
    )
  })

  it('prefers the replicator settings from the options', async function () {
    const cluster = makeFakeCluster()
    const infoSettings = makeFakeSettings()
    await infoSettings.edit('http://info.example.com')
    const optionSettings = makeFakeSettings()
    await optionSettings.edit('http://option.example.com')

    await setupDatabase(
      makeFakePool({ default: cluster }),
      { name: 'example', replicatorSetup: infoSettings.replicatorSetup },
      {
        disableWatching: true,
        log: () => {},
        replicatorSetup: optionSettings.replicatorSetup
      }
    )

    expect(cluster.docs['example.to.peer'].target).equals(
      'http://option.example.com/example'
    )
  })

  it('runs once when the replicator settings stay the same', async function () {
    const cluster = makeFakeCluster()
    const { edit, replicatorSetup } = makeFakeSettings()
    await edit('http://peer.example.com')
    let reads = 0
    cluster.beforeRead = () => {
      ++reads
    }

    const cleanup = await setupDatabase(
      makeFakePool({ default: cluster }),
      { name: 'example' },
      { log: () => {}, replicatorSetup }
    )
    await flush()
    cleanup()

    expect(reads).equals(1)
  })

  it('ignores replicator settings that change after cleanup', async function () {
    const cluster = makeFakeCluster()
    const { edit, replicatorSetup } = makeFakeSettings()
    await edit('http://peer-0.example.com')
    const cleanup = await setupDatabase(
      makeFakePool({ default: cluster }),
      { name: 'example' },
      { log: () => {}, replicatorSetup }
    )
    cleanup()

    await edit('http://peer-1.example.com')
    await flush()

    expect(cluster.docs['example.to.peer'].target).equals(
      'http://peer-0.example.com/example'
    )
  })

  it('writes nothing for a peer that is removed during the first run', async function () {
    const cluster = makeFakeCluster()
    const { edit, replicatorSetup } = makeFakeSettings()
    await edit('http://peer.example.com')

    // Hold the first run at its read, while the edit arrives:
    let releaseRead = (): void => {}
    cluster.beforeRead = async () => {
      cluster.beforeRead = undefined
      await new Promise<void>(resolve => {
        releaseRead = resolve
      })
    }
    const setupPromise = setupDatabase(
      makeFakePool({ default: cluster }),
      { name: 'example' },
      { log: () => {}, replicatorSetup }
    )
    await flush()
    // The run has reached its read:
    expect(cluster.beforeRead).equals(undefined)
    await edit()
    releaseRead()
    const cleanup = await setupPromise
    await flush()
    cleanup()

    expect(cluster.writes).deep.equals([])
  })

  it('applies replicator settings that change during the first run', async function () {
    const cluster = makeFakeCluster()
    const { edit, replicatorSetup } = makeFakeSettings()
    await edit('http://peer-0.example.com')

    // Hold the first run at its write, while the edit arrives:
    const heldWrite = holdNextWrite(cluster)
    const setupPromise = setupDatabase(
      makeFakePool({ default: cluster }),
      { name: 'example' },
      { log: () => {}, replicatorSetup }
    )
    await flush()
    await edit('http://peer-1.example.com')
    heldWrite.release()
    const cleanup = await setupPromise
    await flush()
    cleanup()

    expect(cluster.docs['example.to.peer'].target).equals(
      'http://peer-1.example.com/example'
    )
  })

  /**
   * Starts a process that loads its replicator settings
   * from the same database it sets up, and returns what it writes.
   */
  async function startWithStoredSettings(
    opts: SetupDatabaseOptions
  ): Promise<FakeCluster['writes']> {
    const cluster = makeFakeCluster()
    cluster.docs.replicators = {
      _id: 'replicators',
      _rev: '1-stored',
      ...makeSettingsDocument('http://peer.example.com')
    }
    const replicatorSetup = syncedDocument(
      'replicators',
      asReplicatorSetupDocument
    )

    const cleanup = await setupDatabase(
      makeFakePool({ default: cluster }),
      { name: 'settings', syncedDocuments: [replicatorSetup] },
      { log: () => {}, replicatorSetup, ...opts }
    )
    await flush()
    cleanup()

    // Every case needs the settings to load:
    expect(replicatorSetup.rev).equals('1-stored')
    return cluster.writes
  }

  it('applies replicator settings that first load during setup', async function () {
    const writes = await startWithStoredSettings({})
    expect(writes.map(doc => doc._id)).deep.equals(['settings.to.peer'])
  })

  it('writes nothing when syncOnly loads the replicator settings', async function () {
    const writes = await startWithStoredSettings({ syncOnly: true })
    expect(writes).deep.equals([])
  })

  it('does not run again when watching is disabled', async function () {
    const writes = await startWithStoredSettings({ disableWatching: true })
    expect(writes).deep.equals([])
  })

  it('ends with the latest replicator settings after two quick edits', async function () {
    const cluster = makeFakeCluster()
    const { edit, replicatorSetup } = makeFakeSettings()
    await edit('http://peer-0.example.com')
    const cleanup = await setupDatabase(
      makeFakePool({ default: cluster }),
      { name: 'example' },
      { log: () => {}, replicatorSetup }
    )

    // Hold the first run at its write, while the second edit arrives:
    const heldWrite = holdNextWrite(cluster)
    await edit('http://peer-1.example.com')
    await flush()
    await edit('http://peer-2.example.com')
    await flush()
    heldWrite.release()
    await flush()
    cleanup()

    expect(cluster.docs['example.to.peer'].target).equals(
      'http://peer-2.example.com/example'
    )
  })

  it('reports a failed rerun and still applies the next settings', async function () {
    const cluster = makeFakeCluster()
    const { edit, replicatorSetup } = makeFakeSettings()
    await edit('http://peer-0.example.com')
    const errors: unknown[] = []
    const cleanup = await setupDatabase(
      makeFakePool({ default: cluster }),
      { name: 'example' },
      {
        log: () => {},
        onError: error => errors.push(error),
        replicatorSetup
      }
    )

    // Fail the first run's write, after the second edit arrives:
    const heldWrite = holdNextWrite(cluster)
    await edit('http://peer-1.example.com')
    await flush()
    await edit('http://peer-2.example.com')
    await flush()
    heldWrite.fail(couchError(403, 'forbidden', 'Only admins may write here.'))
    await flush()
    cleanup()

    expect(errors).has.length(1)
    expect(errors[0]).has.property('error', 'forbidden')
    expect(cluster.docs['example.to.peer'].target).equals(
      'http://peer-2.example.com/example'
    )
  })

  it('applies the next settings while an earlier read has no answer', async function () {
    const cluster = makeFakeCluster()
    const { edit, replicatorSetup } = makeFakeSettings()
    await edit('http://peer-0.example.com')
    const cleanup = await setupDatabase(
      makeFakePool({ default: cluster }),
      { name: 'example' },
      { log: () => {}, replicatorSetup }
    )

    cluster.beforeRead = async () => {
      cluster.beforeRead = undefined
      await new Promise(() => {})
    }
    await edit('http://peer-1.example.com')
    await flush()
    await edit('http://peer-2.example.com')
    await flush()
    cleanup()

    expect(cluster.docs['example.to.peer'].target).equals(
      'http://peer-2.example.com/example'
    )
  })

  it('only logs in a dry run', async function () {
    const cluster = makeFakeCluster()

    const logs: string[] = []
    await setupDatabase(
      makeFakePool({ default: cluster }),
      { ...setup, templates: { settings: { mode: 'default' } } },
      { dryRun: true, log: message => logs.push(message) }
    )

    expect(cluster.writes).has.length(0)
    expect(logs).deep.equals([
      'dry-run: Writing document "_design/example" in database "example" on cluster "default".',
      'dry-run: Writing document "settings" in database "example" on cluster "default".'
    ])
  })
})
