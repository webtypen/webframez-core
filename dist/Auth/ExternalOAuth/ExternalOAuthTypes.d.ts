/// <reference types="node" />
/// <reference types="node" />
import type { Request } from "../../Router/Request";
export type ExternalOAuthScope = {
    userId: string;
    tenantId?: string;
    membershipId?: string;
};
export type ExternalOAuthToken = {
    accessToken: string;
    refreshToken?: string;
    expiresAt?: number;
    scopes: string[];
};
export type ExternalOAuthProfile = {
    id: string;
    label?: string;
};
export type ExternalOAuthApp = {
    id: string;
    name: string;
    provider?: string;
    clientId: string;
    clientSecret?: string;
    authorizationUrl: string;
    tokenUrl: string;
    scopes: readonly string[];
    clientAuthentication?: "body" | "basic";
    authorizationParameters?: Record<string, string>;
    /** Filter apps by the user's current permissions, without using browser-selected scope. */
    available?: (request: Request, scope: ExternalOAuthScope) => boolean | Promise<boolean>;
    /** Resolve a provider account label and stable ID using the newly issued token. */
    profile?: (token: ExternalOAuthToken, scope: ExternalOAuthScope) => Promise<ExternalOAuthProfile>;
    /** Optional bridge to an existing app's credentials. The host retains its refresh policy. */
    legacy?: {
        status(scope: ExternalOAuthScope): Promise<{
            connected: boolean;
            account?: ExternalOAuthProfile;
        }>;
        token(scope: ExternalOAuthScope): Promise<ExternalOAuthToken>;
    };
};
export type ExternalOAuthConfig = {
    apps: readonly ExternalOAuthApp[];
    encryptionKey: Buffer;
    /** Omit to use existing account adapters without starting new authorizations. */
    callbackUrl?: string;
    prefix?: string;
    middleware?: string[];
    /** Return the authenticated principal and, for tenant apps, its current membership. */
    resolveScope(request: Request): ExternalOAuthScope | null | Promise<ExternalOAuthScope | null>;
    /** Fresh authorization for a persisted flow, including on native browser callbacks. */
    validateScope(scope: ExternalOAuthScope, app: ExternalOAuthApp): boolean | Promise<boolean>;
};
export type ExternalOAuthPublicApp = {
    id: string;
    name: string;
    provider?: string;
    connected: boolean;
    canConnect: boolean;
    account?: ExternalOAuthProfile;
    legacy?: boolean;
};
