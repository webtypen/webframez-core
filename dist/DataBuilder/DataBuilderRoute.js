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
exports.dataBuilderRoute = exports.resolveDataBuilderCollaboration = exports.dispatchDataBuilder = exports.serveDataBuilder = void 0;
const DBConnection_1 = require("../Database/DBConnection");
const ErrorHandler_1 = require("../ErrorHandling/ErrorHandler");
const Response_1 = require("../Router/Response");
const Router_1 = require("../Router/Router");
const DataBuilder_1 = require("./DataBuilder");
/** Shared v1 wire protocol for the router helper and existing controllers. */
function serveDataBuilder(builder, req, res, connection) {
    var _a;
    return __awaiter(this, void 0, void 0, function* () {
        switch ((_a = req.body) === null || _a === void 0 ? void 0 : _a.__builder_rest_api) {
            case "type":
                return res.send(yield builder.loadType(req));
            case "api-autocomplete":
                return res.send(yield builder.apiAutoComplete(req));
            case "details":
                return res.send(yield builder.details(yield DBConnection_1.DBConnection.getDocumentStore(connection), req));
            case "details-newdata":
                return res.send(yield builder.detailsNewData(yield DBConnection_1.DBConnection.getDocumentStore(connection), req));
            case "save":
                return res.send(yield builder.save(yield DBConnection_1.DBConnection.getDocumentStore(connection), req));
            case "delete":
                return res.send(yield builder.delete(yield DBConnection_1.DBConnection.getDocumentStore(connection), req));
            default:
                return res.status(404).send({ status: "error", message: "Api-Endpoint not found ..." });
        }
    });
}
exports.serveDataBuilder = serveDataBuilder;
function configuredBuilder(req, options, revisioned) {
    return __awaiter(this, void 0, void 0, function* () {
        const builder = new DataBuilder_1.DataBuilder(options.connection, revisioned);
        if (Array.isArray(options.fieldTypes)) {
            for (const field of options.fieldTypes)
                builder.registerFieldType(field);
        }
        else {
            for (const [key, field] of Object.entries(options.fieldTypes || {})) {
                builder.registerFieldType(key, typeof field === "function" ? new field() : field);
            }
        }
        for (const rule of options.validationTypes || [])
            builder.registerValidationType(rule);
        for (const [key, model] of Object.entries(options.models || {}))
            builder.registerModelType(key, model);
        for (const type of options.types || [])
            builder.registerType(type);
        if (options.configure)
            yield options.configure(builder, req);
        return builder;
    });
}
function authorizeDataBuilder(req, res, options) {
    var _a, _b, _c;
    return __awaiter(this, void 0, void 0, function* () {
        if ((_a = options.domains) === null || _a === void 0 ? void 0 : _a.length) {
            const match = Router_1.Router.resolveDomainMatch({ path: req.url, options }, req);
            if (!match.matches)
                throw Object.assign(new Error("Domain not authorized."), { statusCode: 403 });
            Router_1.Router.applyDomainMatchToRequest(req, match);
        }
        try {
            yield Router_1.Router.runMiddleware(options.middleware || [], req, res);
        }
        catch (error) {
            if (!Router_1.Router.isMiddlewareRejectSignal(error))
                throw error;
            const statusCode = (_b = error.statusCode) !== null && _b !== void 0 ? _b : (res.statusCode >= 400 ? res.statusCode : 403);
            throw Object.assign(new Error("Access denied."), { statusCode, body: (_c = error.body) !== null && _c !== void 0 ? _c : res.content });
        }
    });
}
function executeDataBuilder(req, res, options, forceRevision = false) {
    return __awaiter(this, void 0, void 0, function* () {
        const revisioned = (typeof options.revisioned === "function" ? yield options.revisioned(req) : !!options.revisioned) || forceRevision;
        const builder = yield configuredBuilder(req, options, revisioned);
        if (!revisioned)
            return serveDataBuilder(builder, req, res, options.connection);
        try {
            return yield serveDataBuilder(builder, req, res, options.connection);
        }
        catch (error) {
            const status = ErrorHandler_1.ErrorHandler.httpStatus(error);
            if (status >= 500)
                throw error;
            return res.status(status).send(Object.assign(Object.assign({ status: "error", message: ErrorHandler_1.ErrorHandler.publicMessage(error) }, (status === 409 ? { code: "revision_conflict" } : error.code ? { code: error.code } : {})), (error.errors ? { errors: error.errors } : {})));
        }
    });
}
/** Entry point for trusted package transports. Only the six DataBuilder operations are available. */
function dispatchDataBuilder(req, options, execution = {}) {
    return __awaiter(this, void 0, void 0, function* () {
        const res = new Response_1.Response();
        try {
            yield authorizeDataBuilder(req, res, options);
            yield executeDataBuilder(req, res, options, execution.revisioned);
            return { statusCode: res.statusCode, body: res.content };
        }
        catch (error) {
            const statusCode = ErrorHandler_1.ErrorHandler.httpStatus(error);
            if (statusCode >= 500)
                yield ErrorHandler_1.ErrorHandler.report(error, { scope: "controller", source: "databuilder.dispatch" });
            const body = statusCode < 500 && (error === null || error === void 0 ? void 0 : error.body) ? error.body : { status: "error", message: ErrorHandler_1.ErrorHandler.publicMessage(error) };
            return { statusCode, body };
        }
    });
}
exports.dispatchDataBuilder = dispatchDataBuilder;
function resolveDataBuilderCollaboration(req, options) {
    return __awaiter(this, void 0, void 0, function* () {
        yield authorizeDataBuilder(req, new Response_1.Response(), options);
        const builder = yield configuredBuilder(req, options, true);
        return builder.collaboration(req);
    });
}
exports.resolveDataBuilderCollaboration = resolveDataBuilderCollaboration;
function dataBuilderRoute(options = {}) {
    return (req, res) => executeDataBuilder(req, res, options);
}
exports.dataBuilderRoute = dataBuilderRoute;
