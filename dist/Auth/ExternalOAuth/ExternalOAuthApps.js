"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ExternalOAuthApps = void 0;
const node_crypto_1 = require("node:crypto");
const promises_1 = require("node:timers/promises");
const Route_1 = require("../../Router/Route");
const AuthHandoff_1 = require("../AuthHandoff");
const ExternalOAuthModels_1 = require("./ExternalOAuthModels");
const digest = (value) => (0, node_crypto_1.createHash)("sha256").update(value).digest("base64url");
const failure = (message, status = 403) => Object.assign(new Error(message), { status, code: "external_oauth" });
const deny = () => failure("Diese OAuth2-App ist für dieses Konto nicht verfügbar.");
function httpsUrl(value) {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.hash)
        throw new Error("External OAuth requires HTTPS URLs.");
    return url;
}
function validId(value) {
    return typeof value === "string" && value.trim().length > 0 && value.length <= 256;
}
function connectionKey(app, scope) {
    return digest(JSON.stringify([app.id, app.clientId, app.tokenUrl, scope.userId, scope.tenantId, scope.membershipId]));
}
/** Application-owned OAuth2 clients and membership-scoped credentials shared by features. */
class ExternalOAuthApps {
    static configure(config) {
        const apps = new Map();
        if (config) {
            if (!Buffer.isBuffer(config.encryptionKey) || config.encryptionKey.length !== 32)
                throw new Error("External OAuth requires a 32-byte encryption key.");
            if (config.callbackUrl && httpsUrl(config.callbackUrl).search)
                throw new Error("External OAuth callback URL cannot contain query parameters.");
            for (const app of config.apps) {
                if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(app.id) || apps.has(app.id)
                    || !validId(app.name) || !validId(app.clientId) || !app.scopes.length)
                    throw new Error("Invalid or duplicate external OAuth app.");
                httpsUrl(app.authorizationUrl);
                httpsUrl(app.tokenUrl);
                apps.set(app.id, app);
            }
        }
        this.config = config;
        this.apps = apps;
    }
    static identity(request, id) {
        var _a;
        return __awaiter(this, void 0, void 0, function* () {
            const app = this.apps.get(id);
            const scope = app && (yield ((_a = this.config) === null || _a === void 0 ? void 0 : _a.resolveScope(request)));
            if (!app || !scope || !validId(scope.userId) || scope.tenantId !== undefined && !validId(scope.tenantId)
                || scope.membershipId !== undefined && (!validId(scope.membershipId) || !validId(scope.tenantId))
                || !(yield this.config.validateScope(scope, app)) || app.available && !(yield app.available(request, scope)))
                throw deny();
            return { app, scope, key: connectionKey(app, scope) };
        });
    }
    static encrypt(value, binding) {
        const iv = (0, node_crypto_1.randomBytes)(12);
        const cipher = (0, node_crypto_1.createCipheriv)("aes-256-gcm", this.config.encryptionKey, iv);
        cipher.setAAD(Buffer.from(binding));
        const secret = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
        return Buffer.concat([iv, cipher.getAuthTag(), secret]).toString("base64url");
    }
    static decrypt(secret, binding) {
        const bytes = Buffer.from(secret, "base64url");
        const decipher = (0, node_crypto_1.createDecipheriv)("aes-256-gcm", this.config.encryptionKey, bytes.subarray(0, 12));
        decipher.setAAD(Buffer.from(binding));
        decipher.setAuthTag(bytes.subarray(12, 28));
        return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString());
    }
    static connection({ key }) {
        return __awaiter(this, void 0, void 0, function* () {
            return ExternalOAuthModels_1.ExternalOAuthConnection.where("_id", "=", key).first();
        });
    }
    static describe({ app, scope, key }) {
        var _a, _b;
        return __awaiter(this, void 0, void 0, function* () {
            const row = yield this.connection({ app, scope, key });
            const legacy = !(row === null || row === void 0 ? void 0 : row.secret) && !(row === null || row === void 0 ? void 0 : row.disconnected) && (yield ((_a = app.legacy) === null || _a === void 0 ? void 0 : _a.status(scope)));
            return Object.assign({ id: app.id, name: app.name, provider: app.provider, connected: !!(row === null || row === void 0 ? void 0 : row.secret) || !!(legacy && legacy.connected), canConnect: !!((_b = this.config) === null || _b === void 0 ? void 0 : _b.callbackUrl), account: (row === null || row === void 0 ? void 0 : row.account) || (legacy ? legacy.account : undefined) }, (legacy && legacy.connected ? { legacy: true } : {}));
        });
    }
    static list(request, ids = [...this.apps.keys()]) {
        return __awaiter(this, void 0, void 0, function* () {
            const entries = yield Promise.all([...new Set(ids)].map((id) => __awaiter(this, void 0, void 0, function* () {
                try {
                    return yield this.describe(yield this.identity(request, id));
                }
                catch (error) {
                    if ((error === null || error === void 0 ? void 0 : error.code) === "external_oauth" && (error === null || error === void 0 ? void 0 : error.status) === 403)
                        return undefined;
                    throw error;
                }
            })));
            return entries.filter((entry) => !!entry);
        });
    }
    static status(request, id) {
        return __awaiter(this, void 0, void 0, function* () {
            return this.describe(yield this.identity(request, id));
        });
    }
    static handoff() {
        return new AuthHandoff_1.AuthHandoff({ secret: this.config.encryptionKey.toString("base64url"), audience: "external-oauth-apps", ttlMs: 10 * 60000 });
    }
    static connect(request, id) {
        var _a;
        return __awaiter(this, void 0, void 0, function* () {
            const { app, scope, key } = yield this.identity(request, id);
            const callback = (_a = this.config) === null || _a === void 0 ? void 0 : _a.callbackUrl;
            if (!callback)
                throw failure("Verbinde das Konto zuerst in der Anwendung.", 409);
            const verifier = (0, node_crypto_1.randomBytes)(48).toString("base64url");
            const payload = { appId: app.id, scope, verifier, binding: key };
            const handoff = this.handoff();
            yield handoff.cleanup();
            const state = yield handoff.create(payload);
            yield ExternalOAuthModels_1.ExternalOAuthConnection.put({ _id: key }, { $set: { pending: digest(state) } }, true);
            const url = httpsUrl(app.authorizationUrl);
            for (const [name, value] of Object.entries(app.authorizationParameters || {}))
                url.searchParams.set(name, value);
            for (const [name, value] of Object.entries({ client_id: app.clientId, response_type: "code", redirect_uri: callback,
                state, scope: app.scopes.join(" "), code_challenge_method: "S256", code_challenge: digest(verifier) }))
                url.searchParams.set(name, value);
            return { authorizationUrl: url.toString() };
        });
    }
    static finish(state, code) {
        var _a, _b;
        return __awaiter(this, void 0, void 0, function* () {
            if (typeof state !== "string" || !/^[\w-]{43}$/.test(state) || typeof code !== "string" || !code || code.length > 8192)
                throw failure("Die OAuth2-Anmeldung konnte nicht abgeschlossen werden.", 422);
            const callback = (_a = this.config) === null || _a === void 0 ? void 0 : _a.callbackUrl;
            if (!callback)
                throw failure("Diese OAuth2-Anmeldung ist nicht verfügbar.", 409);
            const key = digest(state);
            const flow = yield this.handoff().consume(state);
            if (!flow)
                throw failure("Die OAuth2-Anmeldung ist abgelaufen.", 422);
            const app = this.apps.get(flow.appId);
            if (!app || connectionKey(app, flow.scope) !== flow.binding || !(yield this.config.validateScope(flow.scope, app)))
                throw deny();
            const pending = yield ExternalOAuthModels_1.ExternalOAuthConnection.where("_id", "=", flow.binding).first();
            if ((pending === null || pending === void 0 ? void 0 : pending.pending) !== key)
                throw failure("Diese OAuth2-Anmeldung wurde ersetzt.", 409);
            const token = yield this.exchange(app, { grant_type: "authorization_code", code, code_verifier: flow.verifier, redirect_uri: callback });
            const account = yield ((_b = app.profile) === null || _b === void 0 ? void 0 : _b.call(app, token, flow.scope));
            if (!(yield this.config.validateScope(flow.scope, app)))
                throw deny();
            const saved = yield ExternalOAuthModels_1.ExternalOAuthConnection.put({ _id: flow.binding, pending: key }, { $set: {
                    secret: this.encrypt(token, flow.binding), account: account || null, updatedAt: new Date(),
                }, $unset: { refresh: "", pending: "", disconnected: "" } });
            if (!saved)
                throw failure("Diese OAuth2-Anmeldung wurde ersetzt.", 409);
        });
    }
    static exchange(app, fields, prior) {
        var _a, _b;
        return __awaiter(this, void 0, void 0, function* () {
            const headers = { accept: "application/json", "content-type": "application/x-www-form-urlencoded" };
            const params = new URLSearchParams(fields);
            if (app.clientSecret && app.clientAuthentication === "basic") {
                const encode = (value) => new URLSearchParams({ value }).toString().slice(6);
                headers.authorization = "Basic " + Buffer.from(encode(app.clientId) + ":" + encode(app.clientSecret)).toString("base64");
            }
            else {
                params.set("client_id", app.clientId);
                if (app.clientSecret)
                    params.set("client_secret", app.clientSecret);
            }
            try {
                const response = yield fetch(app.tokenUrl, { method: "POST", redirect: "error", headers, body: params,
                    signal: AbortSignal.timeout(10000) });
                if (!response.ok) {
                    yield ((_a = response.body) === null || _a === void 0 ? void 0 : _a.cancel());
                    throw new Error("Token endpoint rejected request.");
                }
                const result = yield response.json();
                if (typeof result.access_token !== "string" || !result.access_token || ((_b = result.token_type) === null || _b === void 0 ? void 0 : _b.toLowerCase()) !== "bearer")
                    throw new Error("Invalid access token.");
                return { accessToken: result.access_token, refreshToken: typeof result.refresh_token === "string" ? result.refresh_token : prior === null || prior === void 0 ? void 0 : prior.refreshToken,
                    expiresAt: Number(result.expires_in) > 0 ? Date.now() + Number(result.expires_in) * 1000 : undefined,
                    scopes: typeof result.scope === "string" ? result.scope.split(/\s+/).filter(Boolean) : [...((prior === null || prior === void 0 ? void 0 : prior.scopes) || app.scopes)] };
            }
            catch (_c) {
                throw failure("Der Anbieter konnte die OAuth2-Anmeldung nicht bestätigen.", 422);
            }
        });
    }
    static token(request, id) {
        return __awaiter(this, void 0, void 0, function* () {
            const identity = yield this.identity(request, id);
            const { key, app, scope } = identity;
            const owner = (0, node_crypto_1.randomUUID)();
            const deadline = Date.now() + 15000;
            for (;;) {
                const row = yield this.connection(identity);
                if (!(row === null || row === void 0 ? void 0 : row.secret)) {
                    if (!(row === null || row === void 0 ? void 0 : row.disconnected) && app.legacy && (yield app.legacy.status(scope)).connected)
                        return app.legacy.token(scope);
                    throw failure("Verbinde zuerst ein Konto mit dieser App.", 409);
                }
                const token = this.decrypt(row.secret, key);
                if (!token.expiresAt || token.expiresAt > Date.now() + 30000)
                    return token;
                if (!token.refreshToken)
                    throw failure("Die OAuth2-Anmeldung ist abgelaufen.", 409);
                if (Date.now() >= deadline)
                    throw failure("Das Konto wird gerade aktualisiert.", 409);
                const claim = yield ExternalOAuthModels_1.ExternalOAuthConnection.put({ _id: key, secret: row.secret,
                    $or: [{ refresh: { $exists: false } }, { "refresh.until": { $lte: Date.now() } }],
                }, { $set: { refresh: { owner, until: Date.now() + 15000 } } });
                if (!claim) {
                    yield (0, promises_1.setTimeout)(100);
                    continue;
                }
                const lock = { _id: key, "refresh.owner": owner };
                try {
                    const renewed = yield this.exchange(app, { grant_type: "refresh_token", refresh_token: token.refreshToken }, token);
                    const updated = yield ExternalOAuthModels_1.ExternalOAuthConnection.put(lock, {
                        $set: { secret: this.encrypt(renewed, key), updatedAt: new Date() }, $unset: { refresh: "" },
                    });
                    if (!updated || !(yield this.config.validateScope(scope, app)))
                        throw deny();
                    return renewed;
                }
                finally {
                    yield ExternalOAuthModels_1.ExternalOAuthConnection.put(lock, { $unset: { refresh: "" } });
                }
            }
        });
    }
    static disconnect(request, id) {
        return __awaiter(this, void 0, void 0, function* () {
            const { key } = yield this.identity(request, id);
            // Keep a marker so an explicitly disconnected account cannot fall back to legacy credentials.
            yield ExternalOAuthModels_1.ExternalOAuthConnection.put({ _id: key }, { $set: { disconnected: true }, $unset: { secret: "", account: "", refresh: "", pending: "" } }, true);
        });
    }
    static registerRoutes(basename) {
        const config = this.config;
        if (!config)
            return;
        const prefix = (config.prefix || "/oauth2/apps").replace(/\/$/, "");
        const callback = prefix + "/callback";
        if (config.callbackUrl && new URL(config.callbackUrl).pathname !== (basename || "") + callback)
            throw new Error("External OAuth callback URL does not match the mounted route.");
        const handle = (action) => (req, res) => __awaiter(this, void 0, void 0, function* () {
            res.header("Cache-Control", "private, no-store");
            try {
                return res.send(yield action(req));
            }
            catch (error) {
                const status = (error === null || error === void 0 ? void 0 : error.code) === "external_oauth" ? error.status : 500;
                return res.status(status).send({ message: status === 500 ? "OAuth2 konnte nicht verarbeitet werden." : error.message });
            }
        });
        const options = { middleware: config.middleware };
        Route_1.Route.get(prefix, handle(request => this.list(request)), options);
        Route_1.Route.get(prefix + "/:app", handle(request => this.status(request, request.params.app)), options);
        Route_1.Route.post(prefix + "/:app/connect", handle(request => this.connect(request, request.params.app)), options);
        Route_1.Route.post(prefix + "/:app/disconnect", handle((request) => __awaiter(this, void 0, void 0, function* () { yield this.disconnect(request, request.params.app); return { connected: false }; })), options);
        if (!config.callbackUrl)
            return;
        Route_1.Route.get(callback, (req, res) => __awaiter(this, void 0, void 0, function* () {
            var _a, _b;
            res.header("Cache-Control", "no-store");
            res.header("Referrer-Policy", "no-referrer");
            res.header("Content-Type", "text/plain; charset=utf-8");
            try {
                yield this.finish((_a = req.query) === null || _a === void 0 ? void 0 : _a.state, (_b = req.query) === null || _b === void 0 ? void 0 : _b.code);
                return res.send("Konto verbunden. Du kannst dieses Fenster schließen.");
            }
            catch (_c) {
                return res.status(422).send("Das Konto konnte nicht verbunden werden. Starte die Anmeldung erneut.");
            }
        }));
    }
}
exports.ExternalOAuthApps = ExternalOAuthApps;
ExternalOAuthApps.apps = new Map();
