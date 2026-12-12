import type { ModelAiContext } from "./ModelAiContext";
import { DataActivity } from "../DataActivity/DataActivity";
import type { DataActivitySetting } from "../DataActivity/DataActivityTypes";
import set from "lodash/set";
import { ModelPersistence } from "./ModelPersistence";
import { DBConnection } from "./DBConnection";
import { QueryBuilder } from "./QueryBuilder";

type ObjectIDType = {
    noExceptions?: Boolean;
};

export function hasOne(modelGetter: () => any, foreignKey: string, localKey?: string, queryFunction?: Function) {
    return function (target: any, propertyKey: string, v2?: any) {
        Object.defineProperty(target, propertyKey, {
            value: async function (options?: any) {
                if (!options?.query && !options?.force && this.__dependencies?.[propertyKey] !== undefined) {
                    return this.__dependencies[propertyKey];
                }

                const model = modelGetter();
                if (!model) {
                    throw new Error(`Model for foreignKey "${foreignKey}" konnte nicht aufgelöst werden.`);
                }

                if (!this.__dependencies) {
                    this.__dependencies = {};
                }

                const query = this.buildRelationship(model, localKey ?? "_id", foreignKey);
                if (queryFunction && typeof queryFunction === "function") {
                    queryFunction(query);
                }

                if (options && options.query) {
                    return query;
                }
                this.__dependencies[propertyKey] = await query.first();
                return this.__dependencies[propertyKey];
            },
            writable: false,
            configurable: true,
        });
    };
}

