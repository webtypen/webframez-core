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
exports.ExternalOAuthConnection = void 0;
const DBConnection_1 = require("../../Database/DBConnection");
const Model_1 = require("../../Database/Model");
class ExternalOAuthConnection extends Model_1.Model {
    constructor() {
        super(...arguments);
        this.__table = "external_oauth_connections";
        this.__hidden = ["secret"];
    }
    static put(filter, update, upsert = false) {
        return __awaiter(this, void 0, void 0, function* () {
            const model = new this();
            const table = (yield DBConnection_1.DBConnection.getDocumentStore(model.__connection)).collection(model.__table);
            return table.findOneAndUpdate(filter, update, { upsert, returnDocument: "after" });
        });
    }
}
exports.ExternalOAuthConnection = ExternalOAuthConnection;
