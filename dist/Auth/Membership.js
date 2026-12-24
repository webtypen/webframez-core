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
exports.Membership = void 0;
/** The request supplies only an ID. Resource and membership must both come from server queries. */
class Membership {
    constructor() {
        this.userKey = "_user";
        this.resourceKey = "_resource";
    }
    configuration() {
        return Object.assign(Object.assign(Object.assign({ model: this.model, bindings: [{ user: { foreignKey: this.userKey, localKeys: ["_id"] }, resource: { foreignKey: this.resourceKey, localKeys: ["_id"] } }], sessionEnvironmentKey: "_id" }, this.options), { definition: this.constructor }), (this.allow ? { allow: (member, resource, user) => this.allow(member, resource, user) } : {}));
    }
    authorize(req, scope, name) {
        var _a, _b, _c, _d, _e;
        return __awaiter(this, void 0, void 0, function* () {
            if (!this.resource)
                throw new Error("Membership requires a resource or an authorize implementation.");
            const field = this.input || this.resourceKey;
            const value = (_d = (_b = (_a = req.params) === null || _a === void 0 ? void 0 : _a[field]) !== null && _b !== void 0 ? _b : (_c = req.body) === null || _c === void 0 ? void 0 : _c[field]) !== null && _d !== void 0 ? _d : (_e = req.query) === null || _e === void 0 ? void 0 : _e[field];
            if (typeof value !== "string" || !value)
                return false;
            const id = yield this.resource.objectId(value, { noExceptions: true });
            if (id == null)
                return false;
            const resource = yield this.resource.where("_id", "=", id).first();
            return !!resource && !!(yield scope.authorizeMembership(req, name, resource));
        });
    }
}
exports.Membership = Membership;
