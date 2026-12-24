"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AuthUnavailableError = void 0;
/** A session could not be checked. Never turn this into an authentication grant or a logout. */
class AuthUnavailableError extends Error {
    constructor() {
        super("Authentication service unavailable.");
        this.status = 503;
        this.statusCode = 503;
    }
    response() {
        return { status: "error", code: "auth_unavailable" };
    }
}
exports.AuthUnavailableError = AuthUnavailableError;
