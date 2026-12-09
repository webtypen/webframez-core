import { Model } from "../../Database/Model";
export declare class ExternalOAuthConnection extends Model {
    __table: string;
    __hidden: string[];
    static put(filter: Record<string, unknown>, update: Record<string, unknown>, upsert?: boolean): Promise<any>;
}
