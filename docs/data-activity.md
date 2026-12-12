# DataActivity

DataActivity records successful Model and DataBuilder writes in a collection. It is
disabled by default and requires the same document-store capability used by
DataBuilder. Enabling it does not register persistence validators, change atomic
filters, or change Model return values.

## Configuration

```ts
import { WebApplication, DataActivityConfig } from "@webtypen/webframez-core";

const dataActivity: DataActivityConfig = {
    enabled: true,
    target: "user",              // default activity category
    collection: "data_activities", // default
    // connection: "audit",      // otherwise use the written Model's connection
    textDiffThreshold: 1024,      // JavaScript string length
    maxSnapshotBytes: 256 * 1024,
    maxEventBytes: 64 * 1024,
    maxChanges: 100,
    maxTextDiffLength: 16 * 1024,
    excludeFields: ["billing.internalNote"],
};

const app = new WebApplication();
app.boot({
    // Keep the application's existing kernel, database and other options.
    config: { dataActivity },
});
```

The same configuration namespace works with ConsoleApplication and
LambdaApplication. Omitting `enabled` means false. No activity snapshot reads or
log writes are performed for disabled Models. There is no historical backfill,
automatic retention policy or automatic activation in consumer applications.

## Model and form overrides

```ts
import { Model, ModelForm, Forms, Field, DataActivitySetting } from "@webtypen/webframez-core";

class InternalCustomerForm extends ModelForm<Customer> {
    key = "internal";
    dataActivity = false;

    layout() {
        return [this.field("name")];
    }
}

@Forms(() => [InternalCustomerForm])
class Customer extends Model {
    __table = "customers";
    __dataActivity: DataActivitySetting = {
        enabled: true,
        nameFields: ["number", "name"],
        excludeFields: ["internalNotes", "contacts.*.privateNote"],
    };

    @Field()
    name?: string;
}
```

`__dataActivity = true` enables a Model even when the global setting is disabled;
`false` disables it even when the global setting is enabled. An omitted setting
inherits the global policy. An options object inherits unspecified global options.
Model metadata is not written into the business document.

Activation priority is **form → Model → global**. A ModelForm's `dataActivity`
property takes precedence over `options().dataActivity`. Legacy forms can set
`forms.main.dataActivity`; standalone registered DataBuilder types can set
top-level `dataActivity`. The latter also works without a Model class. Without a
form override, the registered type's setting applies before the Model/global
default. Submitted form data can never set this policy; activity settings are
omitted from frontend form definitions.

The form override applies only to its target record. A custom save handler can
create or update other records; those use their own Model settings. Nested writes
to the target are consolidated into the form event. Successful nested writes are
still recorded if a later handler step throws. `unmapped` forms have no persisted
target and produce no form event; Model writes made by their hooks remain eligible.

`nameFields` contains ordered field paths. Present string, number and boolean
values are joined with spaces. The stored name is a historical snapshot: after
creation/update, before deletion. Renaming also stores `previousRecordName` when
available. Excluded and hidden fields cannot contribute to names.

## Activity targets

Every event has a `target` category, defaulting to `"user"`. Categories are open
strings so applications can add `"customers"` or other activity streams. `target`
is independent of the modified `collection`/`recordId` and the authenticated
`actor`: an API key can produce a `"user"` activity, and a manager can produce a
`"customers"` activity.

Set the default in global config, or override it through Model/form options.
An explicit `withContext({ target })` or `resolveContext` value takes precedence
over form, Model and global defaults. Nested/asynchronous scopes retain their own
target; no target is read from submitted request data.

```ts
await DataActivity.withContext({ target: "customers" }, async () => {
    await customer.update({ name: "Updated name" });
});
```

History queries can filter by `target` in addition to tenant and record filters.
Existing events are not backfilled automatically.

## Identity, session and source

HTTP and Lambda routing provide an isolated request context. Core `req.auth`
supplies the authenticated user subject and session ID automatically. Identity is
resolved when the write starts, after authentication middleware has populated the
request. HTTP ApiFunctions also record their scope and function name.

For application-specific authentication, configure `resolveContext`. It receives
the server request (or `undefined` outside HTTP) and the existing context. Return
only verified identities; do not resolve identity directly from submitted headers
or body parameters.

Example for the existing simplebis request conventions:

