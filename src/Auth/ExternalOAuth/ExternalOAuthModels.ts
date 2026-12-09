import { DBConnection } from "../../Database/DBConnection";
import { Model } from "../../Database/Model";

export class ExternalOAuthConnection extends Model {
    __table = "external_oauth_connections";
    __hidden = ["secret"];

    static async put(filter: Record<string, unknown>, update: Record<string, unknown>, upsert = false) {
        const model = new this();
        const table = (await DBConnection.getDocumentStore(model.__connection)).collection(model.__table);
        return table.findOneAndUpdate(filter, update, { upsert, returnDocument: "after" });
    }
}
