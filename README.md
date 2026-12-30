# @webtypen/webframez-core

TypeScript-first backend framework core for Node.js.

This README reflects the current API in this repository and focuses on:
- Routing
- ApiScopes and ApiFunctions
- Datatables
- DataBuilder
- Console Commands
- Queue and Jobs
- Structured error reporting and execution context
- Session, browser and cross-instance authentication

## Data activity history

Optional Model and DataBuilder activity logging is disabled by default. Enable it
with `config.dataActivity.enabled`, override it per Model or form, and record
users, sessions and API-key identities alongside field changes. See
[DataActivity configuration and integration examples](docs/data-activity.md).

## Requirements

- Node.js `>= 20` (recommended)
- TypeScript for development

## Installation

```bash
npm i @webtypen/webframez-core
```

## Optional server extensions

`WebApplication.boot({ extensions: [...] })` accepts `WebServerExtension` instances.
Their synchronous `attach({ server, basename, kernel, modulesLoader })` method runs
after routes are registered and before the HTTP server listens. This allows optional
transports such as `@webtypen/webframez-sockets` to share the application's port
without adding their dependencies to Core.

Call `await application.close()` to release extensions in reverse order before
closing HTTP. Cleanup continues if an extension fails, and the returned promise
reports the failure. Partially attached extensions are also closed after startup
failure. Application instances boot once; create a new instance after shutdown.
`port: 0` selects an ephemeral port, and `onBoot(port)` receives the actual port.

Socket integrations can report `socket.event.start`, `socket.event.end` and
`socket.event.error` through `WebframezHooks` using the same operation context as
HTTP and queue execution.

## Authentication

New integrations can use `SessionAuth` for hashed, revocable device sessions,
`WebAuth` for host-only browser cookies and CSRF protection, and
`SsoAuthority` / `SsoClient` for first-party cross-instance login with single-use
codes, PKCE and central session introspection. These APIs are opt-in; existing
`UserAuth` consumers keep their current behavior.

See [Authentication: setup, security model and migration](docs/authentication.md).

## Database drivers (from 0.3.69)

The core has no MongoDB/BSON dependency. HTTP routing and database-independent
commands work without installing or registering a database driver. Database access
requires a registered driver; missing configuration or capabilities fail explicitly.

For MongoDB, use `@webtypen/webframez-dbdriver-mongodb >=0.0.11` and register
`MongoDBDriver` with `DBDrivers.register("mongodb", MongoDBDriver)` before database
features are used. Upgrade the driver before the core. Applications that directly
import MongoDB must declare their own `mongodb` dependency.

Driver authors implement `idAdapter` for ID creation, normalization, validation and
comparison. ID conversion does not open a connection. `Model.objectId(...)` keeps
its existing name and driver-defined return value for compatibility.

Datatables, DataBuilder, pagination, queues and notifications use the optional
`documentStore(client): DocumentDatabase` capability. Its filters, updates and
aggregation stages use MongoDB-style document operators; another driver must
translate them or report that this capability is unsupported. This is not a SQL
query abstraction. `findOneAndUpdate` must atomically select/update one record and
return the document or `null`, never a native result wrapper. No read-then-write
fallback is allowed for queue or notification claims.

Verification after `npm run build`:

```bash
node --test -r ts-node/register/transpile-only src/Database/DatabaseAdapter.spec.ts src/Commands/QueueWorkerCommand.spec.ts src/Notifications/NotificationService.spec.ts
```

The tests include an HTTP server with MongoDB, BSON and all database-driver imports
blocked, and a numeric-ID test driver that never opens a database connection.

## Agent-Regeln fuer Codex und Copilot

Das Paket enthaelt unter agents/webframez_rules.md empfohlene Arbeitsregeln fuer AI-Coding-Agents in Webframez-Projekten.

Nach der Installation liegt die Datei im Paket unter:

```text
node_modules/@webtypen/webframez-core/agents/webframez_rules.md
```

Die Regeln beschreiben unter anderem:
- verbindliche Nutzung konkreter Model-Klassen fuer fachliche Datenzugriffe statt Collection-Wrappern
- Nutzung von Model.objectId(...) statt eigener ObjectId-Resolver
- bevorzugte Nutzung der vorhandenen Helper wie StringFunctions, NumericFunctions und DateFunctions
- Verwendung der Webframez-Abstraktionen fuer Request, Response, Middleware, Storage, Datatables und Routes
- sinnvolle Leerzeilen nach Imports, zwischen Eigenschaften und Methoden sowie zwischen Methoden

Wichtig: AGENTS.md-Dateien haben keine universell standardisierte Import-Funktion. Die praktikable Variante ist deshalb, die Regeldatei aus dem Paket in der AGENTS.md des eigenen Projekts explizit zu referenzieren und projektspezifische Regeln lokal zu ergaenzen.

Beispiel fuer eine eigene AGENTS.md im Consumer-Projekt:

