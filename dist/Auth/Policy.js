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
exports.Policy = exports.AuthorizationError = void 0;
class AuthorizationError extends Error {
    constructor() {
        super("Forbidden");
        this.status = 403;
        this.statusCode = 403;
    }
}
exports.AuthorizationError = AuthorizationError;
/** Policies are stateless across requests. Only explicitly implemented methods may grant access. */
class Policy {
    static authorize(req, Type, action, ...args) {
        return __awaiter(this, void 0, void 0, function* () {
            const policy = new Type();
            let proto = Type.prototype;
            while (proto && proto !== Policy.prototype && proto !== Object.prototype) {
                const method = Object.getOwnPropertyDescriptor(proto, action);
                if (method) {
                    if (action !== "constructor" && typeof method.value === "function"
                        && (yield method.value.call(policy, req, ...args)) === true)
                        return;
                    break;
                }
                proto = Object.getPrototypeOf(proto);
            }
            throw new AuthorizationError();
        });
    }
}
exports.Policy = Policy;
