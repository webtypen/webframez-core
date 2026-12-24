const { MongoClient } = require("mongodb");
const { BaseQueueJob, Config, DBConnection } = require("../dist");
const { QueueWorkerCommand } = require("../dist/Commands/QueueWorkerCommand");

async function run() {
    const [url, dbName, name] = process.argv.slice(2);
    if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/$/.test(url) || !/^wfz_managed_[a-f0-9]+$/.test(dbName)
        || !["CrashScan", "CrashMail"].includes(name)) throw Error("Isolated queue test database required");
    const client = await new MongoClient(url, { dbName }).connect();
    DBConnection.getConnection = async () => ({ client });
    DBConnection.documentStore = () => client.db();
    Config.configs = { queue: { jobs: { [name]: { recovery: name === "CrashScan" ? "retry" : "manual", concurrency: 1 } } } };
    const worker = new QueueWorkerCommand();
    worker.workerKey = "managed";
    worker.workerConfig = { jobclasses: [name] };
    worker.updateWorkerStatus = worker.log = () => {};
    worker.checkStop = () => false;
    worker.runAutomation = async () => {};
    worker.jobTypes[name] = class extends BaseQueueJob {
        async handle(job) {
            await client.db().collection("effects").insertOne({ jobId: job._id });
            // Die after a durable effect but before returning to the queue.
            process.exit(71);
        }
    };
    await worker.run();
}

run().catch(error => { console.error(error); process.exit(1); });
