import type { Request } from "../Router/Request";
export type DataActivityModelOptions = {
    enabled?: boolean;
    /** Activity category, independent of the written collection and acting identity. Defaults to "user". */
    target?: string;
    nameFields?: string[];
    excludeFields?: string[];
    textDiffThreshold?: number;
    /** Bounded sanitized snapshot; larger writes retain metadata and an explicit truncation marker. */
    maxSnapshotBytes?: number;
    /** Conservative payload budget, including metadata. Default 64 KiB, minimum 4 KiB. */
    maxEventBytes?: number;
    maxChanges?: number;
    /** Longer strings use replacement values rather than the character diff algorithm. */
    maxTextDiffLength?: number;
};
export type DataActivitySetting = boolean | DataActivityModelOptions;
export type DataActivityIdentity = {
    id: string;
    name?: string;
};
export type DataActivityActor = {
    type: "user" | "apiKey" | "system" | "unknown";
    id?: string;
    name?: string;
};
export type DataActivitySource = {
    type: "model" | "databuilder" | "http" | "apiFunction" | "job" | "bot" | "mcp";
    name?: string;
    scope?: string;
};
export type DataActivityEvidence = "runtime" | "client_reported" | "unknown";
/** Execution provenance is separate from the authenticated user/API-key principal. */
export type DataActivityProvenance = {
    execution?: {
        type: "user" | "agent" | "system" | "unknown";
        via?: "http" | "agent" | "mcp" | "job" | "explicit";
    };
    agent?: {
        name?: string;
        id?: string;
        runId?: string;
        evidence?: DataActivityEvidence;
    } | null;
    conversation?: {
        key?: string;
        id?: string;
        evidence?: DataActivityEvidence;
    } | null;
    ai?: {
        platform?: string;
        provider?: string;
        model?: string;
        platformEvidence?: DataActivityEvidence;
        modelEvidence?: DataActivityEvidence;
    } | null;
    tool?: {
        name?: string;
        callId?: string;
        server?: string;
        transport?: "mcp" | "local" | "provider";
    } | null;
    apiFunction?: {
        scope?: string;
        name?: string;
    } | null;
    queueJob?: {
        id?: string;
        jobclass?: string;
        worker?: string;
        attempt?: number;
    };
};
export type DataActivityContext = DataActivityProvenance & {
    /** Explicit category for this invocation, e.g. "user" or "customers". */
    target?: string;
    /** Application-owned values; only configured contextFields become top-level record fields. */
    fields?: Record<string, unknown>;
    actor?: DataActivityActor;
    user?: DataActivityIdentity;
    apiKey?: DataActivityIdentity;
    session?: {
        id: string;
        issuer?: string;
    };
    application?: string;
    tenant?: string;
    environment?: string;
    requestId?: string;
    operationId?: string;
    source?: DataActivitySource;
};
export type DataActivityConfig = DataActivityModelOptions & {
    /** Return false to bypass capture before loading any snapshots. */
    shouldTrack?: (collection: string, source?: DataActivitySource, model?: Function) => boolean;
    /** Return false to discard a sanitized event before persistence. */
    shouldRecord?: (event: DataActivityRecord, model?: Function) => boolean;
    contextFields?: string[];
    collection?: string;
    connection?: string;
    /** Optional database adapter: bound snapshot transfer at the server, without changing business writes. */
    readSnapshot?: (input: {
        collection: string;
        connection?: string;
        primaryKey: string;
        id: any;
        maxBytes: number;
        primaryKeyPlain?: boolean;
    }) => Promise<{
        exists: boolean;
        data?: any;
        limited?: boolean;
    }>;
    resolveContext?: (request: Request | undefined, context: DataActivityContext) => DataActivityContext | undefined | Promise<DataActivityContext | undefined>;
};
/** Positions and lengths use JavaScript UTF-16 offsets; patches contain no unchanged text. */
export type DataActivityTextPatch = {
    version: 1;
    beforeLength: number;
    afterLength: number;
    beforeHash: string;
    afterHash: string;
    edits: {
        offset: number;
        removed: string;
        inserted: string;
    }[];
};
/** Segment arrays avoid ambiguity between a literal dotted key and a nested field. */
export type DataActivityChange = {
    path: (string | number)[];
    kind: "add" | "remove" | "replace" | "text";
    before?: any;
    after?: any;
    patch?: DataActivityTextPatch;
};
export type DataActivityRecord = Omit<DataActivityContext, "fields"> & {
    target: string;
    version: 1;
    eventId: string;
    timestamp: Date;
    operationId: string;
    actor: DataActivityActor;
    action: "create" | "update" | "delete" | "operation";
    model?: string;
    collection: string;
    connection?: string;
    recordId?: string;
    recordName?: string;
    previousRecordName?: string;
    changes?: DataActivityChange[];
    truncation?: {
        reason: "snapshotLimit" | "changesLimit" | "eventLimit" | "concurrentWrite";
        omitted: string[];
    };
    operation?: {
        method: string;
        filter: any;
        update?: any;
        result: Record<string, any>;
    };
};
/** Internal write boundary shared by Models, persistence observers and DataBuilder. */
export type DataActivityWrite = {
    model?: any;
    collection?: string;
    connection?: string;
    primaryKey?: string;
    id?: () => any;
    action: "save" | "delete";
    setting?: DataActivitySetting;
    request?: Request;
    source?: DataActivitySource;
    operationId?: string;
    before?: () => any | Promise<any>;
    load?: (id: any) => Promise<any>;
    /** DataBuilder's fallback when no bounded database snapshot adapter is installed. */
    fallbackLoad?: (id: any) => Promise<any>;
    primaryKeyPlain?: boolean;
    /** Values passed to a standard $set write. Never inferred for custom handlers. */
    values?: () => Record<string, any> | undefined;
    /** Server-generated revision of a successful conditional DataBuilder update. */
    revision?: string;
    /** Confirm non-matching writes without changing their result. */
    result?: () => {
        matchedCount?: number;
        modifiedCount?: number;
        deletedCount?: number;
    } | undefined;
};