```ts
const dataActivity: DataActivityConfig = {
    enabled: true,
    resolveContext: (req) => {
        if (!req) return undefined;
        const userId = req.auth?.session.subject ?? req.user?._id;
        const keyId = req.apiKey?._id;
        const sessionId = req.auth?.session.id ?? req.session?._id;

        return {
            application: "simplebis",
            environment: req.env?._id == null ? undefined : String(req.env._id),
            actor: keyId != null
                ? { type: "apiKey", id: String(keyId) }
                : userId != null ? { type: "user", id: String(userId) } : { type: "unknown" },
            user: userId == null ? undefined : { id: String(userId) },
            apiKey: keyId == null ? undefined : { id: String(keyId) },
            session: sessionId == null ? undefined : { id: String(sessionId) },
        };
    },
};
```

For sls or ap-industrie, the same resolver can use their verified `req.user._id`
and the appropriate application name. Add session references only if their
authentication middleware supplies a verified session. The Core does not infer a
session from an unverified token. Optional `name` values on actor/user/API-key
references allow display after an identity is renamed or removed.

An API key and a user can both be present: `actor` expresses the chosen primary
actor while `user`, `apiKey`, and `session` preserve the separate references.
Neither the API key itself nor auth/refresh tokens are stored. Resolver output is
projected onto the supported metadata fields; spreading a request or user object
does not persist that whole object.

Jobs and direct ApiFunction, bot or MCP invocations outside the HTTP dispatcher
must establish context explicitly:

```ts
import { DataActivity } from "@webtypen/webframez-core";

await DataActivity.withContext({
    actor: { type: "system", id: "customer-import" },
    application: "simplebis",
    environment: environmentId,
    operationId: importRunId,
    source: { type: "job", name: "CustomerImport" },
}, async () => {
    await customer.update({ name: importedName });
});
```

`withContext` scopes are asynchronous and nestable. `withRequest(req, callback)`
is available for non-router adapters with a verified framework Request. The
webframez-ai integration is not modified by this feature; its non-HTTP invocation
adapters can adopt these APIs separately. An absent identity is recorded as
`unknown`, not silently attributed to a user or system account.

Applications can explicitly allow additional top-level event fields with
`config.dataActivity.contextFields: ["_user", "_env", "_env_user"]`. Return the
corresponding values in `resolveContext` under `fields`, or supply them to
`withContext`. Unlisted fields are dropped, credential keys and reserved Core
event fields cannot be overridden, and allowed values are snapshotted. Native
driver IDs are preserved. Only select verified server-side references here;
do not place whole requests or account objects in custom fields.

## Events and diffs

Every version-1 event has an `eventId`, server `timestamp`, `operationId`, `actor`,
`action`, collection and connection identity, and (where known) a string
`recordId`. It can additionally contain model class name, historical record name,
request ID, application, tenant, environment, session and source. Collection plus
connection is the stable storage identity; class names may change during builds.

| Action | Content |
| --- | --- |
| `create` | Metadata and optional record name, no field contents |
| `update` | Only changed field paths and values/text patches |
| `delete` | Metadata and optional record name, no field contents |
| `operation` | Sanitized filter/update request and the result information actually returned by the driver |

Changes use segment-array paths such as `["address", "city"]` or
`["items", 2, "quantity"]`. This distinguishes nested paths from literal dotted
keys. The `kind` is `add`, `remove`, `replace` or `text`. Missing fields and `null`
are distinct; arrays use positional changes. Unchanged values are omitted.

Updates to strings at least `textDiffThreshold` characters long store only a
`patch`, not full `before`/`after` copies. Patches contain removed/inserted segments,
UTF-16 offsets, lengths and SHA-256 base/result hashes. They can be displayed as
changed segments without loading full text; reconstructing a full version requires
the corresponding base or result text. No initial full snapshot is stored.

```ts
import { applyDataActivityTextPatch } from "@webtypen/webframez-core";

const newText = applyDataActivityTextPatch(oldText, change.patch!);
const restoredText = applyDataActivityTextPatch(newText, change.patch!, true);
```

Applying a patch to the wrong text throws. Text diff computation uses a bounded
Myers algorithm with a shared search budget across fields. After each change,
the event budget is checked before starting the next diff. Large rewrites beyond
the search budget use one reversible replacement span
with the common prefix/suffix omitted, keeping computation bounded. No extra diff
package is required.

