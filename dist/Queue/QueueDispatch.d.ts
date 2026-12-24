import type { DocumentCollection } from "../Database/DatabaseAdapter";
import { QueueDeduplication } from "./QueuePolicy";
/** The sparse unique waiting key arbitrates competing producers. The revision
 * check prevents a replacement from modifying a job already taken by a worker. */
export declare function dispatchGrouped(jobs: DocumentCollection, job: any, rule: QueueDeduplication): Promise<any>;
/** No extra query on the legacy path. For opt-in coordination, selecting a
 * candidate is advisory. Only the conditional update acquires the key and slot. */
export declare function claimJob(jobs: DocumentCollection, filter: any, fields: any, coordinated: boolean, leaseSeconds?: number): Promise<any>;