```md
# AGENTS.md

Dieses Projekt verwendet @webtypen/webframez-core.

Uebernimm fuer alle Webframez-bezogenen Implementierungen die Konventionen aus:
./node_modules/@webtypen/webframez-core/agents/webframez_rules.md

Insbesondere gilt:
- pro persistierter Entitaet eine Model-Klasse unter app/Models anlegen; Controller, Services und Screens greifen ueber diese Klassen zu
- keine DatabaseService.collection(...)-Wrapper oder eigene Cursor-/JSON-Persistenzschichten implementieren; fehlende atomare Operationen im Treiber ergaenzen
- fuer ObjectId-Konvertierungen Model.objectId(...) oder die passende Model-Instanzmethode verwenden
- vorhandene Webframez-Helper und Facades bevorzugen statt neue Utilities oder Resolver anzulegen
- fuer HTTP-, Routing-, Middleware-, Storage- und Datatable-Code die Webframez-APIs und Konventionen beibehalten
- die Leerzeilenregeln aus dem Abschnitt "Code-Formatierung und Leerzeilen" einhalten

Projektspezifische Ergaenzung:
- dieses Projekt verwendet fuer Admin-Routen zusaetzlich die Middleware "admin-auth"
- Antworten im Backoffice sollen das Format { status, message, data } einhalten
```

Wenn eine Regel aus der lokalen Projekt-AGENTS.md einer Regel aus der Paketdatei widerspricht, sollte die lokale Projektregel Vorrang haben.

## Application basename

Set the public mount once in `config/application.ts`:

```ts
export default {
  router: {
    get basename() { return process.env.BASENAME || ""; },
  },
};
```

Pass this config as `boot({ config: { application }, ... })`. For example,
`BASENAME=/my-app` mounts every registered route (including route groups and
module/API routes) below `/my-app`. Empty or `/` keeps the application at the
root. The legacy `boot({ basename })` option takes precedence when explicitly
provided, including `""` or `null`. The basename is normalized and validated at
boot; changing it requires restarting the application. Web and Lambda use the
same configuration.

`Route.path("/api/items")`, `appPath("/api/items")`, and
`res.redirect("/login")` include the basename. Already-prefixed URLs retain one
prefix, and external URLs, anchors, and relative URLs remain unchanged.
`Route.relativePath(...)` / `appRelativePath(...)` remove a matching basename
at a complete path boundary. Route registration always takes application-local
paths; do not pass `Route.path(...)` into `Route.get(...)`.

Node applications import these helpers from `@webtypen/webframez-core`.
Browser code can use the public, Node-free `@webtypen/webframez-core/routing`
entry. Rendering adapters provide the runtime basename to that shared API;
Core does not rewrite arbitrary HTML strings, native `fetch` calls or raw
`Location` headers. Use `appPath` for those application URLs.

`webframez-react` automatically adopts the Core basename for `Route.renderReact`,
including nested mounts and route groups. It publishes the basename for browser
navigation, forms and asset URLs. The build output directory remains independent
of the deployment path, so one artifact can be mounted at different basenames.

## Basic Web Setup

```ts
import { BaseKernelWeb, Request, Response, Route, WebApplication } from "@webtypen/webframez-core";

class Kernel extends BaseKernelWeb {
  static controller = {
    TestController: class {
      async index(req: Request, res: Response) {
        return res.send({ status: "ok" });
      }
    }
  };

  static middleware = {
    auth: async (next: Function, reject: Function, req: Request, res: Response) => {
      const isAllowed = true;
      if (!isAllowed) {
        return reject(new Error("Unauthorized"));
      }
      next(true);
    }
  };
}

const app = new WebApplication();
app.boot({
  kernel: Kernel,
  port: 3000,
  basename: null,
  routesFunction: () => {
    Route.get("/", "TestController@index");
  }
});
```

`WebApplication.boot(...)` supports:
- `kernel`
- `port`
- `basename`
- `routesFunction`
- `modules`
- `config`
- `datatables`
- `apiScopes` on the kernel or module providers
- `jobs`
- `mode`
- `onBoot`

## Routing

### Register Routes

```ts
Route.get("/", "HomeController@index");
Route.post("/login", "AuthController@login");
Route.put("/users/:id", "UserController@update");
Route.delete("/users/:id", "UserController@delete");
Route.patch("/users/:id", "UserController@patch");
```

You can also register inline handlers:

```ts
Route.get("/health", (req: Request, res: Response) => {
  return res.send({ status: "ok" });
});
```

### Path Parameters and Wildcards

Supported path patterns:
- Required parameter: `/:id`
- Optional parameter: `/:id?`
- Single wildcard: `/*`
- Catch-all wildcard: `/**`

Matched values are available in `req.params`.

### Route Groups

```ts
Route.group({ prefix: "/admin", middleware: ["auth"] }, () => {
  Route.get("/dashboard", "AdminController@dashboard");

  Route.group({ prefix: "/users" }, () => {
    Route.get("/:id", "AdminUserController@details");
  });
});
```

### Route Middleware

Attach middleware by key via route options:

```ts
Route.get("/me", "AccountController@me", { middleware: ["auth"] });
```

### Route Domain Filter

You can restrict routes (or groups) to specific domains:

```ts
Route.group({ domains: ["websites.simplebis.com", "*.local.dev"] }, () => {
  Route.get("/", "HomeController@index");
});

Route.get("/api/health", "HealthController@index", {
  domains: ["api.example.com"]
});
```

