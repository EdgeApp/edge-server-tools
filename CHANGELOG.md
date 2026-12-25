# edge-server-tools

## Unreleased

- fixed: Apply replicator settings that change during the first setup run, unless `disableWatching` is set.
- fixed: Retried replication document writes use the latest replicator settings.
- fixed: Retry setup document writes that conflict with replication or another process, up to 5 attempts in all.
- fixed: `syncedDocument.sync` no longer fails when another process writes the same document at the same time.

## 0.2.25 (2026-12-14)

- fixed: Do not create rolling-database list entries on `syncOnly` processes, so a sync-only process can no longer register a period database it will not physically create.
- fixed: `syncedDocument.sync` and the rolling-database list read recover after a failed call. Previously one failure, such as CouchDB refusing connections while it restarts, made every later call reject with the same error without contacting the database, until the process restarted.

## 0.2.24 (2026-03-18)

- added: `syncedDocument` accepts an optional `SyncedDocumentOptions` object with `cleanFailStrategy` (`'preserve'` to keep the last good value, `'reset'` to revert to defaults) and `onCleanFail` callback for notification when the cleaner rejects a document.

## 0.2.23 (2025-09-11)

- added: Accept a chunk size for rolling database streaming queries.
- fixed: Use the `watchCluster` to filter rolling databases, not the default pool cluster.

## 0.2.22 (2025-07-03)

- fixed: Correctly ignore archived rolling databases.

## 0.2.21 (2025-05-12)

- added: A new `CouchPool` class that can be passed to `setupDatabase`. This will create databases across multiple clusters.
- deprecated: Passing a `ServerScope` to `setupDatabase`. Use the `CouchPool` instead.
- deprecated: `SetupDatabaseOptions.currentCluster`. Use the `CouchPool` instead.
- deprecated: `autoReplication`. Use `setupDatabase` instead.

## 0.2.20 (2024-10-11)

- fixed: Add missing TypeScript entrypoint.

## 0.2.19 (2024-01-30)

- changed: Upgraded nano to 10.1.3

## 0.2.18 (2022-10-14)

- fixed: Apply the rolling database tags to the list database.
- removed: Ignore the rolling database `useArchived` flag, and instead rely on the replicator setup to decide what to query.

## 0.2.17 (2022-09-12)

- added: Add a `DatabaseSetup.tags` array, which we match with the `include` and `exclude` filters in addition to the database name.
- changed: Auto-upgrade replication setup documents in the database. Deprecated fields will turn into modern fields.
- changed: Use replication documents to control which databases should exist on which clusters.
- changed: Add an `#archived` tag to rolling databases that have the `archived` mode, instead of setting `ignoreMissing` to true.
- deprecated: Replace the `ignoreMissing` flag with the tagging and filtering system.

## 0.2.16 (2022-08-31)

- added: Add a `RollingDatabase.reduce` method.
- fixed: Correctly handle `useArchived` in all rolling database methods.

## 0.2.15 (2022-07-21)

- added: Add a `AggregateError` ponyfill and related utilities.
- added: Expose our Couch error cleaners for outside consumption.

## 0.2.14 (2022-07-18)

- changed: Merge the `include` and `exclude` lists from the source and destination replication targets. Before, we only considered the destination.

## 0.2.13 (2022-07-07)

- added: Add a `viewToStream` utility function.
- deprecated: Deprecate the `forEachDocument` utility. Use `viewToStream` instead.

## 0.2.12 (2022-06-21)

- fixed: Do not auto-replicate databases that are set to `ignoreMissing`, such as archived rolling databases.

## 0.2.11 (2022-06-13)

- added: Accept `pushTo` and `pullFrom` fields in the replicator setup document.
- changed: Accept `replicatorSetup` as a `setupDatabase` config option.
- changed: Reorganize the documentation, including a more tutorial-like section about database setup.
- deprecated: Replicator setup documents should remove `mode` and use `pushTo` or `pullFrom` instead.
- deprecated: `DatabaseSetup.replicatorSetup`. Pass this in the options parameter instead.

## 0.2.10 (2022-03-09)

- added: Add `RollingDatabase.listAsStream` and `RollingDatabase.viewAsStream` methods.

## 0.2.9 (2022-02-07)

- added: Add a `makeRollingDatabase` function to manage collections of time-based databases.

## 0.2.8 (2021-11-15)

- added: Return cleanup routines from `setupDatabase` & `watchDatabase`.
- added: Add a `DatabaseSetup.onChange` callback.
- added: Add a `SetupDatabaseOptions.onError` callback.
- fixed: Make `SetupDatabaseOptions.disableWatching` work as expected.

## 0.2.7 (2021-10-28)

- fixed: Create Mango views with the `partitioned` flag as-passed.
- fixed: Make database creation more reliable.
- added: Add a `makeJsDesign` helper function.
- added: Add `include` and `exclude` filters to the replication setup document.

## 0.2.6 (2021-09-30)

- fixed: Fix the auto-generated replication document names to use periods.

## 0.2.5 (2021-09-17)

- added: Documentation for the `syncedDocument` function
- added: Give the `databaseSetup` helper replication setup options.
- changed: Loosen the `errorCause` types to allow `unknown` causes.
- deprecated: The `autoReplication` functionality has been replaced by `databaseSetup`, and will be removed in the next breaking release.

## 0.2.4 (2021-09-07)

- added: A `SyncedDocument` type, which keeps a document clean on the database, and maintains a local in-memory copy as well.
- added: A `watchDatabase` function, which subscribes to changes in a CouchDB database.
- added: A `CouchSetup.syncedDocuments` parameter to automatically set up (and maybe watch) synced documents.
- added: A `disableWatching` option to the `setupDatabase` function.
- added: A `wait` option to the `PeriodicTask.start` method.

## 0.2.3 (2021-06-30)

- fixed: Improve compatibility with older Node.js versions without `??` support.

## 0.2.2 (2021-06-30)

- added: Declare the CouchDb `emit` method as a global variable.

## 0.2.1 (2021-06-29)

- fixed: Create template documents with the correct contents.

## 0.2.0 (2021-06-25)

- added: A `asCouchDoc` cleaner function.
- added: A `forEachDocument` Couch utility function.
- added: A `bulkGet` Couch utility function.
- added: A new `setupDatabase` helper to replace `prepareCouch` and `rebuildCouch`.
- added: Type definitions & helper methods for working with design documents.
- added: A new `errorCause` function based on the [error cause TC39 proposal](https://github.com/tc39/proposal-error-cause).
- changed: Add ESM entry point for modern Node.js versions.
- changed: Add required `databases` parameter to `autoReplication`.
- changed: Improve error handling, removing `ServerUtilError` in favor of `errorCause`.
- fixed: Improved `autoReplication` and `dbReplication` functions.
- removed: `prepareCouch` - Use `setupDatabase` instead.
- removed: `rebuildCouch` - Use `setupDatabase` instead.
- removed: `ServerUtilError` - Use `errorCause` instead.

## 0.1.0 (2021-03-19)

- added: Initial publish
