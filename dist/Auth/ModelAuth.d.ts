import { PolicyAction, PolicyClass } from "./Policy";
import type { SessionGuardClass } from "./Guards";
import { Model } from "../Database/Model";
import { Request } from "../Router/Request";
import type { Response } from "../Router/Response";
import { AuthMembershipContext, AuthMembershipOptions } from "./AuthMembership";
import { PasswordReset, PasswordResetOptions } from "./PasswordReset";
import { AuthSession, SessionAuthOptions } from "./SessionAuth";
import { WebAuth, WebAuthError, WebAuthOptions } from "./WebAuth";
export type AuthContext<TUser extends Model = Model> = {
    user: TUser;
    session: AuthSession;
    memberships?: Record<string, AuthMembershipContext>;
};
export type RequestAuthorization = {
    can(permission: string): Promise<boolean>;
    authorize<T extends PolicyClass>(policy: T, action: PolicyAction<T>, ...args: unknown[]): Promise<void>;
    logout(): Promise<void>;
    logoutOtherDevices(): Promise<void>;
};
export type AuthSnapshot<TUser = Record<string, unknown>> = {
    user: TUser;
    session: AuthSession;
};
export type AuthErrorCode = "missing_login" | "invalid_login" | "inactive_user" | "invalid_origin" | "invalid_csrf" | "unauthorized" | "server_error" | "login_blocked" | "logout_blocked";
export declare class AuthLoginError extends WebAuthError {
    readonly code: AuthErrorCode;
    constructor(code: AuthErrorCode, status: 401 | 403, message: string);
}
export type ModelAuthOptions = Partial<WebAuthOptions> & {
    model: typeof Model;
    /** Bearer scopes return opaque tokens and never use ambient authentication cookies. */
    transport?: "cookie" | "bearer";
    key?: string;
    /** Takes precedence over session.audience; defaults to the configured origin. */
    audience?: string;
    locale?: "en" | "de";
    /** Record browser metadata and update activity at most once per minute. */
    trackActivity?: boolean;
    passwordReset?: PasswordResetOptions | false;
    fields?: {
        identifier?: string;
        password?: string;
        active?: string | false;
        primaryKey?: string;
    };
    session?: Partial<Omit<SessionAuthOptions, "issuer" | "isSessionAllowed">>;
    csrfDisabled?: false;
    verifyPassword?: (password: string, storedHash: string) => boolean | Promise<boolean>;
    memberships?: Record<string, AuthMembershipOptions>;
    isSessionAllowed?: (session: AuthSession, user: Model) => boolean | Promise<boolean>;
    can?: (req: Request, permission: string) => boolean | Promise<boolean>;
    isUserAllowed?: (user: Model) => boolean | Promise<boolean>;
    beforeLogin?: AuthActionHook;
    afterLogin?: AuthActionHook;
    beforeLogout?: AuthActionHook;
    afterLogout?: AuthActionHook;
    onLogin?: (session: AuthSession, req: Request) => void | Promise<void>;
    publicUserFields?: readonly string[];
    onAuthenticate?: (auth: AuthContext, req: Request) => void | Promise<void>;
    messages?: Partial<Record<AuthErrorCode, string>>;
};
export type AuthActionHook = (req: Request, user: Model, scope: AuthScope) => void | Promise<void>;
export type AuthOperation = "csrf" | "login" | "logout" | "refresh";
export type AuthRouteOptions = Partial<ModelAuthOptions> & {
    auth?: string;
    guard?: SessionGuardClass;
    loginPath?: string;
    loginResponse?: (req: Request, session: AuthSession) => object | Promise<object>;
    middleware?: string[];
    domains?: string[];
};
/** Model-backed browser authentication with secure default routes and revocable sessions. */
export declare class AuthScope extends WebAuth {
    private readonly modelOptions;
    readonly key: string;
    readonly passwordReset: PasswordReset | null;
    private readonly model;
    private readonly memberships;
    private readonly contexts;
    private readonly boundRequests;
    private authPaths;
    private readonly sessionUsers;
    private readonly fields;
    constructor(modelOptions: ModelAuthOptions);
    revokeAll(user: Model | string): Promise<void>;
    configureRoutes(basePath: string, loginPath?: string): void;
    get browserConfiguration(): {
        basePath: string;
        loginPaths: string[];
        cookieName: string;
    };
    get configuration(): ModelAuthOptions;
    private message;
    /** Use this when creating users; existing bcrypt hashes are supported without migration. */
    static hashPassword(password: string): Promise<string>;
    verifyCredentials(req: Request): Promise<string>;
    login(req: Request, res: Response, verifyCredentials?: () => Promise<string | null>): Promise<AuthSession>;
    logout(req: Request, res: Response): Promise<void>;
    /** Trusted SSO/server entry point; the subject must already be verified by the caller. */
    establishBearerSession(req: Request, subject: string, parent?: AuthSession["parent"], environment?: string, parentExpiresAt?: number): Promise<{
        auth_token: string;
        refresh_token: string;
        auth_expires_at: number;
        refresh_expires_at: number;
        session: AuthSession;
    }>;
    logoutBearer(req: Request): Promise<void>;
    /**
     * Revalidate a server-held connection binding on a fresh request per operation.
     * Never accept a session ID from a client. Only explicit user activity touches idle time.
     */
    resolveBoundSession<TUser extends Model = Model>(req: Request, sessionId: string, options?: {
        active?: boolean;
    }): Promise<AuthContext<TUser> | null>;
    private attachContext;
    /** Explicit Authorization credentials require no cookie CSRF and are never read from query parameters. */
    resolveBearer<TUser extends Model = Model>(req: Request, res?: Response): Promise<AuthContext<TUser> | null>;
    /** Resolve a fresh validated session and its model; never trusts a client-supplied req.auth. */
    resolve<TUser extends Model = Model>(req: Request, res?: Response): Promise<AuthContext<TUser> | null>;
    /** For integrations whose authenticated User was established by another trusted transport. */
    findMembership<TMembership extends Model = Model>(name: string, user: Model, resource: Model): Promise<TMembership | null>;
    /** Discover accessible resources through the same configured membership policy. */
    membershipResources<TMembership extends Model = Model, TResource extends Model = Model>(name: string, user: Model, Resource: typeof Model): Promise<AuthMembershipContext<TMembership, TResource>[]>;
    /** Attaches a fresh membership only to a context authenticated by this scope. */
    authorizeMembership<TMembership extends Model = Model>(req: Request, name: string, resource: Model): Promise<TMembership | null>;
    resolveCookies<TUser extends Model = Model>(cookies: Record<string, string | undefined>): Promise<AuthContext<TUser> | null>;
    /** Only explicit public fields are sent to browsers; Model instances remain on the server. */
    snapshot(auth: AuthContext | null | undefined): AuthSnapshot | null;
    /** Optional auth for public routes, or required auth for protected controllers. */
    middleware(options?: {
        required?: boolean;
    }): (next: Function, reject: Function, req: Request, res: Response) => Promise<any>;
    handle(operation: AuthOperation, req: Request, res: Response, loginResponse?: AuthRouteOptions["loginResponse"]): Promise<Response>;
}
/** Compatibility name for existing integrations. Prefer Auth.scope(). */
export { AuthScope as ModelAuth };
export type AuthScopeOptions = ModelAuthOptions;