Domain matching also works behind reverse proxies (`x-forwarded-host` is respected).
If a wildcard domain matches, the extracted wildcard value is available in
`req.routeDomainWildcard`. The matched request hostname is available in
`req.routeDomainMatch`.

Middleware signature:

```ts
(next, reject, req, res) => {
  // allow:
  next(true);

  // abort with error:
  // reject(new Error("Forbidden"));
}
```

### Extend the Route Facade

You can add custom route registration helpers:

```ts
Route.extend("jsonGet", (route) => {
  return (path: string, component: any, options?: any) => {
    route.get(path, async (req: Request, res: Response) => {
      res.header("Content-Type", "application/json");
      return component(req, res);
    }, options);
  };
});

(Route as any).jsonGet("/x", (req: Request, res: Response) => res.send({ ok: true }));
```

## Request and Response

### Request

`Request` includes:
- `method`, `url`, `headers`, `rawHeaders`
- `body`, `bodyPlain`
- `query`, `queryRaw`
- `params`
- `routeDomainMatch`, `routeDomainWildcard`
- `files`
- `message` (native `IncomingMessage`)

### Response

Common helpers:

```ts
res.status(201);
res.header("X-Test", "1");
res.send({ status: "success" });
```

Also available:
- `sendCsv(...)`
- `download(filepath, options?)`
- `stream(req, filepath, filename, mimeType)`
- `registerEvent("after", fn)`

## Request lifetime and read caching

`req.signal` aborts when the HTTP client disconnects early. Pass it to cancellable
I/O. A normal completed upload does not abort page work. `req.memo(key, load)`
shares a promise and its result within that request only. Failed reads are evicted.
Use distinct keys for different tenants, filters and projections. After a write
call `req.forget(key)` or `req.forget()` to discard all memoized reads.

```ts
const read = () => req.memo("products:visible", () =>
    Product.where("visible", "=", true).get()
);
const [first, second] = await Promise.all([read(), read()]);
```

`PublicDataCache` is an explicit process-local cache for immutable public data.
It uses a maximum entry count (default 128), a positive TTL in milliseconds and
least-recently-used eviction. Keep private responses, sessions and mutable model
instances out of this cache. Include every public variant in the key.

```ts
const catalog = new PublicDataCache(100);
const key = JSON.stringify([siteId, language]);
const tag = "catalog:" + siteId;
const rows = await catalog.get(key, { ttlMs: 30_000, tags: [tag] }, loadPublicRows);

// After a committed change, invalidate all affected languages.
catalog.invalidateTag(tag);
```

`delete(key)` and `clear()` are also available. Invalidating an in-flight load
prevents its result from repopulating the cache. Applications with several
processes must propagate invalidation to each process or rely on expiration.

Existing `WebframezHooks` subscribers for `http.request.end` and `http.request.error`
receive `webframez.request.duration_ms`, `webframez.route.match_ms`,
`webframez.middleware.duration_ms`, `webframez.database.duration_ms` and
`webframez.database.query_count`. Database time sums driver calls through
`DBConnection.runQuery` and `execute`. Parallel operations can overlap. Direct
driver access is outside this measurement.

The router indexes prefix candidates while preserving registration order.
Accessing a mutable route store such as `Router.routesGET` switches that method
to live traversal until the next `Router.init`. Prefer the `Route` facade.
`Queue.stop()` stops the default worker. Each independent pool returned by
`Queue.createWorker()` has its own `stop()` and shares one lease recovery
operation across available slots per poll.

## ApiScopes and ApiFunctions

ApiScopes group callable ApiFunctions and can automatically expose them as normal HTTP routes. MCP exposure is intentionally not implemented in core; install `@webtypen/webframez-ai` and use `APIFunctionsMCPServer` when ApiFunctions should be exposed as MCP tools.

### Define ApiFunctions

```ts
import { ApiFunction, ApiFunctionRequest, ApiFunctionResponse } from "@webtypen/webframez-core";

class CurrentUserFunction extends ApiFunction {
  key = "current-user";
  description = "Returns the current user.";
  requestMethod = "GET";
  params = {
    includePermissions: { type: "boolean", default: false }
  };

  async handle(apiRequest: ApiFunctionRequest) {
    return new ApiFunctionResponse({
      user: apiRequest.context.user,
      includePermissions: apiRequest.params.includePermissions
    });
  }
}
```

`requestMethod` may be `"GET"`, `"POST"`, `"PUT"`, `"PATCH"`, `"DELETE"` or `null`.
Functions with `requestMethod = null` are not registered as normal HTTP routes, but they can still be used by higher-level integrations such as `APIFunctionsMCPServer` in `@webtypen/webframez-ai`.

### Define ApiScopes

```ts
import { ApiScope, Request, Response } from "@webtypen/webframez-core";

class BackofficeApiScope extends ApiScope {
  key = "backoffice";
  apiBasePath = "/api/backoffice";
  functions = [CurrentUserFunction];

  async middleware(req: Request, _res: Response, abort: (message?: any, status?: number) => never) {
    if (!req.headers.authorization) {
      return abort("Unauthorized", 401);
    }

    return {
      user: { id: "..." }
    };
  }
}
```

For every function with a non-null request method, core registers:

```text
apiBasePath + "/" + function.key
```

Example: `GET /api/backoffice/current-user`.

The scope middleware runs before the function. Its return value is passed to the function as `apiRequest.context`. Calling `abort(message, status)` stops execution and returns an error response with that status.

For HTTP middleware that must also run on automatic `OPTIONS` responses, set
`routeMiddleware = ["cors"]` on the scope. These names refer to middleware in the
application kernel. They run before the route handler; scope `middleware()` still
runs for function calls and provides their authorization/context (including MCP).

### Group ApiScopes

Use `ApiScopesGroup` to share middleware across multiple scopes:

```ts
import { ApiScope, ApiScopesGroup, Request, Response } from "@webtypen/webframez-core";

class BackofficeApiScope extends ApiScope {
  key = "backoffice";
  apiBasePath = "/api/backoffice";
  functions = [CurrentUserFunction];

  async middleware(_req: Request, _res: Response, _abort: (message?: any, status?: number) => never) {
    return {
      scope: "backoffice"
    };
  }

  async groupMiddleware(_req: Request, _res: Response, _abort: (message?: any, status?: number) => never) {
    return {
      reachedThroughGroup: true
    };
  }
}

class BackofficeApiScopesGroup extends ApiScopesGroup {
  key = "backoffice-group";
  apiScopes = [BackofficeApiScope];

  async middleware(req: Request, _res: Response, abort: (message?: any, status?: number) => never) {
    if (!req.headers.authorization) {
      return abort("Unauthorized", 401);
    }

    return {
      user: { id: "..." }
    };
  }
}
```

When a scope is reached through a group, middleware runs in this order:

```text
ApiScopesGroup.middleware()
ApiScope.middleware()
ApiScope.groupMiddleware()
```

The context objects are merged in that order, so later scope-specific values can override group values. `groupMiddleware()` only runs when the scope was registered through an `ApiScopesGroup`.

### Register ApiScopes

Register scopes on the web kernel:

```ts
import { BaseKernelWeb } from "@webtypen/webframez-core";

class Kernel extends BaseKernelWeb {
  static apiScopes = [BackofficeApiScope, BackofficeApiScopesGroup];
}
```

Modules can register scopes as instance properties:

```ts
import { ModuleProvider } from "@webtypen/webframez-core";

class BackofficeModuleProvider extends ModuleProvider {
  apiScopes = [BackofficeApiScope, BackofficeApiScopesGroup];
}
```

### Params and Validation

GET functions validate params from `req.query`; all other request methods validate params from `req.body`.

Supported descriptor types include:
- `string`
- `number` / `float`
- `integer` / `int`
- `boolean` / `bool`
- `ObjectId`
- `option`
- `array`
- `object`

Defaults are applied before required checks. Unknown types are passed through unchanged but still respect `required` and `default`.

## Datatables

Use `Datatable` + `DatatableRegistry` + `DatatableController`.

### Define a Datatable

```ts
import { Datatable, Request } from "@webtypen/webframez-core";

export class UsersTable extends Datatable {
  collection = "users";
  perPage = 25;

  columns = {
    name: { label: "Name" },
    email: { label: "E-Mail" }
  };

  filter = {
    name: { type: "text", mapping: "name" }
  };

  aggregation = async (req: Request) => {
    return [{ $sort: { created_at: -1 } }];
  };
}
```

### Register Datatables

```ts
app.boot({
  // ...
  datatables: {
    users: UsersTable
  }
});
```

### Datatable Endpoints

Use `DatatableController` in your routes:

```ts
import { DatatableController, Route } from "@webtypen/webframez-core";

Route.post("/api/datatable", "DatatableController@restApi");
Route.post("/api/datatable/export", "DatatableController@tableExport");
```

`restApi` supports:
- init requests (`init_request`)
- paginated data
- selectable functions (`apiFunction`)

`tableExport` uses your table `exports` definition.

## DataBuilder

Use `DataBuilder` + `DataBuilderController` for schema-driven CRUD flows.

### Define and Register Types

```ts
import { DataBuilder } from "@webtypen/webframez-core";

const builder = new DataBuilder();

builder.registerType({
  key: "user",
  singular: "User",
  plural: "Users",
  schema: {
    version: "1.0.0",
    collection: "users",
    fields: {
      email: { type: "text", required: true, unique: { match: {} } },
      age: { type: "integer" },
      default_values: {
        type: "array",
        schema: {
          key: { type: "string", required: true },
          name: { type: "string", required: true }
        }
      },
      target: {
        type: "option",
        optionsMapping: { from: "default_values", value: "key", label: "name" }
      },
      mixed_target: {
        type: "option",
        optionsMapping: [
          { from: "default_values", value: "key", label: "name", valuePrefix: "@defaults.", labelPrefix: "Standard: " },
          { from: "features_targets", value: "key", label: "name", labelPrefix: "Ziel: " },
          { from: "@parent.attributes", value: "key", label: "name" }
        ]
      },
      licenses: {
        type: "array",
        toggable: true,
        previewLabel: "{{ name }}",
        schema: {
          key: { type: "string", required: true },
          name: { type: "string", required: true }
        }
      }
    }
  }
});
```