`__hidden`, configured exclusions, common credential keys (passwords, tokens,
API keys, authorization/cookies and session credential hashes), `__builder` and
`__referenceRevision` are excluded before diff/name generation. Exclusion paths
support `*` segments, including array indexes. Global, Model and form exclusions
are additive. They also apply to operation filters and updates, including dotted
keys. Arbitrary query expressions such as `$expr`/`$where` are omitted from
operations rather than attempting to expose their embedded literals safely.
Review application-specific secrets and add their field paths explicitly.

## Resource limits

Sanitized snapshots have a default 256 KiB budget. Events have a default 64 KiB
budget, including metadata. The size calculation is conservative: UTF-8/JSON
sizes plus per-node overhead; it is not a promise to fill the entire BSON limit.
Traversal stops at 32 levels or 10,000 nodes, avoiding unbounded cloning and diff
work. Excluded fields are skipped before consuming the snapshot budget. These
limits apply to operation filters and updates as well as document snapshots.

At most 100 field changes are captured. Character-level text diff runs only up to
16,384 UTF-16 code units; longer strings use replacement values, subject to the
event budget. If any limit is reached, the event retains action, record identity,
actor, session and context, with `truncation.reason` (`snapshotLimit`,
`changesLimit` or `eventLimit`) and an `omitted` list. Entire diffs/patches are
omitted, never partially cut. An oversized snapshot records the successful write
attempt; it cannot establish whether the omitted data actually changed.

If identity/custom metadata alone exceeds the event budget, capture fails open
and reports the error instead of inserting an oversized or ambiguously identified
event. Custom context fields are size-checked before cloning. Byte budgets are
clamped to finite ceilings (1 MiB); event budgets have a 4 KiB minimum.

The first nested write to the same known record may reuse the outer operation's
sanitized baseline when collection, connection and snapshot policy agree. This
baseline is consumed once; subsequent siblings and atomic operations invalidate
it. Final persisted state is always read again, because custom handlers may write
after a nested Model method returns. Completed/asynchronous scopes never share
snapshots. This reduces a simple nested update from four activity reads to three;
DataBuilder reuses the raw starting document for plain forms, filters,
sorting and pagination. Structured forms keep the original document before
expanding legacy dotted fields. For aggregations that can change the document
shape, DataBuilder loads a bounded raw snapshot or reuses the persistence
observer's raw document. Virtual fields and filtered relations stay out of the diff.

### Concurrent writes

An in-flight registry detects overlapping captures for the same database,
collection, key and ID inside one process. It releases entries when a write ends,
including failed writes. Nested calls in one handler keep their shared baseline.
Standard updates also check changed paths against the written values. Guarded
DataBuilder updates compare the generated revision against the stored revision.
When ownership of the observed values is uncertain, the event retains the actor,
operation and record ID with `truncation.reason = "concurrentWrite"` and omits the
field diff and record names. Consumers should avoid inferring content from these
events. No lock or retry is added to the business write. Concurrent writers in
different processes modifying the same field before the first write commits
may still share an outdated baseline when the write has no revision guard.

By default, snapshot limits bound capture processing and storage, not the database
driver's initial document transfer. Applications can configure `readSnapshot` as
a database adapter: it receives collection, connection, primary key, ID and
`maxBytes`, and returns `{ exists, data?, limited? }`. A server-side size check can
return `{ exists: true, limited: true }` without transferring the full document.
It must distinguish absence from omitted content. DataBuilder passes
`primaryKeyPlain: true` for string IDs. The configured adapter handles DataBuilder
snapshots on the form connection. Without it, DataBuilder uses its supplied store.
Explicit custom write loaders retain precedence. Disable capture
on high-frequency technical Models with `__dataActivity = false`; simply excluding
all their fields would still perform snapshot reads. Log writes remain awaited.

## Covered writes and guarantees

- `Model.save()`, `update()` and `delete()`, including existing persistence
  observers, produce document-level events after the database write succeeds.
- DataBuilder standard writes and custom save/delete handlers use the persisted
  result; unchanged or missing records do not produce detail events.
