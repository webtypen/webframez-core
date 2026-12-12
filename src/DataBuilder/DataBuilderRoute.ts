import { DBConnection } from "../Database/DBConnection";
import type { Request } from "../Router/Request";
import { ErrorHandler } from "../ErrorHandling/ErrorHandler";
import { Response } from "../Router/Response";
import { Router } from "../Router/Router";
import type { DataBuilderCollaboration } from "./DataBuilderCollaboration";
import { DataBuilder, DataBuilderType } from "./DataBuilder";
import { DataBuilderFieldType, DataBuilderFieldTypeInstance, LegacyDataBuilderFieldType } from "./DataBuilderFieldType";
import { DataBuilderValidationType } from "./DataBuilderValidationType";

type FieldRegistration = DataBuilderFieldType | DataBuilderFieldTypeInstance | (new () => DataBuilderFieldTypeInstance);

type ValidationRegistration = DataBuilderValidationType | (new () => DataBuilderValidationType);

export type DataBuilderRouteOptions = {
    models?: Record<string, any>;
    types?: DataBuilderType[];
    fieldTypes?: FieldRegistration[] | Record<string, FieldRegistration | LegacyDataBuilderFieldType>;
    validationTypes?: ValidationRegistration[];
    connection?: string;
    configure?: (builder: DataBuilder, request: Request) => void | Promise<void>;
    middleware?: string[];
    domains?: string[];
    /** Require record revisions on this route, including HTTP fallback requests. */
    revisioned?: boolean | ((req: Request) => boolean | Promise<boolean>);
};

export type DataBuilderDispatchResult = { statusCode: number; body: any };

/** Shared v1 wire protocol for the router helper and existing controllers. */
export async function serveDataBuilder(builder: DataBuilder, req: Request, res: Response, connection?: string) {
    switch (req.body?.__builder_rest_api) {
        case "type":
            return res.send(await builder.loadType(req));
        case "api-autocomplete":
            return res.send(await builder.apiAutoComplete(req));
        case "details":
            return res.send(await builder.details(await DBConnection.getDocumentStore(connection), req));
        case "details-newdata":
            return res.send(await builder.detailsNewData(await DBConnection.getDocumentStore(connection), req));
        case "save":
            return res.send(await builder.save(await DBConnection.getDocumentStore(connection), req));
        case "delete":
            return res.send(await builder.delete(await DBConnection.getDocumentStore(connection), req));
        default:
            return res.status(404).send({ status: "error", message: "Api-Endpoint not found ..." });
    }
}

async function configuredBuilder(req: Request, options: DataBuilderRouteOptions, revisioned: boolean | "if-supported") {
    const builder = new DataBuilder(options.connection, revisioned);
    if (Array.isArray(options.fieldTypes)) {
        for (const field of options.fieldTypes) builder.registerFieldType(field);
    } else {
        for (const [key, field] of Object.entries(options.fieldTypes || {})) {
            builder.registerFieldType(key, typeof field === "function" ? new field() : field);
        }
    }
    for (const rule of options.validationTypes || []) builder.registerValidationType(rule);
    for (const [key, model] of Object.entries(options.models || {})) builder.registerModelType(key, model);
    for (const type of options.types || []) builder.registerType(type);
    if (options.configure) await options.configure(builder, req);
    return builder;
}

async function authorizeDataBuilder(req: Request, res: Response, options: DataBuilderRouteOptions) {
    if (options.domains?.length) {
        const match = Router.resolveDomainMatch({ path: req.url, options }, req);
        if (!match.matches) throw Object.assign(new Error("Domain not authorized."), { statusCode: 403 });
        Router.applyDomainMatchToRequest(req, match);
    }
    try {
        await Router.runMiddleware(options.middleware || [], req, res);
    } catch (error) {
        if (!Router.isMiddlewareRejectSignal(error)) throw error;
        const statusCode = error.statusCode ?? (res.statusCode >= 400 ? res.statusCode : 403);
        throw Object.assign(new Error("Access denied."), { statusCode, body: error.body ?? res.content });
    }
}

async function executeDataBuilder(req: Request, res: Response, options: DataBuilderRouteOptions, forceRevision: boolean | "if-supported" = false) {
    const revisioned = (typeof options.revisioned === "function" ? await options.revisioned(req) : !!options.revisioned) || forceRevision;
    const builder = await configuredBuilder(req, options, revisioned);
    if (!revisioned) return serveDataBuilder(builder, req, res, options.connection);
    try {
        return await serveDataBuilder(builder, req, res, options.connection);
    } catch (error: any) {
        const status = ErrorHandler.httpStatus(error);
        if (status >= 500) throw error;
        return res.status(status).send({
            status: "error", message: ErrorHandler.publicMessage(error),
            ...(status === 409 ? { code: "revision_conflict" } : error.code ? { code: error.code } : {}),
            ...(error.errors ? { errors: error.errors } : {}),
        });
    }
}

/** Entry point for trusted package transports. Only the six DataBuilder operations are available. */
export async function dispatchDataBuilder(
    req: Request,
    options: DataBuilderRouteOptions,
    execution: { revisioned?: boolean | "if-supported" } = {},
): Promise<DataBuilderDispatchResult> {
    const res = new Response();
    try {
        await authorizeDataBuilder(req, res, options);
        await executeDataBuilder(req, res, options, execution.revisioned);
        return { statusCode: res.statusCode, body: res.content };
    } catch (error: any) {
        const statusCode = ErrorHandler.httpStatus(error);
        if (statusCode >= 500) await ErrorHandler.report(error, { scope: "controller", source: "databuilder.dispatch" });
        const body = statusCode < 500 && error?.body ? error.body : { status: "error", message: ErrorHandler.publicMessage(error) };
        return { statusCode, body };
    }
}

export async function resolveDataBuilderCollaboration(req: Request, options: DataBuilderRouteOptions): Promise<DataBuilderCollaboration> {
    await authorizeDataBuilder(req, new Response(), options);
    const builder = await configuredBuilder(req, options, true);
    return builder.collaboration(req);
}

export function dataBuilderRoute(options: DataBuilderRouteOptions = {}) {
    return (req: Request, res: Response) => executeDataBuilder(req, res, options);
}