Forms may group their complete layout in tabs. Tab fields still address the same
root data object; tabs only change presentation. `appearance: "plain"` avoids an
additional card around a full-form tab layout.

```ts
forms: {
  main: {
    fields: [{
      type: "tabs",
      appearance: "plain",
      tabs: [
        { key: "general", title: "General", icon: "settings", fields: [{ field: "email" }] },
        { key: "defaults", title: "Defaults", icon: "database", fields: [{ field: "default_values" }] }
      ]
    }]
  }
}
```

`option` fields can use static `options: [{ value, label }]` or a client-side
`optionsMapping`. The mapping can be a single object or an array of objects with
`{ from: string; value: string; label: string; valuePrefix?: string; labelPrefix?: string }`. Multiple
mapping entries are aggregated in order. `@parent.<field>` source paths resolve
schema-aware to the closest parent schema context defining `<field>`, for example
`features_groups[].licenses[].adds[].key` with `@parent.attributes` resolves to
`features_groups[].attributes`.

Array fields can set `toggable: true` to let the frontend collapse entries. Use
`previewLabel` with the same template syntax to render a label in the entry title
row. `toggable` and `previewLabel` may be defined on the schema field or the form
layout entry; form layout options override schema options.

You can also use:
- `registerModelType(...)`
- `registerFieldType(...)`

### Expose the REST API

```ts
import { DataBuilderController, Route } from "@webtypen/webframez-core";

class MyDataBuilderController extends DataBuilderController {
  constructor() {
    super(builder);
  }
}

// Register controller in kernel, then:
Route.post("/api/builder", "MyDataBuilderController@restApi");
```

`__builder_rest_api` actions:
- `type`
- `details`
- `details-newdata`
- `save`
- `delete`
- `api-autocomplete`

## Console Commands

Use `ConsoleApplication` with `BaseKernelConsole`.

```ts
import { BaseKernelConsole, ConsoleApplication, ConsoleCommand } from "@webtypen/webframez-core";

class HelloCommand extends ConsoleCommand {
  static signature = "hello";
  static description = "Print a greeting";

  async handle() {
    this.success("Hello world");
  }
}

class KernelConsole extends BaseKernelConsole {
  static commands = [HelloCommand];
}

const app = new ConsoleApplication();
app.boot({
  kernel: KernelConsole,
  config: {}
});
```

`ConsoleCommand` helpers include:
- `getArguments()`, `getOptions()`, `getOption(...)`
- `ask(...)`
- `write`, `writeln`, `info`, `warning`, `success`, `error`
- progress helpers (`progress`, `progressIncrement`, `progressFinish`)

## Error reporting and execution context (0.3.88+)

`ErrorHandler.onReport(listener)` observes reported errors independently of the
existing logging handlers and returns an unsubscribe function. Replacing handlers
with `setHandler` / `setHandlers` does not remove these subscriptions.
`ErrorHandler.withContext(context, callback)` propagates request, command and queue
context through asynchronous work; a distinct `operationId` separates executions
and prevents duplicate reports of the same Error within one execution.

Core reports errors at Router/middleware, ApiFunction, application boot, Console
and queue boundaries. Unexpected HTTP failures receive a generic 500 response;
failed console commands set a nonzero exit code. Error events include application
type, process identity and the available route/API/command/job/worker context.

Use `@webtypen/webframez-errors` for redaction, bounded durable buffering and
Server Manager delivery. Core itself does not implement Manager authentication or
transport. The SDK excludes expected errors, including HTTP 4xx, by default.
See [Error reporting and execution context](docs/errors.md) for the subscription
API, explicit reporting and the distinction between error events and job status.

## Queue and Jobs

Queue workers run through console commands and use `queue_jobs` storage.

### Create a Job

```ts
import { BaseQueueJob } from "@webtypen/webframez-core";

export class SendMailJob extends BaseQueueJob {
  async handle(job: any) {
    this.log("Sending mail", job.payload);
    // do work...

    // optional delayed re-run:
    // return this.executeAgain(5, "minutes");
  }
}
```

Create a new queue entry:

```ts
await SendMailJob.create({
  payload: { userId: "..." },
  priority: 5,
  worker: null
});
```

### Register Jobs

```ts
app.boot({
  // ConsoleApplication or WebApplication
  jobs: [SendMailJob]
});
```

### Queue Config

Configure workers in `config.queue`:

```ts
export default {
  workers: {
    default: {
      is_active: true,
      jobclasses: ["SendMailJob"],
      automation: [
        {
          jobclass: "SendMailJob",
          executions: [
            ["every_x_mins", 15],
            ["daily", "08:00"],
            ["every_hour", 5],
            ["mondays", "09:30"]
          ]
        }
      ]
    }
  }
};
```

For short polling jobs, use `["every_x_secs", 10, { catchUp: "latest" }]`.
Second intervals accept integer values from 5 to 86,400, follow UTC duration
boundaries and have occurrence keys that distinguish seconds and repeated DST
hours. `catchUp: "latest"` coalesces missed checks; omit it when every occurrence
must be queued. The console scheduler polls every five seconds, so queue load
and worker polling still contribute to execution latency. Existing minute and
calendar schedule keys remain unchanged.

### Retry limits and long-running polling