- `Model.findOneAndUpdate`, `updateManyWhere` and Model-bound QueryBuilder deletes
  produce operation events. Their atomic database calls, arguments, options and
  return values remain intact. Operation logs do not claim per-record diffs or
  fabricate affected counts; zero-match operations can still be recorded.
- Direct driver/document-store writes, raw database clients and unbound query
  builders are not intercepted. Overridden Model methods must call the Core
  implementation to receive automatic capture, or register their adapter class
  once with `DataActivity.instrumentModel(AdapterModel)`.

`instrumentModel` is an explicit, idempotent adapter for Model subclasses such as
MongoDBModel that override Core write methods. It wraps their own instance
`save`/`update`/`delete` and static `create`, `createMany`, `updateOneWhere`,
`updateManyWhere`, `updateReturning`, `findOneAndUpdate`, `deleteOneWhere` and
`deleteManyWhere` methods without altering their database operations or results.
It captures single-record CRUD details and records conditional/bulk writes as
operations. A successful `updateOneWhere` or `deleteOneWhere` with an exact
primary key (including `$eq`) can use that ID without another query. Updates
require one modified document, deletes require one deletion, and upserts use
the returned ID. Bulk filters and unsuccessful matches do not infer IDs.
Bulk creation omits the inserted documents from the log.
Inherited Core methods do not need registration. Further subclasses that override
these methods themselves must also be registered or call the registered base.

Capture is **best effort**, not a transactional audit ledger. Detail snapshots are
read before/after the write; concurrent writes can affect these observations.
There is no lock, revision enforcement, transaction or exactly-once guarantee.
Normal write failures propagate unchanged. Snapshot, resolver and log-write
failures are reported through `ErrorHandler` with source `dataActivity`, without
failing a successful business write. Reports omit document payloads and raw
driver errors. Log writes are awaited; they are not queued or retried. Activity
storage and error reporting are excluded from recursive capture.

## Reading the history

`DataActivityEntry` is a Model using the configured collection and logging
connection. Without a central logging connection, it uses the default connection;
subclass it with `__connection` to query a particular tenant connection.

```ts
import { DataActivityEntry } from "@webtypen/webframez-core";

const history = await DataActivityEntry
    .where("environment", "=", authorizedEnvironmentId)
    .where("collection", "=", "customers")
    .where("recordId", "=", String(customerId))
    .orderBy("timestamp", "DESC")
    .take(50)
    .get();
```

There is no public history endpoint or frontend UI in Core. Consumers must enforce
authorization and tenant filters for history queries and bot access, including
deleted records whose original authorization data may no longer exist. When
centralizing logs, also filter `connection` if record IDs overlap. Suitable
application migrations can add compound indexes for environment/collection/record
ID/time and actor/time; Core does not automatically change indexes or delete logs.

## Agent, MCP and QueueJob attribution (Core 0.3.122 / AI 0.0.180)

The authenticated principal remains in `actor`, `user`, `apiKey` and `session`.
Execution provenance is independent, so an agent acting with a user's API key
records **both** that key and the agent. Existing application `resolveContext`
and `contextFields` mappings (including simplebis `_user`, `_env`, `_env_user`)
continue to apply.

| Field | Meaning |
| --- | --- |
| `execution.type` | `agent`, `user`, `system` or `unknown` |
| `execution.via` | Observed boundary: `mcp`, `agent`, `http`, `job`, or explicit application context |
| `agent` | Executing agent name, optional ID/run ID, evidence |
| `conversation` | Conversation key/ID when available, evidence |
| `ai` | Platform, provider and LLM model, with platform/model evidence |
| `tool` | Tool name, call ID, MCP server and transport when available |
| `apiFunction` | Actual API scope key and function key, also retained inside DataBuilder saves |
| `queueJob` | Currently executing job ID, class, worker and attempt |

The existing top-level `model` still identifies the **database Model**;
`ai.model` identifies the configured or provider-reported **language model**.
`target` remains the application category (e.g. `user` or `customers`), independent
of the acting principal and execution type. No data migration is required.

With the companion AI package, registered MCP tools and authenticated agent
ApiFunction executions establish context automatically, even with AI usage
statistics disabled. HTTP ApiFunctions record their actual scope and function.
Ordinary authenticated user writes default to `user`; API-key calls without an
observed agent context remain `unknown`. A background job without agent context
is `system`. These categories describe observed runtime context, **not proof that
a human or a particular external model produced a request**. Historical entries
without `execution` remain unclassified; do not interpret absence as `user`.

