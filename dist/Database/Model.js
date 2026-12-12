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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.Model = exports.hasManyArray = exports.hasMany = exports.hasOne = void 0;
const DataActivity_1 = require("../DataActivity/DataActivity");
const set_1 = __importDefault(require("lodash/set"));
const ModelPersistence_1 = require("./ModelPersistence");
const DBConnection_1 = require("./DBConnection");
const QueryBuilder_1 = require("./QueryBuilder");
function hasOne(modelGetter, foreignKey, localKey, queryFunction) {
    return function (target, propertyKey, v2) {
        Object.defineProperty(target, propertyKey, {
            value: function (options) {
                var _a;
                return __awaiter(this, void 0, void 0, function* () {
                    if (!(options === null || options === void 0 ? void 0 : options.query) && !(options === null || options === void 0 ? void 0 : options.force) && ((_a = this.__dependencies) === null || _a === void 0 ? void 0 : _a[propertyKey]) !== undefined) {
                        return this.__dependencies[propertyKey];
                    }
                    const model = modelGetter();
                    if (!model) {
                        throw new Error(`Model for foreignKey "${foreignKey}" konnte nicht aufgelöst werden.`);
                    }
                    if (!this.__dependencies) {
                        this.__dependencies = {};
                    }
                    const query = this.buildRelationship(model, localKey !== null && localKey !== void 0 ? localKey : "_id", foreignKey);
                    if (queryFunction && typeof queryFunction === "function") {
                        queryFunction(query);
                    }
                    if (options && options.query) {
                        return query;
                    }
                    this.__dependencies[propertyKey] = yield query.first();
                    return this.__dependencies[propertyKey];
                });
            },
            writable: false,
            configurable: true,
        });
    };
}
exports.hasOne = hasOne;
function hasMany(modelGetter, foreignKey, localKey, queryFunction) {
    return function (target, propertyKey) {
        Object.defineProperty(target, propertyKey, {
            value: function (options) {
                var _a;
                return __awaiter(this, void 0, void 0, function* () {
                    if (!(options === null || options === void 0 ? void 0 : options.query) && !(options === null || options === void 0 ? void 0 : options.force) && ((_a = this.__dependencies) === null || _a === void 0 ? void 0 : _a[propertyKey]) !== undefined) {
                        return this.__dependencies[propertyKey];
                    }
                    const model = modelGetter();
                    if (!model) {
                        throw new Error(`Model for foreignKey "${foreignKey}" konnte nicht aufgelöst werden.`);
                    }
                    if (!this.__dependencies) {
                        this.__dependencies = {};
                    }
                    const query = this.buildRelationship(model, foreignKey, localKey);
                    if (queryFunction && typeof queryFunction === "function") {
                        queryFunction(query);
                    }
                    if (options && options.query) {
                        return query;
                    }
                    this.__dependencies[propertyKey] = yield query.get();
                    return this.__dependencies[propertyKey];
                });
            },
            writable: false,
            configurable: true,
        });
    };
}
exports.hasMany = hasMany;
function hasManyArray(modelGetter, localArrayKey, foreignKey, queryFunction) {
    return function (target, propertyKey) {
        Object.defineProperty(target, propertyKey, {
            value: function (options) {
                var _a;
                return __awaiter(this, void 0, void 0, function* () {
                    if (!(options === null || options === void 0 ? void 0 : options.query) && !(options === null || options === void 0 ? void 0 : options.force) && ((_a = this.__dependencies) === null || _a === void 0 ? void 0 : _a[propertyKey]) !== undefined) {
                        return this.__dependencies[propertyKey];
                    }
                    const model = modelGetter();
                    if (!model) {
                        throw new Error(`Model for foreignKey "${foreignKey}" konnte nicht aufgelöst werden.`);
                    }
                    if (!this.__dependencies) {
                        this.__dependencies = {};
                    }
                    const query = this.buildArrayRelationship(model, localArrayKey, foreignKey);
                    if (queryFunction && typeof queryFunction === "function") {
                        queryFunction(query);
                    }
                    if (options && options.query) {
                        return query;
                    }
                    this.__dependencies[propertyKey] = yield query.get();
                    return this.__dependencies[propertyKey];
                });
            },
            writable: false,
            configurable: true,
        });
    };
}
exports.hasManyArray = hasManyArray;
function hasPrimaryKey(value) {
    return value === 0 || Boolean(value);
}
class Model {
    constructor() {
        this.__primaryKey = "_id";
        this.__table = "";
        this.__connection = undefined;
        this.__hidden = [];
        this.__dependencies = {};
        this.__unmapped = [];
        this.__unmappedSystem = [
            "__primaryKey",
            "__table",
            "__connection",
            "__unmapped",
            "__unmappedSystem",
            "__is_deleted",
            "__hidden",
            "__dependencies",
            "__dataActivity",
            "__ai",
        ];
    }
    static objectId(val, options) {
        return __awaiter(this, void 0, void 0, function* () {
            const model = new this();
            return yield DBConnection_1.DBConnection.objectId(val, model.__connection, options);
        });
    }
    objectId(val, options) {
        return __awaiter(this, void 0, void 0, function* () {
            return yield DBConnection_1.DBConnection.objectId(val, this.__connection, options);
        });
    }
    /** Atomically claim or update one matching record through the selected document driver.
     * Filter and update use the document adapter's native operators. Returns the updated model.
     * Like update(), this low-level operation does not invoke schema form hooks.
     */
    static findOneAndUpdate(filter, update) {
        return __awaiter(this, void 0, void 0, function* () {
            const model = new this();
            const store = yield DBConnection_1.DBConnection.getDocumentStore(model.__connection);
            const record = yield DataActivity_1.DataActivity.operation({ model, action: "save" }, "findOneAndUpdate", filter, update, () => store.collection(model.__table).findOneAndUpdate(filter, update, { returnDocument: "after" }));
            return record ? DBConnection_1.DBConnection.mapDataToModel(this, record) : null;
        });
    }
    /** Conditionally update matching documents without read-modify-save races or form hooks. */
    static updateManyWhere(filter, update, options) {
        return __awaiter(this, void 0, void 0, function* () {
            const model = new this();
            const store = yield DBConnection_1.DBConnection.getDocumentStore(model.__connection);
            return DataActivity_1.DataActivity.operation({ model, action: "save" }, "updateManyWhere", filter, update, () => store.collection(model.__table).updateMany(filter, update, options));
        });
    }
    /**
     * Creates a new query-builder object and adds a where-clause
     * @param column
     * @param operator
     * @param value
     * @returns QueryBulder
     */
    static where(column, operator, value, collection) {
        const model = collection ? null : new this();
        const queryBuilder = new QueryBuilder_1.QueryBuilder();
        queryBuilder.setModelMapping(this);
        if (model) {
            queryBuilder.table(model.__table);
        }
        else if (collection) {
            queryBuilder.table(collection);
        }
        queryBuilder.where(column, operator, value);
        return queryBuilder;
    }
    /**
     * Creates a new query-builder object and adds a orderBy-clause
     * @param column
     * @param sort
     * @returns QueryBulder
     */
    static orderBy(column, sort, collection) {
        const model = collection ? null : new this();
        const queryBuilder = new QueryBuilder_1.QueryBuilder();
        queryBuilder.setModelMapping(this);
        if (model) {
            queryBuilder.table(model.__table);
        }
        else if (collection) {
            queryBuilder.table(collection);
        }
        queryBuilder.orderBy(column, sort);
        return queryBuilder;
    }
    /**
     * Creates a new query-builder object and executes first()
     * @param options?
     * @returns QueryBulder
     */
    static first(options, collection) {
        return __awaiter(this, void 0, void 0, function* () {
            const model = collection ? null : new this();
            const queryBuilder = new QueryBuilder_1.QueryBuilder();
            queryBuilder.setModelMapping(this);
            if (model) {
                queryBuilder.table(model.__table);
            }
            else if (collection) {
                queryBuilder.table(collection);
            }
            return yield queryBuilder.first(options);
        });
    }
    /**
     * Creates a new query-builder object and executes get()
     * @param options?
     * @returns QueryBulder
     */
    static get(options, collection) {
        return __awaiter(this, void 0, void 0, function* () {
            const model = collection ? null : new this();
            const queryBuilder = new QueryBuilder_1.QueryBuilder();
            queryBuilder.setModelMapping(this);
            if (model) {
                queryBuilder.table(model.__table);
            }
            else if (collection) {
                queryBuilder.table(collection);
            }
            return yield queryBuilder.get(options);
        });
    }
    /**
     * Creates a new query-builder object and executes paginate()
     * @param count
     * @param options?
     * @returns QueryBulder
     */
    static paginate(count, options, collection) {
        return __awaiter(this, void 0, void 0, function* () {
            const model = collection ? null : new this();
            const queryBuilder = new QueryBuilder_1.QueryBuilder();
            queryBuilder.setModelMapping(this);
            if (model) {
                queryBuilder.table(model.__table);
            }
            else if (collection) {
                queryBuilder.table(collection);
            }
            return yield queryBuilder.paginate(count, options);
        });
    }
    /**
     * Executes a database-aggregation (mostly used by no-sql connections)
     * @param aggregation
     * @returns any
     */
    static aggregate(aggregation, options, collection) {
        return __awaiter(this, void 0, void 0, function* () {
            const model = new this();
            return yield DBConnection_1.DBConnection.execute({
                type: "aggregation",
                table: collection ? collection : model ? model.__table : undefined,
                aggregation: aggregation,
            }, model.__connection, options);
        });
    }
    buildRelationship(model, foreignKey, localKey) {
        return model.where(foreignKey, "=", this[localKey !== null && localKey !== void 0 ? localKey : "_id"]);
    }
    buildArrayRelationship(model, localArrayKey, foreignKey) {
        return model.where(foreignKey !== null && foreignKey !== void 0 ? foreignKey : "_id", "=", {
            $in: this[localArrayKey] && Array.isArray(this[localArrayKey]) ? this[localArrayKey] : [],
        });
    }
    /**
     * Returns the model-data without system- and unmapped-fields (new js-object)
     * @returns object
     */
    getModelData() {
        const out = {};
        for (let i in this) {
            if (!this.__unmapped.includes(i) && !this.__unmappedSystem.includes(i)) {
                out[i] = this[i];
            }
        }
        return out;
    }
    /**
     * Returns the model-data without system-, unmapped- and hidden-fields (new js-object)
     * @returns object
     */
    toArray() {
        const out = {};
        for (let i in this) {
            if (!this.__unmapped.includes(i) && !this.__unmappedSystem.includes(i) && !this.__hidden.includes(i)) {
                out[i] = this[i];
            }
        }
        return out;
    }
    /**
     * Saves the object in the database
     * @returns Model
     */
    save() {
        var _a;
        return __awaiter(this, void 0, void 0, function* () {
            if (ModelPersistence_1.ModelPersistence.observes(this.constructor)) {
                const before = yield ModelPersistence_1.ModelPersistence.load(this.constructor, this[this.__primaryKey]);
                const own = this.getModelData();
                const parent = ModelPersistence_1.ModelPersistence.current();
                const nested = (parent === null || parent === void 0 ? void 0 : parent.phase) === "write" && parent.model === this.constructor && String((_a = parent.after) === null || _a === void 0 ? void 0 : _a[this.__primaryKey]) === String(this[this.__primaryKey]);
                if (!nested && before && own.__referenceRevision && own.__referenceRevision !== before.__referenceRevision) {
                    throw Object.assign(new Error("Datensatz wurde zwischenzeitlich geändert."), { status: 409, statusCode: 409 });
                }
                const after = Object.assign(Object.assign({}, ModelPersistence_1.ModelPersistence.snapshot(before || {})), own);
                return ModelPersistence_1.ModelPersistence.run({ model: this.constructor, action: "save", before, after }, (context) => __awaiter(this, void 0, void 0, function* () {
                    const db = yield DBConnection_1.DBConnection.getDocumentStore(this.__connection);
                    let result;
                    if (before) {
                        result = yield db.collection(this.__table).updateOne(Object.assign({ [this.__primaryKey]: before[this.__primaryKey] }, context.conditions), { $set: context.after });
                        if (!result.matchedCount)
                            throw Object.assign(new Error("Datensatz wurde zwischenzeitlich geändert."), { status: 409 });
                    }
                    else {
                        result = yield db.collection(this.__table).insertOne(context.after);
                        context.after[this.__primaryKey] = result.insertedId;
                    }
                    Object.assign(this, context.after);
                    return this;
                }));
            }
            let status = null;
            yield DataActivity_1.DataActivity.track({ model: this, action: "save",
                id: () => { var _a; return (_a = this[this.__primaryKey]) !== null && _a !== void 0 ? _a : status === null || status === void 0 ? void 0 : status.insertedId; }, result: () => status,
                values: () => this.getModelData() }, () => __awaiter(this, void 0, void 0, function* () {
                if (hasPrimaryKey(this[this.__primaryKey])) {
                    // Update
                    status = yield DBConnection_1.DBConnection.execute({
                        type: "updateOne",
                        table: this.__table,
                        primaryKey: this.__primaryKey,
                        filter: { [this.__primaryKey]: this[this.__primaryKey] },
                        data: this.getModelData(),
                    }, this.__connection);
                }
                else {
                    // Insert
                    status = yield DBConnection_1.DBConnection.execute({
                        type: "insertOne",
                        table: this.__table,
                        primaryKey: this.__primaryKey,
                        data: this.getModelData(),
                    }, this.__connection);
                }
            }));
            // Keep driver mapping outside the committed write boundary.
            const driver = yield DBConnection_1.DBConnection.getDriver(this.__connection);
            return driver.onModelSave(this, status);
        });
    }
    /**
     * Update model-data
     * @returns Model
     */
    update(updateData) {
        return __awaiter(this, void 0, void 0, function* () {
            if (ModelPersistence_1.ModelPersistence.observes(this.constructor)) {
                const before = yield ModelPersistence_1.ModelPersistence.load(this.constructor, this[this.__primaryKey]);
                if (!before)
                    throw new Error("Datensatz nicht gefunden.");
                const after = ModelPersistence_1.ModelPersistence.snapshot(before);
                for (const [key, value] of Object.entries(updateData))
                    (0, set_1.default)(after, key, value);
                yield ModelPersistence_1.ModelPersistence.run({ model: this.constructor, action: "save", before, after }, (context) => __awaiter(this, void 0, void 0, function* () {
                    const db = yield DBConnection_1.DBConnection.getDocumentStore(this.__connection);
                    const result = yield db.collection(this.__table).updateOne(Object.assign({ [this.__primaryKey]: before[this.__primaryKey] }, context.conditions), { $set: context.after });
                    if (!result.matchedCount)
                        throw Object.assign(new Error("Datensatz wurde zwischenzeitlich geändert."), { status: 409 });
                }));
                return;
            }
            if (!hasPrimaryKey(this[this.__primaryKey])) {
                throw new Error("Missing primary-key-value for update ...");
            }
            let status;
            yield DataActivity_1.DataActivity.track({ model: this, action: "save", values: () => updateData, result: () => status }, () => __awaiter(this, void 0, void 0, function* () {
                status = yield DBConnection_1.DBConnection.execute({
                    type: "updateOne",
                    table: this.__table,
                    primaryKey: this.__primaryKey,
                    filter: { [this.__primaryKey]: this[this.__primaryKey] },
                    data: updateData,
                }, this.__connection);
            }));
        });
    }
    /**
     * Deletes the object from the database
     * @returns boolean
     */
    delete() {
        return __awaiter(this, void 0, void 0, function* () {
            if (ModelPersistence_1.ModelPersistence.observes(this.constructor)) {
                const before = yield ModelPersistence_1.ModelPersistence.load(this.constructor, this[this.__primaryKey]);
                if (!before)
                    return false;
                yield ModelPersistence_1.ModelPersistence.run({ model: this.constructor, action: "delete", before, after: null }, (context) => __awaiter(this, void 0, void 0, function* () {
                    const db = yield DBConnection_1.DBConnection.getDocumentStore(this.__connection);
                    const result = yield db.collection(this.__table).deleteOne(Object.assign({ [this.__primaryKey]: before[this.__primaryKey] }, context.conditions));
                    if (!result.deletedCount)
                        throw Object.assign(new Error("Datensatz wurde zwischenzeitlich geändert."), { status: 409 });
                }));
                this.__is_deleted = true;
                return true;
            }
            if (!hasPrimaryKey(this[this.__primaryKey])) {
                return false;
            }
            return DataActivity_1.DataActivity.track({ model: this, action: "delete" }, () => __awaiter(this, void 0, void 0, function* () {
                const queryBuilder = new QueryBuilder_1.QueryBuilder();
                queryBuilder.setModelMapping(this);
                queryBuilder.table(this.__table);
                queryBuilder.where(this.__primaryKey, "=", this[this.__primaryKey]);
                yield queryBuilder.delete({ mode: "deleteOne" });
                this.__is_deleted = true;
                return true;
            }));
        });
    }
}
exports.Model = Model;
