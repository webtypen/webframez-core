import type { Request } from "../../Router/Request";
import type { ExternalOAuthConfig, ExternalOAuthPublicApp, ExternalOAuthToken } from "./ExternalOAuthTypes";
/** Application-owned OAuth2 clients and membership-scoped credentials shared by features. */
export declare class ExternalOAuthApps {
    private static config?;
    private static apps;
    static configure(config?: ExternalOAuthConfig): void;
    private static identity;
    private static encrypt;
    private static decrypt;
    private static connection;
    private static describe;
    static list(request: Request, ids?: readonly string[]): Promise<ExternalOAuthPublicApp[]>;
    static status(request: Request, id: string): Promise<ExternalOAuthPublicApp>;
    private static handoff;
    static connect(request: Request, id: string): Promise<{
        authorizationUrl: string;
    }>;
    static finish(state: unknown, code: unknown): Promise<void>;
    private static exchange;
    static token(request: Request, id: string): Promise<ExternalOAuthToken>;
    static disconnect(request: Request, id: string): Promise<void>;
    static registerRoutes(basename?: string | null): void;
}