External clients can optionally send MCP call metadata:

```json
{
  "_meta": {
    "webframez.ai/invoker": {
      "agent": "assistant",
      "conversationKey": "conversation-123",
      "runId": "run-123",
      "provider": "openai",
      "model": "model-id"
    }
  }
}
```

The AI adapter recognizes client names such as Codex, ChatGPT and webframez-ai.
These names and external metadata are `client_reported`, never authorization or
verified model identity. Internal execution metadata is `runtime`; unavailable
information is omitted or `unknown`. Outbound webframez-ai MCP calls forward only
these bounded attribution hints. Clients that supply no conversation/model cannot
be attributed to one automatically. Do not copy request bodies into trusted
`DataActivity.withContext` or `request.aiStatistics`.

Provenance uses a fixed scalar allowlist, strings up to 256 characters and the
existing total event budget. It stores no prompts, tool arguments, response bodies
or credentials. Attribution adds no database reads, model calls, polling or jobs.
Context is isolated per asynchronous invocation. Queue enqueue/save forwards only
provenance in `execution_context.dataActivity`; actor/session/tenant authentication
is not copied by this bridge. Workers must retain their normal trusted tenant and
identity restoration/authorization. The executing worker's job metadata takes
precedence, so a child job records its own ID rather than its parent's.

Custom server-side integrations can establish the same context:

```ts
await DataActivity.withContext({
    execution: { type: "agent", via: "explicit" },
    agent: { name: "import-assistant", runId, evidence: "runtime" },
    conversation: { key: conversationKey, evidence: "runtime" },
    ai: { platform: "custom-harness", provider, model, modelEvidence: "runtime" },
}, () => record.save());
```

A harness may query recent events with its existing tenant/record authorization
and filter `execution.type`, then load only relevant changes. This release adds
the attribution foundation; it does not automatically inject history into prompts
or expose a new history endpoint. Upgrade Core and AI together and deduplicate
Core in the application dependency tree so Models and AI share one context store.

## Model guidance for AI consumers

Models can declare small server-owned agent instructions independently of activity logging:

```ts
__ai = {
    instructions: "A scheduled event with description, start and end.",
    botContext: { instructions: "Compare dates mentioned in the description with start and end." },
    recordContext: true, // explicitly allow private record notes and ignore preferences
};
```

`modelAiContext(Event)` returns normalized guidance with each text capped at 2,000 characters. `botContext: false` excludes the model from activity-based bot checks. `__ai` is framework metadata and is not saved with records. Bot review, source authorization, opt-out and scheduling live in `@webtypen/webframez-ai`; this declaration alone does not enable logging or expose model data to an agent.

## Monitoring and archive preparation

Read `DataActivity.statistics()` in the existing internal metrics collector.
Counters are per process since startup. Collect deltas for `written`, `failed`,
`snapshotLimit`, `changesLimit`, `eventLimit` and `concurrentWrite`. Failures also
go through `ErrorHandler`. Counters contain no document or identity fields.
The simplebis and ZiFF `data-activity:inspect` console diagnostics report sampled
BSON bytes and truncation counts for the requested window.

Use these MongoDB-only operations from an authorized operator process. They
cover the entire configured activity collection, including all tenants. Keep the
results off client and agent endpoints. Storage statistics need `collStats`
access. No scheduler, TTL, export or deletion is installed.

```ts
const sizes = await DataActivityEntry.storageSummary();
const cutoff = new Date("2025-01-01T00:00:00Z");
const page = await DataActivityEntry.archivePlan(cutoff, { limit: 500 });
```

Storage figures distinguish logical BSON bytes, allocated storage and index
bytes. Archive planning scans at most `limit + 1` MongoDB ObjectIds in index
order and counts only valid timestamps strictly before the chosen cutoff.
The result contains `examined`, `eligible`, `bytes` and `nextId`. For another
page, supply the same cutoff with `afterId: page.nextId` while the cursor is
non-null, even when a page has zero eligible entries. This live estimate
requires the standard MongoDB ObjectId key. Plan copies separately, verify
counts and restore capability and retain the original records.
