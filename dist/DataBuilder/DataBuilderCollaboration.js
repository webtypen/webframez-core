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
exports.formAccess = exports.revisionCondition = exports.recordRevision = exports.supportsRevision = exports.DataBuilderConflict = void 0;
const DataBuilderFieldPath_1 = require("./DataBuilderFieldPath");
class DataBuilderConflict extends Error {
    constructor() {
        super("Datensatz wurde zwischenzeitlich geändert. Bitte neu laden.");
        this.statusCode = 409;
        this.code = "revision_conflict";
    }
}
exports.DataBuilderConflict = DataBuilderConflict;
function supportsRevision(type) {
    var _a, _b;
    const schema = type.schema;
    return !!schema.collection && !type.unmapped &&
        (!schema.saveHandler || typeof ((_a = schema.revisionAdapter) === null || _a === void 0 ? void 0 : _a.save) === "function") &&
        (!schema.deleteHandler || typeof ((_b = schema.revisionAdapter) === null || _b === void 0 ? void 0 : _b.delete) === "function");
}
exports.supportsRevision = supportsRevision;
/** Unversioned records get a token on their first guarded write, never during a read. */
function recordRevision(record) {
    var _a, _b;
    return (_b = (_a = record.__builder) === null || _a === void 0 ? void 0 : _a.revision) !== null && _b !== void 0 ? _b : "0";
}
exports.recordRevision = recordRevision;
function revisionCondition(record, req) {
    var _a, _b, _c;
    const revision = recordRevision(record);
    if (typeof revision !== "string" || ((_a = req.body) === null || _a === void 0 ? void 0 : _a.__builder_revision) !== revision)
        throw new DataBuilderConflict();
    return { "__builder.revision": (_c = (_b = record.__builder) === null || _b === void 0 ? void 0 : _b.revision) !== null && _c !== void 0 ? _c : { $exists: false } };
}
exports.revisionCondition = revisionCondition;
const publicTypes = new Set([
    "string", "integer", "float", "currency", "ObjectId", "boolean", "date", "datetime", "time",
    "daterange", "option", "model", "color", "wysiwyg", "api-autocomplete", "array", "object",
]);
/** Compute per-recipient projections from the selected form, never the stored document or submitted keys. */
function formAccess(type, req, resolveType) {
    return __awaiter(this, void 0, void 0, function* () {
        const hidden = new Set(type.model ? new type.model().__hidden || [] : []);
        const primaryKey = type.schema.primaryKey || "_id";
        function select(fields, path) {
            return __awaiter(this, void 0, void 0, function* () {
                const readable = {};
                const writable = {};
                const shared = {};
                let complete = true;
                for (const [key, field] of Object.entries(fields)) {
                    (0, DataBuilderFieldPath_1.assertFieldName)(key);
                    const name = path ? path + "." + key : key;
                    const fieldType = field.type || "string";
                    const base = resolveType(fieldType);
                    const secret = [base, fieldType].some(value => value === "password" || value === "secure");
                    if ((!path && key === primaryKey) || key.startsWith("__") || /[.$\[\]]/.test(key) ||
                        hidden.has(name) || field.hidden === true || field.sensitive || secret || field.unmapped) {
                        complete = false;
                        continue;
                    }
                    const disabled = field.readOnly || field.readonly || (typeof field.disabled === "function" ? yield field.disabled(req) : field.disabled);
                    const container = fieldType === "object" || fieldType === "array";
                    const nested = container && field.schema ? yield select(field.schema, name) : undefined;
                    readable[key] = nested ? Object.assign(Object.assign({}, field), { schema: nested.readable }) : field;
                    if (!disabled)
                        writable[key] = nested ? Object.assign(Object.assign({}, field), { schema: nested.writable }) : field;
                    // Lists are replaced by position. Never share a list with private descendants as one atomic value.
                    if (disabled || field.hidden || field.collaboration === false || (field.collaboration !== true && (!publicTypes.has(fieldType) || (container && !nested))) ||
                        (nested && (!Object.keys(nested.shared).length || (fieldType === "array" && !nested.complete)))) {
                        complete = false;
                        continue;
                    }
                    if (nested && !nested.complete)
                        complete = false;
                    shared[key] = nested ? { type: fieldType, schema: nested.shared } : { type: fieldType };
                }
                return { readable, writable, shared, complete };
            });
        }
        return select(type.schema.fields, "");
    });
}
exports.formAccess = formAccess;
