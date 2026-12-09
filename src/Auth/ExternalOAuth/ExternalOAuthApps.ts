import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Request } from "../../Router/Request";
import { Route } from "../../Router/Route";
import type { Response } from "../../Router/Response";
import { AuthHandoff } from "../AuthHandoff";
import { ExternalOAuthConnection } from "./ExternalOAuthModels";
import type { ExternalOAuthApp, ExternalOAuthConfig, ExternalOAuthPublicApp, ExternalOAuthScope, ExternalOAuthToken } from "./ExternalOAuthTypes";

type Attempt = { appId: string; scope: ExternalOAuthScope; verifier: string; binding: string };

type OAuthIdentity = { app: ExternalOAuthApp; scope: ExternalOAuthScope; key: string };

const digest = (value: string) => createHash("sha256").update(value).digest("base64url");

const failure = (message: string, status = 403) => Object.assign(new Error(message), { status, code: "external_oauth" });

const deny = () => failure("Diese OAuth2-App ist für dieses Konto nicht verfügbar.");

function httpsUrl(value: string) {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error("External OAuth requires HTTPS URLs.");
    return url;
}

function validId(value: unknown): value is string {
    return typeof value === "string" && value.trim().length > 0 && value.length <= 256;
}

function connectionKey(app: ExternalOAuthApp, scope: ExternalOAuthScope) {
    return digest(JSON.stringify([app.id, app.clientId, app.tokenUrl, scope.userId, scope.tenantId, scope.membershipId]));
}

/** Application-owned OAuth2 clients and membership-scoped credentials shared by features. */
export class ExternalOAuthApps {
    private static config?: ExternalOAuthConfig;
    private static apps = new Map<string, ExternalOAuthApp>();

