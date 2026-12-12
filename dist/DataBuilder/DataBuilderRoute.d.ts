import type { Request } from "../Router/Request";
import { Response } from "../Router/Response";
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
export type DataBuilderDispatchResult = {
    statusCode: number;
    body: any;
};
/** Shared v1 wire protocol for the router helper and existing controllers. */
export declare function serveDataBuilder(builder: DataBuilder, req: Request, res: Response, connection?: string): Promise<Response>;
/** Entry point for trusted package transports. Only the six DataBuilder operations are available. */
export declare function dispatchDataBuilder(req: Request, options: DataBuilderRouteOptions, execution?: {
    revisioned?: boolean | "if-supported";
}): Promise<DataBuilderDispatchResult>;
export declare function resolveDataBuilderCollaboration(req: Request, options: DataBuilderRouteOptions): Promise<DataBuilderCollaboration>;
export declare function dataBuilderRoute(options?: DataBuilderRouteOptions): (req: Request, res: Response) => Promise<Response>;
export {};
