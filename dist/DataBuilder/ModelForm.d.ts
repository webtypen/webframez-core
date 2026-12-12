import type { DataActivitySetting } from "../DataActivity/DataActivityTypes";
import type { Request } from "../Router/Request";
import type { DataBuilderForm, DataBuilderFormDefinition, DataBuilderFormFieldDefinition } from "./DataBuilderTypes";
/** Internal identity survives object spread but is omitted by JSON serialization. */
export declare const modelFormNode: unique symbol;
export type ModelFormNode = DataBuilderFormDefinition & {
    [modelFormNode]: "field" | "component";
};
export type ModelFormContext<T = any> = {
    request: Request;
    model: new (...args: any[]) => T;
    /** Submitted values; never an authorization source. */
    data: any;
    id?: string;
};
export type ModelFormConstructor = new () => ModelForm<any>;
/** Request-local, server-side form definition. Component names use the frontend registry. */
export declare abstract class ModelForm<T = any> {
    key: string;
    dataActivity?: DataActivitySetting;
    abstract layout(context: ModelFormContext<T>): DataBuilderFormDefinition[] | Promise<DataBuilderFormDefinition[]>;
    options(_context: ModelFormContext<T>): Omit<DataBuilderForm, "fields"> | Promise<Omit<DataBuilderForm, "fields">>;
    protected component(type: string, settings?: Record<string, any>): ModelFormNode;
    protected field(name: string, settings?: Omit<DataBuilderFormFieldDefinition, "field">): DataBuilderFormFieldDefinition & ModelFormNode;
}
