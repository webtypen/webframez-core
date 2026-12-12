import type { Request } from "../Router/Request";
import type { DataActivityContext, DataActivityWrite } from "./DataActivityTypes";
/** Fail-open activity capture. It never changes a write's filter, validation or return value. */
export declare class DataActivity {
    private static context;
    private static writes;
    private static instrumentedModels;
    /** Opt driver Model subclasses with overriding write methods into passive capture. Register once at setup. */
    static instrumentModel(model: new (...args: any[]) => any): void;
    static withContext<T>(context: DataActivityContext, callback: () => T): T;
    static withRequest<T>(request: Request, callback: () => T): T;
    private static config;
    private static target;
    private static excluded;
    /** Operator keys do not alter document paths, so $set/$and cannot bypass exclusions. */
    private static clean;
    private static recordName;
    private static identity;
    private static report;
    private static append;
    private static storeEvent;
    private static flush;
    static track<T>(input: DataActivityWrite, write: () => Promise<T>): Promise<T>;
    static operation<T>(input: DataActivityWrite, method: string, filter: any, update: any, write: () => Promise<T>): Promise<T>;
}
