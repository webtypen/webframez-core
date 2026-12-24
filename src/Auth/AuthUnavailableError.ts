/** A session could not be checked. Never turn this into an authentication grant or a logout. */
export class AuthUnavailableError extends Error {
    readonly status = 503;
    readonly statusCode = 503;

    constructor() {
        super("Authentication service unavailable.");
    }

    response() {
        return { status: "error", code: "auth_unavailable" };
    }
}
