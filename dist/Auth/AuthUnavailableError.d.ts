/** A session could not be checked. Never turn this into an authentication grant or a logout. */
export declare class AuthUnavailableError extends Error {
    readonly status = 503;
    readonly statusCode = 503;
    constructor();
    response(): {
        status: string;
        code: string;
    };
}