    static configure(config?: ExternalOAuthConfig) {
        const apps = new Map<string, ExternalOAuthApp>();
        if (config) {
            if (!Buffer.isBuffer(config.encryptionKey) || config.encryptionKey.length !== 32) throw new Error("External OAuth requires a 32-byte encryption key.");
            if (config.callbackUrl && httpsUrl(config.callbackUrl).search) throw new Error("External OAuth callback URL cannot contain query parameters.");
            for (const app of config.apps) {
                if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(app.id) || apps.has(app.id)
                    || !validId(app.name) || !validId(app.clientId) || !app.scopes.length) throw new Error("Invalid or duplicate external OAuth app.");
                httpsUrl(app.authorizationUrl);
                httpsUrl(app.tokenUrl);
                apps.set(app.id, app);
            }
        }
        this.config = config;
        this.apps = apps;
    }

    private static async identity(request: Request, id: string): Promise<OAuthIdentity> {
        const app = this.apps.get(id);
        const scope = app && await this.config?.resolveScope(request);
        if (!app || !scope || !validId(scope.userId) || scope.tenantId !== undefined && !validId(scope.tenantId)
            || scope.membershipId !== undefined && (!validId(scope.membershipId) || !validId(scope.tenantId))
            || !await this.config!.validateScope(scope, app) || app.available && !await app.available(request, scope)) throw deny();
        return { app, scope, key: connectionKey(app, scope) };
    }

    private static encrypt(value: unknown, binding: string) {
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", this.config!.encryptionKey, iv);
        cipher.setAAD(Buffer.from(binding));
        const secret = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
        return Buffer.concat([iv, cipher.getAuthTag(), secret]).toString("base64url");
    }

    private static decrypt<T>(secret: string, binding: string): T {
        const bytes = Buffer.from(secret, "base64url");
        const decipher = createDecipheriv("aes-256-gcm", this.config!.encryptionKey, bytes.subarray(0, 12));
        decipher.setAAD(Buffer.from(binding));
        decipher.setAuthTag(bytes.subarray(12, 28));
        return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString());
    }

    private static async connection({ key }: OAuthIdentity) {
        return ExternalOAuthConnection.where("_id", "=", key).first();
    }

    private static async describe({ app, scope, key }: OAuthIdentity): Promise<ExternalOAuthPublicApp> {
        const row = await this.connection({ app, scope, key });
        const legacy = !row?.secret && !row?.disconnected && await app.legacy?.status(scope);
        return { id: app.id, name: app.name, provider: app.provider, connected: !!row?.secret || !!(legacy && legacy.connected),
            canConnect: !!this.config?.callbackUrl, account: row?.account || (legacy ? legacy.account : undefined), ...(legacy && legacy.connected ? { legacy: true } : {}) };
    }

    static async list(request: Request, ids: readonly string[] = [...this.apps.keys()]): Promise<ExternalOAuthPublicApp[]> {
        const entries = await Promise.all([...new Set(ids)].map(async id => {
            try { return await this.describe(await this.identity(request, id)); }
            catch (error) {
                if ((error as any)?.code === "external_oauth" && (error as any)?.status === 403) return undefined;
                throw error;
            }
        }));
        return entries.filter((entry): entry is ExternalOAuthPublicApp => !!entry);
    }

    static async status(request: Request, id: string) {
        return this.describe(await this.identity(request, id));
    }

    private static handoff() {
        return new AuthHandoff({ secret: this.config!.encryptionKey.toString("base64url"), audience: "external-oauth-apps", ttlMs: 10 * 60_000 });
    }

    static async connect(request: Request, id: string) {
        const { app, scope, key } = await this.identity(request, id);
        const callback = this.config?.callbackUrl;
        if (!callback) throw failure("Verbinde das Konto zuerst in der Anwendung.", 409);
        const verifier = randomBytes(48).toString("base64url");
        const payload: Attempt = { appId: app.id, scope, verifier, binding: key };
        const handoff = this.handoff();
        await handoff.cleanup();
        const state = await handoff.create(payload);
        await ExternalOAuthConnection.put({ _id: key }, { $set: { pending: digest(state) } }, true);

        const url = httpsUrl(app.authorizationUrl);
        for (const [name, value] of Object.entries(app.authorizationParameters || {})) url.searchParams.set(name, value);
        for (const [name, value] of Object.entries({ client_id: app.clientId, response_type: "code", redirect_uri: callback,
            state, scope: app.scopes.join(" "), code_challenge_method: "S256", code_challenge: digest(verifier) })) url.searchParams.set(name, value);
        return { authorizationUrl: url.toString() };
    }

    static async finish(state: unknown, code: unknown) {
        if (typeof state !== "string" || !/^[\w-]{43}$/.test(state) || typeof code !== "string" || !code || code.length > 8192)
            throw failure("Die OAuth2-Anmeldung konnte nicht abgeschlossen werden.", 422);
        const callback = this.config?.callbackUrl;
        if (!callback) throw failure("Diese OAuth2-Anmeldung ist nicht verfügbar.", 409);
        const key = digest(state);
        const flow = await this.handoff().consume<Attempt>(state);
        if (!flow) throw failure("Die OAuth2-Anmeldung ist abgelaufen.", 422);

        const app = this.apps.get(flow.appId);
        if (!app || connectionKey(app, flow.scope) !== flow.binding || !await this.config!.validateScope(flow.scope, app)) throw deny();
        const pending = await ExternalOAuthConnection.where("_id", "=", flow.binding).first();
        if (pending?.pending !== key) throw failure("Diese OAuth2-Anmeldung wurde ersetzt.", 409);

        const token = await this.exchange(app, { grant_type: "authorization_code", code, code_verifier: flow.verifier, redirect_uri: callback });
        const account = await app.profile?.(token, flow.scope);
        if (!await this.config!.validateScope(flow.scope, app)) throw deny();
        const saved = await ExternalOAuthConnection.put({ _id: flow.binding, pending: key }, { $set: {
            secret: this.encrypt(token, flow.binding), account: account || null, updatedAt: new Date(),
        }, $unset: { refresh: "", pending: "", disconnected: "" } });
        if (!saved) throw failure("Diese OAuth2-Anmeldung wurde ersetzt.", 409);
    }

    private static async exchange(app: ExternalOAuthApp, fields: Record<string, string>, prior?: ExternalOAuthToken): Promise<ExternalOAuthToken> {
        const headers: Record<string, string> = { accept: "application/json", "content-type": "application/x-www-form-urlencoded" };
        const params = new URLSearchParams(fields);
        if (app.clientSecret && app.clientAuthentication === "basic") {
            const encode = (value: string) => new URLSearchParams({ value }).toString().slice(6);
            headers.authorization = "Basic " + Buffer.from(encode(app.clientId) + ":" + encode(app.clientSecret)).toString("base64");
        } else {
            params.set("client_id", app.clientId);
            if (app.clientSecret) params.set("client_secret", app.clientSecret);
        }

        try {
            const response = await fetch(app.tokenUrl, { method: "POST", redirect: "error", headers, body: params,
                signal: AbortSignal.timeout(10_000) });
            if (!response.ok) { await response.body?.cancel(); throw new Error("Token endpoint rejected request."); }
            const result = await response.json() as any;
            if (typeof result.access_token !== "string" || !result.access_token || result.token_type?.toLowerCase() !== "bearer")
                throw new Error("Invalid access token.");
            return { accessToken: result.access_token, refreshToken: typeof result.refresh_token === "string" ? result.refresh_token : prior?.refreshToken,
                expiresAt: Number(result.expires_in) > 0 ? Date.now() + Number(result.expires_in) * 1000 : undefined,
                scopes: typeof result.scope === "string" ? result.scope.split(/\s+/).filter(Boolean) : [...(prior?.scopes || app.scopes)] };
        } catch {
            throw failure("Der Anbieter konnte die OAuth2-Anmeldung nicht bestätigen.", 422);
        }
    }

    static async token(request: Request, id: string): Promise<ExternalOAuthToken> {
        const identity = await this.identity(request, id);
        const { key, app, scope } = identity;
        const owner = randomUUID();
        const deadline = Date.now() + 15_000;
        for (;;) {
            const row = await this.connection(identity);
            if (!row?.secret) {
                if (!row?.disconnected && app.legacy && (await app.legacy.status(scope)).connected) return app.legacy.token(scope);
                throw failure("Verbinde zuerst ein Konto mit dieser App.", 409);
            }
            const token = this.decrypt<ExternalOAuthToken>(row.secret, key);
            if (!token.expiresAt || token.expiresAt > Date.now() + 30_000) return token;
            if (!token.refreshToken) throw failure("Die OAuth2-Anmeldung ist abgelaufen.", 409);
            if (Date.now() >= deadline) throw failure("Das Konto wird gerade aktualisiert.", 409);
            const claim = await ExternalOAuthConnection.put({ _id: key, secret: row.secret,
                $or: [{ refresh: { $exists: false } }, { "refresh.until": { $lte: Date.now() } }],
            }, { $set: { refresh: { owner, until: Date.now() + 15_000 } } });
            if (!claim) { await delay(100); continue; }

            const lock = { _id: key, "refresh.owner": owner };
            try {
                const renewed = await this.exchange(app, { grant_type: "refresh_token", refresh_token: token.refreshToken }, token);
                const updated = await ExternalOAuthConnection.put(lock, {
                    $set: { secret: this.encrypt(renewed, key), updatedAt: new Date() }, $unset: { refresh: "" },
                });
                if (!updated || !await this.config!.validateScope(scope, app)) throw deny();
                return renewed;
            } finally {
                await ExternalOAuthConnection.put(lock, { $unset: { refresh: "" } });
            }
        }
    }

    static async disconnect(request: Request, id: string) {
        const { key } = await this.identity(request, id);
        // Keep a marker so an explicitly disconnected account cannot fall back to legacy credentials.
        await ExternalOAuthConnection.put({ _id: key }, { $set: { disconnected: true }, $unset: { secret: "", account: "", refresh: "", pending: "" } }, true);
    }

    static registerRoutes(basename?: string | null) {
        const config = this.config;
        if (!config) return;
        const prefix = (config.prefix || "/oauth2/apps").replace(/\/$/, "");
        const callback = prefix + "/callback";
        if (config.callbackUrl && new URL(config.callbackUrl).pathname !== (basename || "") + callback)
            throw new Error("External OAuth callback URL does not match the mounted route.");
        const handle = (action: (req: Request) => Promise<unknown>) => async (req: Request, res: Response) => {
            res.header("Cache-Control", "private, no-store");
            try { return res.send(await action(req)); }
            catch (error: any) {
                const status = error?.code === "external_oauth" ? error.status : 500;
                return res.status(status).send({ message: status === 500 ? "OAuth2 konnte nicht verarbeitet werden." : error.message });
            }
        };
        const options = { middleware: config.middleware };
        Route.get(prefix, handle(request => this.list(request)), options);
        Route.get(prefix + "/:app", handle(request => this.status(request, request.params.app)), options);
        Route.post(prefix + "/:app/connect", handle(request => this.connect(request, request.params.app)), options);
        Route.post(prefix + "/:app/disconnect", handle(async request => { await this.disconnect(request, request.params.app); return { connected: false }; }), options);
        if (!config.callbackUrl) return;
        Route.get(callback, async (req: Request, res: Response) => {
            res.header("Cache-Control", "no-store");
            res.header("Referrer-Policy", "no-referrer");
            res.header("Content-Type", "text/plain; charset=utf-8");
            try {
                await this.finish(req.query?.state, req.query?.code);
                return res.send("Konto verbunden. Du kannst dieses Fenster schließen.");
            } catch {
                return res.status(422).send("Das Konto konnte nicht verbunden werden. Starte die Anmeldung erneut.");
            }
        });
    }
}
