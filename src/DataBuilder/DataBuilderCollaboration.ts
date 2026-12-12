import type { Request } from "../Router/Request";
import { assertFieldName } from "./DataBuilderFieldPath";
import type { DataBuilderFields, DataBuilderType } from "./DataBuilderTypes";

export type DataBuilderCollaboration = {
    revisioned: boolean;
    revision?: string;
    fields: DataBuilderFields;
};

export class DataBuilderConflict extends Error {
    readonly statusCode = 409;
    readonly code = "revision_conflict";

    constructor() {
        super("Datensatz wurde zwischenzeitlich geändert. Bitte neu laden.");
    }
}

export function supportsRevision(type: DataBuilderType) {
    const schema = type.schema;
    return !!schema.collection && !type.unmapped &&
        (!schema.saveHandler || typeof schema.revisionAdapter?.save === "function") &&
        (!schema.deleteHandler || typeof schema.revisionAdapter?.delete === "function");
}

/** Unversioned records get a token on their first guarded write, never during a read. */
export function recordRevision(record: any): string {
    return record.__builder?.revision ?? "0";
}

export function revisionCondition(record: any, req: Request) {
    const revision = recordRevision(record);
    if (typeof revision !== "string" || req.body?.__builder_revision !== revision) throw new DataBuilderConflict();
    return { "__builder.revision": record.__builder?.revision ?? { $exists: false } };
}

type FieldAccess = {
    readable: DataBuilderFields;
    writable: DataBuilderFields;
    shared: DataBuilderFields;
    complete: boolean;
};

const publicTypes = new Set([
    "string", "integer", "float", "currency", "ObjectId", "boolean", "date", "datetime", "time",
    "daterange", "option", "model", "color", "wysiwyg", "api-autocomplete", "array", "object",
]);

/** Compute per-recipient projections from the selected form, never the stored document or submitted keys. */
export async function formAccess(type: DataBuilderType, req: Request, resolveType: (key: string) => string) {
    const hidden = new Set<string>(type.model ? new type.model().__hidden || [] : []);
    const primaryKey = type.schema.primaryKey || "_id";

    async function select(fields: DataBuilderFields, path: string): Promise<FieldAccess> {
        const readable: DataBuilderFields = {};
        const writable: DataBuilderFields = {};
        const shared: DataBuilderFields = {};
        let complete = true;
        for (const [key, field] of Object.entries(fields)) {
            assertFieldName(key);
            const name = path ? path + "." + key : key;
            const fieldType = field.type || "string";
            const base = resolveType(fieldType);
            const secret = [base, fieldType].some(value => value === "password" || value === "secure");
            if ((!path && key === primaryKey) || key.startsWith("__") || /[.$\[\]]/.test(key) ||
                hidden.has(name) || field.hidden === true || field.sensitive || secret || field.unmapped) {
                complete = false;
                continue;
            }

            const disabled = field.readOnly || field.readonly || (typeof field.disabled === "function" ? await field.disabled(req) : field.disabled);
            const container = fieldType === "object" || fieldType === "array";
            const nested = container && field.schema ? await select(field.schema, name) : undefined;
            readable[key] = nested ? { ...field, schema: nested.readable } : field;
            if (!disabled) writable[key] = nested ? { ...field, schema: nested.writable } : field;

            // Lists are replaced by position. Never share a list with private descendants as one atomic value.
            if (disabled || field.hidden || field.collaboration === false || (field.collaboration !== true && (!publicTypes.has(fieldType) || (container && !nested))) ||
                (nested && (!Object.keys(nested.shared).length || (fieldType === "array" && !nested.complete)))) {
                complete = false;
                continue;
            }
            if (nested && !nested.complete) complete = false;
            shared[key] = nested ? { type: fieldType, schema: nested.shared } : { type: fieldType };
        }
        return { readable, writable, shared, complete };
    }

    return select(type.schema.fields as DataBuilderFields, "");
}