Console workers and the embedded `Queue` share finite limits. Defaults are
`maxAttempts: 100`, `maxErrorRetries: 3`, `maxAgeSeconds: 86400` and
`maxFinalizationAttempts: 3`; error retries require `error.retryable === true`.
**Every execution counts toward maxAttempts, including successful status polls
that return executeAgain().** Polling does not consume maxErrorRetries.

Configure `queue.retry`, `static retry`, `queue.jobs[JobClass].retry` or the job's
asynchronous `retryPolicy(job)` override. A policy can define delay stages and an
absolute `deadlineAt`; both the job age and that deadline are enforced. Stages set
minimum delays and also cap attempts at their summed attempt count.

Long-running provider workflows such as SEPA settlement need an application-owned
policy covering their settlement window. A generic 24-hour / 100-execution default
is not a payment settlement deadline. Existing histories count after upgrades, so
an older polling job can exhaust a newly introduced limit before its next handler
call. Updating a policy does not reactivate failed jobs or reset their histories.

See [Managed workers, retry policies and safe recovery](docs/queue-workers.md)
for precedence, stages, finalization hooks and recovery without repeating external
side effects. Core never automatically creates, cancels or retries a payment.

### Built-in Queue Commands

- `queue:start`
- `queue:status`
- `queue:stop`
- `queue:log`
- `queue:worker`
- `queue:worker:autorestart`

Additional built-in command:
- `build`

## Backups

Backups are configured through `config.backup`, usually by importing `config/backup.ts` next to your database and queue configs. Core ships the local filesystem output driver and a generic adapter registry.

```ts
export default {
  defaults: {
    workDir: "storage/backups/.work",
    outputDir: "storage/backups",
    filename: "{key}_{date}_{time}",
    zip: true,
    zipDriver: "auto",
    zipCompressionLevel: 6,
    cleanupWorkDir: true,
    retention: {
      keepLast: 10,
      maxAgeDays: 30,
      runAfterBackup: true
    }
  },
  types: {
    daily_full: {
      is_active: true,
      files: [
        {
          from: "storage",
          to: "storage",
          include: ["**/*"],
          exclude: ["queue/**", "backups/**"]
        }
      ],
      databases: [
        {
          connection: "default",
          to: "database/default",
          options: {}
        }
      ],
      outputs: [
        {
          driver: "local",
          path: "storage/backups/daily",
          retention: {
            keepLast: 14,
            maxAgeDays: 60,
            runAfterBackup: true
          }
        }
      ],
      automation: {
        worker: "worker_1",
        executions: [["daily", "02:00"]],
        priority: 10
      }
    }
  }
};
```

Built-in backup commands:
- `backup:list`
- `backup:run <key> [--dry-run] [--channel=local] [--silent] [--log-interval=1000]`
- `backup:queue <key> [--worker=worker_1] [--priority=10]`
- `backup:cleanup <key> [--channel=local] [--dry-run]`

ZIP artifacts use the system `zip` binary by default when available and fall back to the built-in Node.js ZIP writer. Set `zipDriver: "system"` to require system zip, `zipDriver: "node"` to force the built-in writer, or `zipDriver: "auto"` for fallback behavior. `zipCompressionLevel` accepts `0` through `9`. Backup runs log file-scan and copy progress every 1000 files by default; change this with `--log-interval=250` or suppress progress with `--silent`.

Remote outputs are optional packages and must be registered by the application before the backup config is used:

```ts
import { BackupOutputDrivers } from "@webtypen/webframez-core";
import { GoogleDriveBackupOutputDriver } from "@webtypen/webframez-backups-googledrive";
import { OneDriveBackupOutputDriver } from "@webtypen/webframez-backups-onedrive";
import { SftpBackupOutputDriver } from "@webtypen/webframez-backups-sftp";
import { FtpBackupOutputDriver } from "@webtypen/webframez-backups-ftp";

BackupOutputDrivers.register("google_drive", GoogleDriveBackupOutputDriver);
BackupOutputDrivers.register("one_drive", OneDriveBackupOutputDriver);
BackupOutputDrivers.register("sftp", SftpBackupOutputDriver);
BackupOutputDrivers.register("ftp", FtpBackupOutputDriver);

export default {
  types: {
    daily_google_drive: {
      is_active: true,
      files: [{ from: "storage", to: "storage", exclude: ["backups/**", "queue/**"] }],
      outputs: [
        {
          driver: "google_drive",
          folderId: process.env.GOOGLE_DRIVE_BACKUP_FOLDER_ID,
          auth: {
            keyFile: process.env.GOOGLE_APPLICATION_CREDENTIALS
          },
          retention: {
            keepLast: 30,
            maxAgeDays: 90,
            runAfterBackup: true
          }
        }
      ],
      automation: {
        worker: "worker_1",
        executions: [["daily", "03:00"], ["daily", "12:00"]]
      }
    }
  }
};
```

Available adapter packages:
- `@webtypen/webframez-backups-googledrive`
- `@webtypen/webframez-backups-onedrive`
- `@webtypen/webframez-backups-sftp`
- `@webtypen/webframez-backups-ftp`

Database backups are delegated to the configured database driver via `backup(client, options)`. Implement that hook in your driver to write dump files into `options.targetDir`.