export function hasMany(modelGetter: () => any, foreignKey: string, localKey?: string, queryFunction?: Function) {
    return function (target: any, propertyKey: string) {
        Object.defineProperty(target, propertyKey, {
            value: async function (options?: any) {
                if (!options?.query && !options?.force && this.__dependencies?.[propertyKey] !== undefined) {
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
                this.__dependencies[propertyKey] = await query.get();
                return this.__dependencies[propertyKey];
            },
            writable: false,
            configurable: true,
        });
    };
}

export function hasManyArray(modelGetter: () => any, localArrayKey: string, foreignKey?: string, queryFunction?: Function) {
    return function (target: any, propertyKey: string) {
        Object.defineProperty(target, propertyKey, {
            value: async function (options?: any) {
                if (!options?.query && !options?.force && this.__dependencies?.[propertyKey] !== undefined) {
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
                this.__dependencies[propertyKey] = await query.get();
                return this.__dependencies[propertyKey];
            },
            writable: false,
            configurable: true,
        });
    };
}

function hasPrimaryKey(value: unknown): boolean {
    return value === 0 || Boolean(value);
}

export class Model {
    [key: string]: any | undefined; // allow-custom-properties
    __primaryKey = "_id";
    __table: string = "";
    __connection: string | undefined = undefined;
    __hidden: string[] = [];
    __dataActivity?: DataActivitySetting;
    __ai?: ModelAiContext;
    __dependencies: any = {};
    __unmapped: string[] = [];
    __unmappedSystem: string[] = [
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

    static async objectId(val?: any, options?: ObjectIDType) {
        const model = new this();
        return await DBConnection.objectId(val, model.__connection, options);
    }

    async objectId(val?: any, options?: ObjectIDType) {
        return await DBConnection.objectId(val, this.__connection, options);
    }

    /** Atomically claim or update one matching record through the selected document driver.
     * Filter and update use the document adapter's native operators. Returns the updated model.
     * Like update(), this low-level operation does not invoke schema form hooks.
     */
    static async findOneAndUpdate(filter: Record<string, any>, update: Record<string, any>) {
        const model = new this();
        const store = await DBConnection.getDocumentStore(model.__connection);
        const record = await DataActivity.operation({ model, action: "save" }, "findOneAndUpdate", filter, update,
            () => store.collection(model.__table).findOneAndUpdate(filter, update, { returnDocument: "after" }));

        return record ? DBConnection.mapDataToModel(this, record) : null;
    }

    /** Conditionally update matching documents without read-modify-save races or form hooks. */
    static async updateManyWhere(filter: Record<string, any>, update: Record<string, any>, options?: any) {
        const model = new this();
        const store = await DBConnection.getDocumentStore(model.__connection);
        return DataActivity.operation({ model, action: "save" }, "updateManyWhere", filter, update,
            () => store.collection(model.__table).updateMany(filter, update, options));
    }

    /**
     * Creates a new query-builder object and adds a where-clause
     * @param column
     * @param operator
     * @param value
     * @returns QueryBulder
     */
    static where(column: any, operator: any, value: any, collection?: string): QueryBuilder {
        const model = collection ? null : new this();
        const queryBuilder = new QueryBuilder();
        queryBuilder.setModelMapping(this);
        if (model) {
            queryBuilder.table(model.__table);
        } else if (collection) {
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
    static orderBy(column: any, sort: any, collection?: string): QueryBuilder {
        const model = collection ? null : new this();
        const queryBuilder = new QueryBuilder();
        queryBuilder.setModelMapping(this);
        if (model) {
            queryBuilder.table(model.__table);
        } else if (collection) {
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
    static async first(options?: any, collection?: string) {
        const model = collection ? null : new this();
        const queryBuilder = new QueryBuilder();
        queryBuilder.setModelMapping(this);
        if (model) {
            queryBuilder.table(model.__table);
        } else if (collection) {
            queryBuilder.table(collection);
        }

        return await queryBuilder.first(options);
    }

    /**
     * Creates a new query-builder object and executes get()
     * @param options?
     * @returns QueryBulder
     */
    static async get(options?: any, collection?: string) {
        const model = collection ? null : new this();
        const queryBuilder = new QueryBuilder();
        queryBuilder.setModelMapping(this);
        if (model) {
            queryBuilder.table(model.__table);
        } else if (collection) {
            queryBuilder.table(collection);
        }

        return await queryBuilder.get(options);
    }

    /**
     * Creates a new query-builder object and executes paginate()
     * @param count
     * @param options?
     * @returns QueryBulder
     */
    static async paginate(count: number, options?: any, collection?: string) {
        const model = collection ? null : new this();
        const queryBuilder = new QueryBuilder();
        queryBuilder.setModelMapping(this);
        if (model) {
            queryBuilder.table(model.__table);
        } else if (collection) {
            queryBuilder.table(collection);
        }

        return await queryBuilder.paginate(count, options);
    }

    /**
     * Executes a database-aggregation (mostly used by no-sql connections)
     * @param aggregation
     * @returns any
     */
    static async aggregate(aggregation: any, options?: any, collection?: string) {
        const model = new this();
        return await DBConnection.execute(
            {
                type: "aggregation",
                table: collection ? collection : model ? model.__table : undefined,
                aggregation: aggregation,
            },
            model.__connection,
            options
        );
    }

    buildRelationship(model: any, foreignKey: string, localKey?: string): any {
        return model.where(foreignKey, "=", this[localKey ?? "_id"]);
    }

    buildArrayRelationship(model: any, localArrayKey: string, foreignKey?: string): any {
        return model.where(foreignKey ?? "_id", "=", {
            $in: this[localArrayKey] && Array.isArray(this[localArrayKey]) ? this[localArrayKey] : [],
        });
    }

    /**
     * Returns the model-data without system- and unmapped-fields (new js-object)
     * @returns object
     */
    getModelData(): object {
        const out: { [key: string]: any } = {};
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
    toArray(): object {
        const out: { [key: string]: any } = {};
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
    async save() {
        if (ModelPersistence.observes(this.constructor as any)) {
            const before = await ModelPersistence.load(this.constructor as any, this[this.__primaryKey]);
            const own = this.getModelData() as any;
            const parent = ModelPersistence.current();
            const nested = parent?.phase === "write" && parent.model === this.constructor && String(parent.after?.[this.__primaryKey]) === String(this[this.__primaryKey]);
            if (!nested && before && own.__referenceRevision && own.__referenceRevision !== before.__referenceRevision) {
                throw Object.assign(new Error("Datensatz wurde zwischenzeitlich geändert."), { status: 409, statusCode: 409 });
            }
            const after = { ...ModelPersistence.snapshot(before || {}), ...own };
            return ModelPersistence.run({ model: this.constructor as any, action: "save", before, after }, async context => {
                const db = await DBConnection.getDocumentStore(this.__connection);
                let result;
                if (before) {
                    result = await db.collection(this.__table).updateOne(
                        { [this.__primaryKey]: before[this.__primaryKey], ...context.conditions }, { $set: context.after },
                    );
                    if (!result.matchedCount) throw Object.assign(new Error("Datensatz wurde zwischenzeitlich geändert."), { status: 409 });
                } else {
                    result = await db.collection(this.__table).insertOne(context.after);
                    context.after[this.__primaryKey] = result.insertedId;
                }
                Object.assign(this, context.after);
                return this;
            });
        }
        let status: any = null;
        await DataActivity.track({ model: this, action: "save",
            id: () => this[this.__primaryKey] ?? status?.insertedId, result: () => status,
            values: () => this.getModelData() }, async () => {
            if (hasPrimaryKey(this[this.__primaryKey])) {
                // Update
                status = await DBConnection.execute({
                    type: "updateOne",
                    table: this.__table,
                    primaryKey: this.__primaryKey,
                    filter: { [this.__primaryKey]: this[this.__primaryKey] },
                    data: this.getModelData(),
                }, this.__connection);
            } else {
                // Insert
                status = await DBConnection.execute({
                    type: "insertOne",
                    table: this.__table,
                    primaryKey: this.__primaryKey,
                    data: this.getModelData(),
                }, this.__connection);
            }

        });

        // Keep driver mapping outside the committed write boundary.
        const driver = await DBConnection.getDriver(this.__connection);
        return driver.onModelSave(this, status);
    }

    /**
     * Update model-data
     * @returns Model
     */
    async update(updateData: { [key: string]: any }) {
        if (ModelPersistence.observes(this.constructor as any)) {
            const before = await ModelPersistence.load(this.constructor as any, this[this.__primaryKey]);
            if (!before) throw new Error("Datensatz nicht gefunden.");
            const after = ModelPersistence.snapshot(before);
            for (const [key, value] of Object.entries(updateData)) set(after, key, value);
            await ModelPersistence.run({ model: this.constructor as any, action: "save", before, after }, async context => {
                const db = await DBConnection.getDocumentStore(this.__connection);
                const result = await db.collection(this.__table).updateOne(
                    { [this.__primaryKey]: before[this.__primaryKey], ...context.conditions }, { $set: context.after },
                );
                if (!result.matchedCount) throw Object.assign(new Error("Datensatz wurde zwischenzeitlich geändert."), { status: 409 });
            });
            return;
        }
        if (!hasPrimaryKey(this[this.__primaryKey])) {
            throw new Error("Missing primary-key-value for update ...");
        }

        let status: any;
        await DataActivity.track({ model: this, action: "save", values: () => updateData, result: () => status }, async () => {
            status = await DBConnection.execute({
                type: "updateOne",
                table: this.__table,
                primaryKey: this.__primaryKey,
                filter: { [this.__primaryKey]: this[this.__primaryKey] },
                data: updateData,
            }, this.__connection);
        });
    }

    /**
     * Deletes the object from the database
     * @returns boolean
     */
    async delete() {
        if (ModelPersistence.observes(this.constructor as any)) {
            const before = await ModelPersistence.load(this.constructor as any, this[this.__primaryKey]);
            if (!before) return false;
            await ModelPersistence.run({ model: this.constructor as any, action: "delete", before, after: null }, async context => {
                const db = await DBConnection.getDocumentStore(this.__connection);
                const result = await db.collection(this.__table).deleteOne({ [this.__primaryKey]: before[this.__primaryKey], ...context.conditions });
                if (!result.deletedCount) throw Object.assign(new Error("Datensatz wurde zwischenzeitlich geändert."), { status: 409 });
            });
            this.__is_deleted = true;
            return true;
        }
        if (!hasPrimaryKey(this[this.__primaryKey])) {
            return false;
        }

        return DataActivity.track({ model: this, action: "delete" }, async () => {
            const queryBuilder = new QueryBuilder();
            queryBuilder.setModelMapping(this);
            queryBuilder.table(this.__table);
            queryBuilder.where(this.__primaryKey, "=", this[this.__primaryKey]);
            await queryBuilder.delete({ mode: "deleteOne" });

            this.__is_deleted = true;

            return true;
        });
    }
}
