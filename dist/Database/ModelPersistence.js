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
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || function (mod) {
    if (mod && mod.__esModule) return mod;
    var result = {};
    if (mod != null) for (var k in mod) if (k !== "default" && Object.prototype.hasOwnProperty.call(mod, k)) __createBinding(result, mod, k);
    __setModuleDefault(result, mod);
    return result;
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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ModelPersistence = void 0;
const DataActivity_1 = require("../DataActivity/DataActivity");
const async_hooks_1 = require("async_hooks");
const crypto_1 = require("crypto");
const cloneDeep_1 = __importDefault(require("lodash/cloneDeep"));
const DBConnection_1 = require("./DBConnection");
/** Optional, awaited domain hooks. Validation failures propagate to the caller. */
class ModelPersistence {
    static observe(observer) {
        this.observers.add(observer);
        return () => this.observers.delete(observer);
    }
    static observes(model) {
        return !!model && [...this.observers].some(observer => observer.matches(model));
    }
    static current() {
        return this.scope.getStore();
    }
    static snapshot(value) {
        return (0, cloneDeep_1.default)(value);
    }
    static load(model, id) {
        return __awaiter(this, void 0, void 0, function* () {
            if (id == null)
                return null;
            const instance = new model();
            const db = yield DBConnection_1.DBConnection.getDocumentStore(instance.__connection);
            const adapter = DBConnection_1.DBConnection.getIdAdapter(instance.__connection);
            return db.collection(instance.__table).findOne({ [instance.__primaryKey || "_id"]: { $in: [id, String(id), adapter.normalize(id)] } });
        });
    }
    /** Validate a final stored document without executing save hooks or writing data. */
    static registerValidation(model, validate) {
        this.validators.set(model, validate);
    }
    static validate(context) {
        var _a;
        return __awaiter(this, void 0, void 0, function* () {
            if (context.validate)
                return context.validate();
            if (context.action === "delete" || !context.after)
                return;
            const registered = this.validators.get(context.model);
            if (registered)
                return registered(context);
            const { DataBuilder } = yield Promise.resolve().then(() => __importStar(require("../DataBuilder/DataBuilder")));
            const instance = new context.model();
            const builder = new DataBuilder(instance.__connection).registerModelType(instance.__table, context.model);
            const type = builder.getType(instance.__table);
            if (!type)
                return;
            return (_a = this.validators.get(context.model)) === null || _a === void 0 ? void 0 : _a(context);
        });
    }
    static run(input, write) {
        var _a, _b, _c, _d, _e, _f, _g, _h, _j;
        return __awaiter(this, void 0, void 0, function* () {
            const parent = this.current();
            const primaryKey = new input.model().__primaryKey || "_id";
            const sameRecord = (parent === null || parent === void 0 ? void 0 : parent.model) === input.model &&
                String((_d = (_b = (_a = parent.after) === null || _a === void 0 ? void 0 : _a[primaryKey]) !== null && _b !== void 0 ? _b : (_c = parent.before) === null || _c === void 0 ? void 0 : _c[primaryKey]) !== null && _d !== void 0 ? _d : "") ===
                    String((_h = (_f = (_e = input.after) === null || _e === void 0 ? void 0 : _e[primaryKey]) !== null && _f !== void 0 ? _f : (_g = input.before) === null || _g === void 0 ? void 0 : _g[primaryKey]) !== null && _h !== void 0 ? _h : "");
            if (parent && parent.phase === "write" && sameRecord && parent.action === input.action) {
                if (input.after && parent.after)
                    Object.assign(input.after, parent.after);
                return write(parent);
            }
            const context = Object.assign(Object.assign({}, input), { request: (_j = input.request) !== null && _j !== void 0 ? _j : parent === null || parent === void 0 ? void 0 : parent.request, parent, phase: "prepare", operationId: input.operationId || (0, crypto_1.randomUUID)(), conditions: {}, state: new Map() });
            const observers = [...this.observers].filter(observer => observer.matches(input.model));
            return this.scope.run(context, () => __awaiter(this, void 0, void 0, function* () {
                var _k, _l;
                const started = [];
                let persisted = false;
                try {
                    for (const observer of observers) {
                        started.push(observer);
                        yield observer.prepare(context);
                    }
                    yield this.validate(context);
                    context.phase = "write";
                    const result = yield DataActivity_1.DataActivity.track(context.activity ? Object.assign(Object.assign({}, context.activity), { operationId: context.activity.operationId || context.operationId }) : {
                        model: input.model, action: input.action, request: context.request,
                        operationId: context.operationId, before: () => context.before, values: () => context.after,
                        id: () => { var _a, _b, _c; return (_b = (_a = context.after) === null || _a === void 0 ? void 0 : _a[primaryKey]) !== null && _b !== void 0 ? _b : (_c = context.before) === null || _c === void 0 ? void 0 : _c[primaryKey]; },
                    }, () => write(context));
                    context.phase = "committed";
                    persisted = true;
                    for (const observer of observers)
                        yield observer.committed(context);
                    return result;
                }
                catch (error) {
                    for (const observer of started)
                        yield ((_k = observer.failed) === null || _k === void 0 ? void 0 : _k.call(observer, context, error, persisted));
                    throw error;
                }
                finally {
                    for (const observer of started.reverse())
                        yield ((_l = observer.release) === null || _l === void 0 ? void 0 : _l.call(observer, context));
                }
            }));
        });
    }
}
exports.ModelPersistence = ModelPersistence;
ModelPersistence.observers = new Set();
ModelPersistence.scope = new async_hooks_1.AsyncLocalStorage();
ModelPersistence.validators = new WeakMap();