## Modules

You can load module providers via `modules` in `WebApplication.boot(...)`.

A module provider can:
- register controllers/middleware
- define `boot()`
- define `routes()`

## Lambda Mode

`LambdaApplication` uses the same router in AWS Lambda mode:

```ts
import { LambdaApplication } from "@webtypen/webframez-core";

const app = new LambdaApplication();
export const handler = (event: any, context: any) => {
  return app.boot(event, context, {
    kernel: Kernel,
    routesFunction: () => {
      Route.get("/status", (req, res) => res.send({ ok: true }));
    }
  });
};
```


## Inline text and icons

`InlineTextDefinition` is a JSON-safe text contract exported by Webframez Core and
structurally compatible with Native Design. Strings and existing locale maps stay
valid. Arrays preserve order and explicit whitespace:

```ts
[{ type: "icon", name: "ubuntu" }, " Ubuntu 24.04"]
```

Suite screen titles/subtitles, Card/CardHeader, Alert and Text accept this content
(`SuiteTextDefinition`). In React, use `<InlineText value={content} />` in other
text slots; `ScreenTitle` also accepts the array directly. On React Native, place
InlineText inside Text. Icons use the registered Native Design Icon component.
Built-in names include `linux`, `linux-pinguin` and `ubuntu` (native OS icons use
a penguin glyph fallback). Set `accessibilityLabel` only when the icon adds meaning
not already present in adjacent text. Optional `size` is a positive number.
Content is rendered as text and icons, never HTML. Plain navigation labels retain
the text representation; their separate `icon` property controls navigation icons.

## DataBuilder model forms

DataBuilder supports `@Field()`, parameterized `@Validates()`, server-side `ModelForm` classes and `Route.databuilder()` while retaining the v1 request protocol and legacy controller registrations. See [DataBuilder documentation](docs/databuilder.md).

## Routing and lifecycle performance

Route and domain patterns are compiled at registration and reused while matching.
`Router.init()` resets their caches; runtime registration and legacy direct route
stores still work. Exact-route precedence, domain ordering, parameters and wildcards
retain their existing behavior. Public regex builders still produce fresh regexes.

Lifecycle hooks skip event normalization when no listeners are registered. Use
`WebframezHooks.hasListeners(eventName)` before constructing an expensive payload.
Registered handlers retain their ordered, awaited execution and snapshot behavior.
The router applies this check before building telemetry payloads. Middleware keeps
its existing `next`/`reject` callback contract.

### Persistent build caches

Set `build.cacheDirectory` or `WEBFRAMEZ_BUILD_CACHE_DIRECTORY` to opt into
incremental TypeScript compilation. Compiler output and build information live
outside the published build. Resolved configuration, compiler version and source
file list invalidate the cache; failed compilation discards it and leaves the
previous successful release intact. Each directory requires an exclusive build
owner. Linux runtime copies use independent reflinks where supported.

Metro consumers can call
`require('@webtypen/webframez-core/build-cache').configureMetroCache(config)`.
It applies `WEBFRAMEZ_BUILD_MAX_WORKERS` and `WEBFRAMEZ_METRO_CACHE_DIRECTORY`,
preserving Expo's FileStore implementation and supporting old/new file-map option
names. Transform and file-map caches are separated by a stable hash of sorted
`EXPO_PUBLIC_*`, `NODE_ENV` and `BABEL_ENV` values. The cache version also includes
this hash for custom/remote stores; public values are not written into path names.
Private registry credentials do not participate in this build identity. Do not pass Expo `--clear` on normal cached builds.


### Reusable build workspaces

`webframez compile --project tsconfig.json --dir build` compiles TypeScript without loading
application configuration, console services or build plugins. It preserves incremental
compiler output under `WEBFRAMEZ_BUILD_CACHE_DIRECTORY` (default `.webframez-cache`),
invalidates deleted/renamed source files and promotes a successful output atomically.
A failed compilation leaves the previous build intact. Include the compiler cache in
persistent CI storage; remove it for a force-clear build.

`webframez dependencies --dir build` prepares an independent, frozen production pnpm
installation, then copies its dependencies into `build/node_modules`. Development
modules remain untouched. A pinned pnpm version and an independent lockfile are
required; monorepos should use `pnpm deploy`. Registry settings are read from
`NPM_CONFIG_USERCONFIG` or the source `.npmrc`, never copied into the artifact.
Dependency install scripts follow the package's pnpm policy; `--ignore-scripts` disables
them. Root lifecycle scripts are excluded from the separate production installation.

Full `webframez build` supports `build.productionDependencies: true` and
`build.dependencyInstallScripts: false` for the same behavior. Runtime-required packages
must be declared under dependencies, including browser or compiler packages.

Asset builds use a stable staging directory so bundler caches can reuse module paths.
An exclusive per-output lock prevents concurrent builds overwriting that directory.
After a killed local build, remove its `.webframez-build/.building-*.lock` directory
only after confirming that no previous build is running. WSM Force Clear removes it.

### Explicit HEAD routes

`Route.head(path, handler, options)` registers metadata-only requests separately from GET.
Group prefixes, middleware, domain filters and OPTIONS preflight resolution work as for other routes.
Return headers with `res.header(...)` and finish with `res.end()`; no response body is needed.

