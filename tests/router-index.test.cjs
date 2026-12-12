const assert = require("node:assert/strict");
const test = require("node:test");
const { Request, Route, Router } = require("../dist");

function request(url, host = "app.example.test") {
    return Object.assign(new Request(), { method: "GET", url, headers: { host } });
}

test("prefix lookup limits regex checks and merges candidates in original order", (t) => {
    Router.init({ basename: "", routesFunction() {
        for (let i = 0; i < 100; i++) {
            Route.get("/api/group-" + i + "/:id", () => i);
        }
        Route.get("/api/*", () => "broad", { domains: ["app.example.test"] });
        Route.get("/api/new/:id", () => "later");
        Route.get("/api/new/fixed", () => "exact");
        Route.get("/assets/file-*/:id", () => "inline");
        Route.get("/:section/:item?", () => "root");
    } });

    const patterns = t.mock.method(Router, "getRoutePattern");
    assert.equal(Router.dissolve(request("/api/group-99/42")).component(), 99);
    assert.ok(patterns.mock.callCount() <= 2);
    assert.equal(Router.dissolve(request("/api/new/42")).component(), "broad");
    assert.equal(Router.dissolve(request("/api/new/42", "other.test")).component(), "later");
    assert.equal(Router.dissolve(request("/api/new/fixed")).component(), "exact");
    assert.equal(Router.dissolve(request("/api")).component(), "broad");
    assert.equal(Router.dissolve(request("/assets/file-image/7")).component(), "inline");
    assert.equal(Router.dissolve(request("/help")).component(), "root");
    assert.equal(Router.dissolve(request("/unknown/sub/1")), undefined);
});

test("late registrations and legacy mutations preserve live route order", () => {
    Router.init({ basename: "", routesFunction() {
        Route.get("/area/:id", () => "first", { domains: ["other.test"] });
        Route.get("/area/*", () => "second");
    } });
    assert.equal(Router.dissolve(request("/area/1")).component(), "second");
    Route.get("/area/:id", () => "same group");
    assert.equal(Router.dissolve(request("/area/2")).component(), "same group");

    const routes = Router.routesGET;
    routes["/area/:id"][1].path = "/changed/:id";
    assert.equal(Router.dissolve(request("/changed/3")).component(), "same group");
    assert.equal(Router.dissolve(request("/area/4")).component(), "second");
    delete routes["/area/*"];
    assert.equal(Router.dissolve(request("/area/5")), undefined);
    Router.routesGET = { "/manual/:key": [{ path: "/manual/:key", options: {} }] };
    assert.deepEqual(Router.dissolve(request("/manual/test")).params, { key: "test" });
    Router.init({ basename: "", routesFunction() {} });
    assert.equal(Router.dissolve(request("/manual/test")), undefined);
});

test("domain candidates share host normalization and skip failed exact groups during fallback", (t) => {
    Router.init({ basename: "", routesFunction() {
        for (let i = 0; i < 20; i++) {
            Route.get("/profile", () => i, { domains: ["tenant-" + i + ".example.test"] });
        }
        Route.get("/:slug", () => "dynamic", { domains: ["*.fallback.test"] });
    } });

    const hosts = t.mock.method(Router, "getRequestHostCandidates");
    const filters = t.mock.method(Router, "getRouteDomainFilters");
    const checks = t.mock.method(Router, "matchDomainFilter");
    const req = request("/profile", "Team.Fallback.Test:443");
    assert.equal(Router.dissolve(req).component(), "dynamic");
    assert.equal(req.routeDomainWildcard, "team");
    assert.equal(hosts.mock.callCount(), 1);
    assert.equal(filters.mock.callCount(), 0);
    assert.equal(checks.mock.callCount(), 21);

    req.headers.host = "tenant-0.example.test";
    const match = Router.dissolve(req);
    assert.equal(match.component(), 0);
    assert.equal(req.routeDomainWildcard, null);
    match.options.domains[0] = "*.renamed.test";
    assert.equal(Router.dissolve(req), undefined);
    req.headers["x-forwarded-host"] = ["team.renamed.test:443, other.test"];
    assert.equal(Router.dissolve(req).component(), 0);
    assert.equal(req.routeDomainWildcard, "team");
    assert.equal(filters.mock.callCount(), 1);
});
