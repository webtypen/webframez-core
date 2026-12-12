"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __exportStar = (this && this.__exportStar) || function(m, exports) {
    for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports, p)) __createBinding(exports, m, p);
};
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
exports.DataBuilder = exports.DataBuilderFieldType = void 0;
const crypto_1 = require("crypto");
const DataActivity_1 = require("../DataActivity/DataActivity");
const Config_1 = require("../Config");
const ModelPersistence_1 = require("../Database/ModelPersistence");
const DBConnection_1 = require("../Database/DBConnection");
const DataBuilderForms_1 = require("./DataBuilderForms");
const DataBuilderCollaboration_1 = require("./DataBuilderCollaboration");
const DataBuilderFieldsProcessor_1 = require("./DataBuilderFieldsProcessor");
const DataBuilderFrontend_1 = require("./DataBuilderFrontend");
const DataBuilderDocument_1 = require("./DataBuilderDocument");
const formScope_1 = require("./formScope");
__exportStar(require("./DataBuilderTypes"), exports);
var DataBuilderFieldType_1 = require("./DataBuilderFieldType");
Object.defineProperty(exports, "DataBuilderFieldType", { enumerable: true, get: function () { return DataBuilderFieldType_1.DataBuilderFieldType; } });
class DataBuilder {
    constructor(connection, revisionMode = false) {
        this.connection = connection;
        this.revisionMode = revisionMode;
        this.forms = new DataBuilderForms_1.DataBuilderForms((type) => this.registerType(type));
        this.fields = new DataBuilderFieldsProcessor_1.DataBuilderFieldsProcessor(connection, this);
    }
    objectId(value) {
        return DBConnection_1.DBConnection.objectId(value, this.connection);
    }
    guarded(req) {
        return this.revisionMode === true || (this.revisionMode === "if-supported" && (0, DataBuilderCollaboration_1.supportsRevision)(this.getTypeFromRequest(req)));
    }
    resolveType(req) {
        return __awaiter(this, void 0, void 0, function* () {
            const resolved = yield this.forms.resolve(this.getTypeFromRequest(req), req, this.guarded(req));
            if (!this.guarded(req))
                return Object.assign(Object.assign({}, resolved), { access: undefined });
            if (!(0, DataBuilderCollaboration_1.supportsRevision)(resolved.type)) {
                throw Object.assign(new Error("This form requires custom persistence."), { statusCode: 422, code: "revision_unsupported" });
            }
            const access = yield (0, DataBuilderCollaboration_1.formAccess)(resolved.type, req, key => { var _a; return ((_a = this.getFieldTypeInstance(key)) === null || _a === void 0 ? void 0 : _a.type) || key; });
            const type = Object.assign(Object.assign({}, resolved.type), { schema: Object.assign(Object.assign({}, resolved.type.schema), { fields: access.readable }) });
            return { type, structured: resolved.structured, access };
        });
    }
    /** Verify record access before returning shared, writable bindings to a server transport. */
    collaboration(req) {
        var _a;
        return __awaiter(this, void 0, void 0, function* () {
            if (!this.guarded(req) || !(0, DataBuilderCollaboration_1.supportsRevision)(this.getTypeFromRequest(req)))
                return { revisioned: false, fields: {} };
            const { type, access } = yield this.resolveType(req);
            const revision = ((_a = req.body) === null || _a === void 0 ? void 0 : _a.__builder_id) === "new" ? "new"
                : (0, DataBuilderCollaboration_1.recordRevision)((yield this.loadElement(yield DBConnection_1.DBConnection.getDocumentStore(this.connection), type, req)).element);
            return { revisioned: true, revision, fields: access.shared };
        });
    }
    activity(type, req, db, action, id, before) {
        var _a;
        const primaryKey = type.schema.primaryKey || "_id";
        return {
            model: type.model, collection: type.schema.collection, primaryKey,
            connection: (_a = this.connection) !== null && _a !== void 0 ? _a : Config_1.Config.get("database.defaultConnection"),
            action, setting: type.dataActivity, request: req,
            source: { type: "databuilder", name: type.key }, id, primaryKeyPlain: type.schema.primaryKeyPlain,
            // A custom aggregation may project, filter or add virtual fields. Only compare persisted documents.
            before: before === undefined ? undefined : () => before,
            fallbackLoad: (value) => __awaiter(this, void 0, void 0, function* () {
                if (value == null)
                    return null;
                const normalized = type.schema.primaryKeyPlain ? String(value) : yield this.objectId(value);
                return db.collection(type.schema.collection).findOne({ [primaryKey]: { $in: [value, String(value), normalized] } });
            }),
        };
    }
    getType(key) {
        return this.forms.get(key);
    }
    registerType(type) {
        this.forms.register(type);
        if (type.model)
            ModelPersistence_1.ModelPersistence.registerValidation(type.model, (context) => __awaiter(this, void 0, void 0, function* () {
                var _a, _b;
                const instance = new context.model();
                const request = Object.assign(Object.create(Object.getPrototypeOf(context.request || {})), context.request || {}, {
                    body: Object.assign(Object.assign({}, (_a = context.request) === null || _a === void 0 ? void 0 : _a.body), { __builder_type: type.key, __builder_id: ((_b = context.before) === null || _b === void 0 ? void 0 : _b[instance.__primaryKey || "_id"]) || "new", data: context.after }),
                });
                const fields = typeof type.schema.fields === "function" ? yield type.schema.fields(request) : type.schema.fields;
                const errors = yield this.validateFields(yield DBConnection_1.DBConnection.getDocumentStore(instance.__connection), type, fields, request);
                if (Object.keys(errors).length)
                    throw Object.assign(new Error("Validierung fehlgeschlagen."), { status: 422, statusCode: 422, errors });
            }));
        return this;
    }
    registerModelType(key, model) {
        this.forms.registerModel(key, model);
        return this;
    }
    registerFieldType(key, options) {
        this.fields.registerFieldType(key, options);
        return this;
    }
    registerValidationType(rule) {
        this.fields.registerValidationType(rule);
        return this;
    }
    getFieldType(key) {
        return this.fields.getFieldType(key);
    }
    getFieldTypeInstance(key) {
        return this.fields.getFieldTypeInstance(key);
    }
    getFieldTypesFrontend() {
        return this.fields.getFieldTypesFrontend();
    }
    getFieldsFrontend(fields, payload) {
        return (0, DataBuilderFrontend_1.fieldsForFrontend)(fields, payload, (children, childPayload) => this.getFieldsFrontend(children, childPayload));
    }
    typeForFrontend(type, req, structured = false) {
        return (0, DataBuilderFrontend_1.typeForFrontend)(type, req, structured);
    }
    validateFields(db, type, fields, req, errors, path, structured = false) {
        return this.fields.validateFields(db, type, fields, req, errors, path, structured);
    }
    handleUnique(db, req, key, value, field, type) {
        return this.fields.handleUnique(db, req, key, value, field, type);
    }
    applyFields(fields, element, data, payload, path, structured = false, request) {
        return this.fields.applyFields(fields, element, data, payload, path, structured, request);
    }
    getField(req, type, path) {
        return this.fields.getField(req, type, path);
    }
    removeArrayIndicators(path) {
        return this.fields.removeArrayIndicators(path);
    }
    getTypeFromRequest(req) {
        const type = req.body && req.body.__builder_type
            ? this.getType(req.body.__builder_type)
            : req.__builder_type
                ? this.getType(req.__builder_type)
                : null;
        if (!type) {
            throw new Error("Missing builder-type '" + (req.body && req.body.__builder_type ? req.body.__builder_type : req.__builder_type) + "' ...");
        }
        return type;
    }
    loadType(req) {
        return __awaiter(this, void 0, void 0, function* () {
            const { type, structured } = yield this.resolveType(req);
            const data = Object.assign(Object.assign({}, (yield this.typeForFrontend(type, req, structured))), { fieldtypes: this.getFieldTypesFrontend(), new_data_handler: type.schema && type.schema.newDataHandler && typeof type.schema.newDataHandler === "function" ? true : false });
            return {
                status: "success",
                data: Object.assign(Object.assign({}, data), { schema: Object.assign(Object.assign({}, (data.schema ? data.schema : {})), { fields: yield this.getFieldsFrontend(type.schema ? (typeof type.schema.fields === "function" ? yield type.schema.fields(req) : type.schema.fields) : {}, req) }) }),
            };
        });
    }
    getAggregation(type, req) {
        return __awaiter(this, void 0, void 0, function* () {
            return [
                {
                    $match: {
                        [type.schema.primaryKey ? type.schema.primaryKey : "_id"]: type.schema.primaryKeyPlain
                            ? req.body.__builder_id
                            : yield this.objectId(req.body.__builder_id),
                    },
                },
            ];
        });
    }
    loadElement(db, type, req) {
        var _a;
        return __awaiter(this, void 0, void 0, function* () {
            if (this.guarded(req) && (typeof ((_a = req.body) === null || _a === void 0 ? void 0 : _a.__builder_id) !== "string" || !req.body.__builder_id.trim())) {
                throw Object.assign(new Error("Invalid record ID."), { statusCode: 400 });
            }
            const collection = type.schema.collection;
            const aggregation = yield this.getAggregation(type, req);
            const stages = typeof type.schema.getAggregation === "function" ? yield type.schema.getAggregation(aggregation, req) : aggregation;
            const result = yield db.collection(collection).aggregate(stages, collection).toArray();
            const element = result === null || result === void 0 ? void 0 : result[0];
            if (!(element === null || element === void 0 ? void 0 : element[type.schema.primaryKey || "_id"])) {
                if (this.guarded(req))
                    throw Object.assign(new Error("Record not found."), { statusCode: 404 });
                throw new Error("Element '" + req.body.__builder_id + "' not found ...");
            }
            // Tenant filters and sorting preserve the raw shape. Unknown stages require a separate baseline.
            const transformed = stages.some((stage) => Object.keys(stage).some(key => !["$match", "$limit", "$skip", "$sort"].includes(key)));
            return { element, transformed };
        });
    }
    save(db, req) {
        return __awaiter(this, void 0, void 0, function* () {
            return DataActivity_1.DataActivity.withRequest(req, () => {
                var _a;
                return DataActivity_1.DataActivity.withContext({ source: {
                        type: "databuilder", name: typeof ((_a = req === null || req === void 0 ? void 0 : req.body) === null || _a === void 0 ? void 0 : _a.__builder_type) === "string" ? req.body.__builder_type : undefined,
                    } }, () => this.saveScoped(db, req));
            });
        });
    }
    saveScoped(db, req) {
        var _a, _b;
        return __awaiter(this, void 0, void 0, function* () {
            if (!req || !req.body || typeof req.body !== "object") {
                throw new Error("Missing request-body ...");
            }
            if (!req.body.data || typeof req.body.data !== "object" || Array.isArray(req.body.data)) {
                throw new Error("Missing request-data ...");
            }
            const { type, structured: scopedForm, access } = yield this.resolveType(req);
            const structured = this.guarded(req) || scopedForm;
            if (!type || !type.schema || !type.schema.fields) {
                throw new Error("Missing schema fields ...");
            }
            const schemaFields = (_a = access === null || access === void 0 ? void 0 : access.writable) !== null && _a !== void 0 ? _a : (typeof type.schema.fields === "function" ? yield type.schema.fields(req) : type.schema.fields);
            const errors = Object.assign({}, (yield this.validateFields(db, type, schemaFields, req, undefined, undefined, structured)));
            if (structured)
                (0, formScope_1.unexpectedFormFields)((_b = access === null || access === void 0 ? void 0 : access.readable) !== null && _b !== void 0 ? _b : schemaFields, req.body.data, errors, "", type.schema.primaryKey || "_id");
            if (errors && Object.keys(errors).length > 0) {
                return {
                    status: "error",
                    errors: errors,
                };
            }
            if (type.unmapped) {
                const appendData = {};
                if (typeof type.schema.beforeSave === "function") {
                    const result = yield type.schema.beforeSave(req.body.data, req);
                    if (result && result.__append_data) {
                        Object.assign(appendData, result.__append_data);
                    }
                }
                if (typeof type.schema.afterSave === "function") {
                    const result = yield type.schema.afterSave(req.body.data, req);
                    if (result && result.__append_data) {
                        Object.assign(appendData, result.__append_data);
                    }
                }
                let redirect = undefined;
                const forms = typeof type.forms === "function" ? yield type.forms(req) : type.forms;
                if (forms && forms.main && forms.main.onSaveRedirect && typeof forms.main.onSaveRedirect === "function") {
                    redirect = yield forms.main.onSaveRedirect(req.body.data, req);
                }
                return {
                    status: "success",
                    data: Object.assign({ _id: req.body.data._id ? req.body.data._id : "__unmapped", redirect: redirect }, appendData),
                };
            }
            if (!req.body.__builder_id || req.body.__builder_id.toString().trim() === "") {
                throw new Error("Missing id ...");
            }
            const collection = type.schema && type.schema.collection ? type.schema.collection : undefined;
            if (!collection || collection.trim() === "") {
                throw new Error("Missing collection ...");
            }
            let element = null;
            let updateId = null;
            let rawElement;
            let guard;
            let legacyKeys = [];
            if (req.body.__builder_id === "new") {
                element = {};
                if (type.schema.primaryKey && type.schema.primaryKey.trim() !== "" && type.schema.primaryKey !== "_id") {
                    element[type.schema.primaryKey] = type.schema.primaryKeyPlain
                        ? req.body.__builder_id
                        : yield this.objectId(req.body.builder_id);
                }
                element.__builder = {
                    created_at: new Date(),
                };
            }
            else {
                const loaded = yield this.loadElement(db, type, req);
                element = loaded.element;
                if (!loaded.transformed)
                    rawElement = element;
                updateId = element[type.schema.primaryKey || "_id"];
                if (this.guarded(req))
                    guard = (0, DataBuilderCollaboration_1.revisionCondition)(element, req);
                if (structured) {
                    const expanded = (0, DataBuilderDocument_1.expandFormDocument)(schemaFields, element);
                    element = expanded.document;
                    legacyKeys = expanded.legacyKeys;
                }
            }
            const tracked = ModelPersistence_1.ModelPersistence.observes(type.model);
            // Structured expansion already cloned the raw record before applying submitted fields.
            const beforePersistence = !updateId ? null : tracked ? yield ModelPersistence_1.ModelPersistence.load(type.model, updateId)
                : structured ? rawElement : ModelPersistence_1.ModelPersistence.snapshot(rawElement);
            element = yield this.applyFields(schemaFields, element, req.body.data, req.body.payload, undefined, structured, req);
            if (!element.__builder) {
                element.__builder = {};
            }
            element.__builder.version = type.schema.version;
            element.__builder.collection = type.schema.collection;
            element.__builder.updated_at = new Date();
            const revision = this.guarded(req) || element.__builder.revision ? (0, crypto_1.randomUUID)() : undefined;
            if (revision)
                element.__builder.revision = revision;
            req.dataBuilderSaveHandlerSupported = true;
            if (typeof type.schema.beforeSave === "function") {
                yield type.schema.beforeSave(element, req);
            }
            let changedId = null;
            let writeStatus;
            const persist = (persistence) => __awaiter(this, void 0, void 0, function* () {
                var _c;
                const adapter = this.guarded(req) ? (_c = type.schema.revisionAdapter) === null || _c === void 0 ? void 0 : _c.save : undefined;
                if (revision)
                    element.__builder.revision = revision;
                const handled = adapter ? yield adapter(element, req, {
                    filter: guard ? { $and: [Object.assign(Object.assign({}, persistence.conditions), { [type.schema.primaryKey || "_id"]: updateId }), guard] } : null,
                    revision: revision, expectedRevision: guard ? req.body.__builder_revision : undefined,
                }) : type.schema.saveHandler ? yield type.schema.saveHandler(element, req) : null;
                if (adapter && !handled)
                    throw new DataBuilderCollaboration_1.DataBuilderConflict();
                if (handled) {
                    if (!handled.id)
                        throw new Error("DataBuilder saveHandler did not return an ID.");
                    changedId = handled.id;
                    element[type.schema.primaryKey || "_id"] = changedId;
                }
                else if (updateId) {
                    delete element[type.schema.primaryKey ? type.schema.primaryKey : "_id"];
                    const filter = Object.assign(Object.assign({}, persistence.conditions), { [this.guarded(req) ? type.schema.primaryKey || "_id" : "_id"]: type.schema.primaryKeyPlain
                            ? updateId.toString() : yield this.objectId(updateId) });
                    const status = yield db.collection(collection).updateOne(guard ? { $and: [filter, guard] } : filter, (0, DataBuilderDocument_1.formDocumentUpdate)(element, legacyKeys), legacyKeys.length ? { ignoreUndefined: true } : undefined);
                    if (guard && !(status === null || status === void 0 ? void 0 : status.matchedCount))
                        throw new DataBuilderCollaboration_1.DataBuilderConflict();
                    writeStatus = status;
                    if (tracked && !(status === null || status === void 0 ? void 0 : status.matchedCount))
                        throw Object.assign(new Error("Datensatz wurde zwischenzeitlich geändert."), { status: 409 });
                    if (status && status.matchedCount) {
                        changedId = updateId;
                        element[type.schema.primaryKey ? type.schema.primaryKey : "_id"] = type.schema.primaryKeyPlain
                            ? changedId.toString()
                            : changedId;
                    }
                }
                else {
                    const status = yield db
                        .collection(collection)
                        .insertOne(Object.assign(Object.assign({}, element), { [type.schema.primaryKey ? type.schema.primaryKey : "_id"]: undefined }));
                    if (status && status.insertedId) {
                        changedId = status.insertedId;
                        element[type.schema.primaryKey ? type.schema.primaryKey : "_id"] = type.schema.primaryKeyPlain
                            ? changedId.toString()
                            : changedId;
                    }
                }
            });
            const activity = this.activity(type, req, db, "save", () => changedId !== null && changedId !== void 0 ? changedId : updateId, updateId ? beforePersistence : null);
            if (guard)
                activity.revision = revision;
            activity.result = () => writeStatus;
            activity.values = () => writeStatus && !legacyKeys.length ? element : undefined;
            if (tracked) {
                yield ModelPersistence_1.ModelPersistence.run({
                    activity,
                    model: type.model, action: "save", before: updateId ? beforePersistence : null,
                    after: element, request: req, reason: "databuilder",
                    validate: () => __awaiter(this, void 0, void 0, function* () {
                        const checked = yield this.validateFields(db, type, schemaFields, Object.assign(Object.assign({}, req), { body: Object.assign(Object.assign({}, req.body), { data: element }) }), undefined, undefined, structured);
                        if (Object.keys(checked || {}).length)
                            throw Object.assign(new Error("Validierung fehlgeschlagen."), { errors: checked, status: 422 });
                    }),
                }, persist);
            }
            else
                yield DataActivity_1.DataActivity.track(activity, () => persist({ conditions: {} }));
            if (typeof type.schema.afterSave === "function") {
                yield type.schema.afterSave(element, req);
            }
            let redirect = undefined;
            const forms = typeof type.forms === "function" ? yield type.forms(req) : type.forms;
            if (forms && forms.main && forms.main.onSaveRedirect && typeof forms.main.onSaveRedirect === "function") {
                redirect = yield forms.main.onSaveRedirect(element, req);
            }
            return Object.assign(Object.assign({ status: "success" }, (this.guarded(req) ? { revision } : {})), { data: {
                    _id: changedId,
                    redirect: redirect,
                } });
        });
    }
    delete(db, req) {
        return __awaiter(this, void 0, void 0, function* () {
            return DataActivity_1.DataActivity.withRequest(req, () => {
                var _a;
                return DataActivity_1.DataActivity.withContext({ source: {
                        type: "databuilder", name: typeof ((_a = req === null || req === void 0 ? void 0 : req.body) === null || _a === void 0 ? void 0 : _a.__builder_type) === "string" ? req.body.__builder_type : undefined,
                    } }, () => this.deleteScoped(db, req));
            });
        });
    }
    deleteScoped(db, req) {
        return __awaiter(this, void 0, void 0, function* () {
            if (!req || !req.body || typeof req.body !== "object" || !req.body.__builder_id || req.body.__builder_id.toString().trim() === "") {
                throw new Error("Missing id ...");
            }
            if (typeof req.body.data !== "object") {
                throw new Error("Missing id ...");
            }
            const { type } = yield this.resolveType(req);
            if (!type || !type.schema || !type.schema.fields) {
                throw new Error("Missing schema fields ...");
            }
            const canDelete = typeof type.schema.canDelete === "function" ? yield type.schema.canDelete(req) : true;
            if (!canDelete) {
                throw new Error("Cannot delete entry ...");
            }
            const collection = type.schema && type.schema.collection ? type.schema.collection : undefined;
            if (!collection || collection.trim() === "") {
                throw new Error("Missing collection ...");
            }
            if (req.body.__builder_id === "new")
                throw new Error("Cannot delete a new object ...");
            const { element, transformed } = yield this.loadElement(db, type, req);
            const primaryKey = this.guarded(req) ? type.schema.primaryKey || "_id" : "_id";
            if (!element || !element[primaryKey]) {
                throw new Error("Element '" + req.body.__builder_id + "' not found ...");
            }
            const guard = this.guarded(req) ? (0, DataBuilderCollaboration_1.revisionCondition)(element, req) : undefined;
            const activity = this.activity(type, req, db, "delete", () => element[type.schema.primaryKey || "_id"], transformed ? undefined : ModelPersistence_1.ModelPersistence.snapshot(element));
            if (typeof type.schema.beforeDelete === "function") {
                yield type.schema.beforeDelete(element, req);
            }
            let writeStatus;
            activity.result = () => writeStatus;
            const remove = (context) => __awaiter(this, void 0, void 0, function* () {
                var _a;
                const identity = Object.assign(Object.assign({}, context.conditions), { [primaryKey]: element[primaryKey] });
                const filter = guard ? { $and: [identity, guard] } : identity;
                if (guard && ((_a = type.schema.revisionAdapter) === null || _a === void 0 ? void 0 : _a.delete)) {
                    const removed = yield type.schema.revisionAdapter.delete(element, req, { filter, expectedRevision: req.body.__builder_revision });
                    if (!removed)
                        throw new DataBuilderCollaboration_1.DataBuilderConflict();
                }
                else if (typeof type.schema.deleteHandler === "function")
                    yield type.schema.deleteHandler(element, req);
                else {
                    const result = yield db.collection(collection).deleteOne(filter);
                    if (guard && !result.deletedCount)
                        throw new DataBuilderCollaboration_1.DataBuilderConflict();
                    writeStatus = result;
                    if (ModelPersistence_1.ModelPersistence.observes(type.model) && !result.deletedCount)
                        throw Object.assign(new Error("Datensatz wurde zwischenzeitlich geändert."), { status: 409 });
                }
            });
            if (ModelPersistence_1.ModelPersistence.observes(type.model)) {
                yield ModelPersistence_1.ModelPersistence.run({ model: type.model, action: "delete", before: element, after: null, request: req, reason: "databuilder", activity }, remove);
            }
            else
                yield DataActivity_1.DataActivity.track(activity, () => remove({ conditions: {} }));
            if (typeof type.schema.afterDelete === "function") {
                yield type.schema.afterDelete(element, req);
            }
            let redirect = undefined;
            const forms = typeof type.forms === "function" ? yield type.forms(req) : type.forms;
            if (forms && forms.main && forms.main.onDeleteRedirect && typeof forms.main.onDeleteRedirect === "function") {
                redirect = yield forms.main.onDeleteRedirect(element, req);
            }
            else if (forms && forms.main && forms.main.onSaveRedirect && typeof forms.main.onSaveRedirect === "function") {
                redirect = yield forms.main.onSaveRedirect(element, req);
            }
            return {
                status: "success",
                data: {
                    _id: element[primaryKey],
                    redirect: redirect,
                },
            };
        });
    }
    details(db, req) {
        return __awaiter(this, void 0, void 0, function* () {
            if (!req.body.__builder_id || req.body.__builder_id.toString().trim() === "") {
                throw new Error("Missing id ...");
            }
            const { type, structured } = yield this.resolveType(req);
            if (!type || !type.schema || !type.schema.fields) {
                throw new Error("Missing schema fields ...");
            }
            const collection = type.schema && type.schema.collection ? type.schema.collection : undefined;
            if (!collection)
                throw new Error("Missing schema collection ...");
            const { element } = yield this.loadElement(db, type, req);
            return Object.assign(Object.assign({ status: "success" }, (this.guarded(req) ? { revision: (0, DataBuilderCollaboration_1.recordRevision)(element) } : {})), { data: structured || this.guarded(req)
                    ? Object.assign(Object.assign({}, (0, formScope_1.projectFormData)(type.schema.fields, (0, DataBuilderDocument_1.expandFormDocument)(type.schema.fields, element).document)), { [type.schema.primaryKey || "_id"]: element[type.schema.primaryKey || "_id"] }) : element });
        });
    }
    detailsNewData(db, req) {
        return __awaiter(this, void 0, void 0, function* () {
            const { type, structured } = yield this.resolveType(req);
            if (!type || !type.schema || !type.schema.fields) {
                throw new Error("Missing schema fields ...");
            }
            if (!type.schema || !type.schema.newDataHandler || typeof type.schema.newDataHandler !== "function") {
                throw new Error("Missing newDataHandler-Function ...");
            }
            let data = null;
            try {
                data = yield type.schema.newDataHandler(req);
            }
            catch (e) {
                console.error(e);
            }
            if (data === null || data === undefined) {
                return { status: "error", message: "Unexpected error generating the forms 'new-data' ..." };
            }
            return {
                status: "success",
                data: structured || this.guarded(req) ? (0, formScope_1.projectFormData)(type.schema.fields, data) : data,
            };
        });
    }
    apiAutoComplete(req) {
        return __awaiter(this, void 0, void 0, function* () {
            const { type } = yield this.resolveType(req);
            const field = req.body.__builder_field ? yield this.getField(req, type, req.body.__builder_field) : null;
            if (!field) {
                throw new Error("Invalid autocomplete field ...");
            }
            const fieldType = this.getFieldTypeInstance(field.type);
            if (!fieldType || !fieldType.key || fieldType.type !== "api-autocomplete" || !fieldType.onSearch) {
                throw new Error("Invalid autocomplete field type '" + field.type + "' ...");
            }
            req.body.payload = Object.assign(Object.assign({}, req.body.payload), field.payload);
            req.field = field;
            return {
                status: "success",
                data: yield fieldType.onSearch(req.body.query, req),
            };
        });
    }
}
exports.DataBuilder = DataBuilder;