### Cooperative queue handoff and bounded concurrency

Managed `queue:worker` processes accept `concurrency` (integer 1–32, default 1),
`maxLoadPerCpu` (positive host load-average/CPU threshold) and `maxMemoryMB`
(positive process RSS threshold) in `queue.workers.<key>`. The same options work
with `Queue.createWorker`. Resource thresholds pause new claims; active handlers
continue. They are admission thresholds, not hard memory limits or an autoscaler.
CPU load averages are meaningful on Unix; do not configure that threshold on Windows.
Async I/O jobs benefit from per-process concurrency. CPU-heavy synchronous jobs
still require separate processes. Concurrency multiplies across replicas; keep
shared database and provider capacity limits in place.

```ts
workers: {
    ai: {
        is_active: true,
        jobclasses: ["AiRunResumeJob"],
        includeBackupJobs: false,
        concurrency: 4,
        maxLoadPerCpu: 1.5,
        maxMemoryMB: 1024,
    },
}
```

SIGTERM/SIGINT stops new claims and aborts `QueueExecutionContext.drainSignal`.
This signal is separate from user cancellation and is not serialized into jobs.
An ordinary handler finishes normally. A resumable `BaseQueueJob` may return
`this.handoff()` **after** it has committed a recoverable checkpoint and released
its domain lease. Core returns the same queue record to `pending`; a new worker
resumes it. Returning that marker outside a draining worker is an error. Embedded
pools request the same cooperative drain through `await pool.stop({ drain: true })`.

`queue_jobs.handoff_count` and `handoffs` record every release and takeover:
`sequence`, `from`/`to` (`worker`, `instance`, `pid`, `generation`), `requested_at`
and `resumed_at`. `to` remains null until another worker claims the job. The
managed execution history records `handed_off`. Transfers do not consume the
attempt/error retry budget; the maximum job age still applies. These are normal
job writes, so existing records need no backfill. Hard crashes remain governed
by the domain's recovery/idempotency rules; this protocol does not replay unknown
external writes or make arbitrary handlers resumable.

WSM state files advertise `queue.handoff.v1`, `concurrency`, `active_count`,
`active_jobs` and `handoffs_completed` (count for this process). Keep WSM as the
only supervisor; configure at least two queue replicas for rolling availability.

### Optional Suite realtime integration

Core supports authenticated, revocable [server connections](docs/authentication.md#revocable-server-connections)
and [revisioned DataBuilder forms](docs/databuilder.md#optional-revisioned-data-entry).
These APIs do not open a WebSocket or change existing routes on their own.

Use `dispatchNotifications(req, controller?)` with a fresh authorized request
for inbox actions. It returns the existing `{ statusCode, body }` response for
list, counts, details, mark-one-read, mark-all-read and mark-all-viewed.
The controller checks target ownership on every action and preserves the
configured target resolver, match filters and serializer. Select the target
from the authorized project context.

Register `NotificationService.onChange(listener)` in both web and queue
processes and call its unsubscribe function at shutdown. The server-side
listener receives `kind`, `target`, `target_id` and, where available,
`notification`, `targetModel` and `request`. Resolve the recipient and project
from trusted data and publish only an invalidation. Re-fetch the authorized
inbox for each subscriber. Queue jobs can run without a request. For delayed
notifications reconcile when `notification.show_at` is reached, since the
creation event occurs at persistence time. The listener runs after writes
and failures are reported without repeating the committed operation.

### Optional rolling HTTP drain

`CoreDeploymentProtocols` matches `package.json.webframezDeploymentProtocols`. It advertises
`interactive.v1` and `queue.handoff.v1` independently of package versions. The runtime
must check the installed process and its live state separately.

```ts
// Register before socket telemetry and before attaching optional transports.
const drain = InteractiveHttpDrain.configured({ ready: () => allDetachedWorkFinished() });
const app = new WebApplication();
app.boot({ extensions: [...(drain ? [drain] : []), sockets] });
```

With no `WEBFRAMEZ_HTTP_DRAIN`, the factory returns null and starts no timers. Linux
supervisors can enable `WEBFRAMEZ_HTTP_DRAIN=interactive.v1`. After removing one PID
from routing, WSM opens its root-owned Unix control channel and requests state.
Admission closes for that listener. Unfinished HTTP handler promises and socket
operations continue to count after a disconnect. Only a literal true from the
host's detached-work check can acknowledge idle. Keep a single Core installation,
including the Socket.IO extension, and await every effect in a handler or cover it
in the readiness check. Ambiguous hook events block retirement. Losing the channel
restores the listener before shutdown. Call `drain?.close()` on actual termination
to prevent reopening, then await `app.close()` before releasing host resources.
This waits for local handler completion without a cancellation timer. Closing the
app directly does not perform a distributed admission or database check.

For queue workers, the supervisor must verify the live main PID, worker name,
status and counters for each member. SIGTERM stops additional claims. Running jobs
can hand off only after persisting their result and a resumable state. Scheduled
and interactive work require independent admission control before an exclusive
migration. Never infer quiescence from disconnected clients or elapsed time.
