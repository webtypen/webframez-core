const test = require("node:test");
const assert = require("node:assert/strict");
const { BaseQueueJob, Config, DBConnection, Notification, NotificationService, Queue, QueueJob, QueueJobsRegisty } = require("../dist");
const { database } = require("../test-support/auth-store.cjs");

class ExportJob extends BaseQueueJob {
    static notification = { title: "Export", detail: { variant: "files", title: "Dateien" } };

    async handle(job) {
        assert.equal(job.notification.targetModel._id, "alice");
        await this.incrementProgress(job);
        await this.setProgress(job, 2, 2, { title: "Export fertig", detail: { fields: [{ label: "Dateien", value: 2 }] } });
    }
}

test("a private queue notification follows the embedded worker and emits committed, scoped progress", async t => {
    const db = database();
    const jobs = db.collection("queue_jobs");
    const states = [];
    let entry;
    t.mock.method(Config, "get", key => key === "notifications" ? { targets: {
        user: { resolve: async ({ target_id }) => ({ _id: target_id }) },
    } } : undefined);
    t.mock.method(DBConnection, "getDocumentStore", async () => db);
    t.mock.method(DBConnection, "getIdAdapter", () => db.idAdapter);
    t.mock.method(QueueJob, "where", () => ({ orderBy: () => ({ first: async () => null }) }));
    t.mock.method(QueueJob.prototype, "save", async function () {
        if (!this._id) {
            this._id = "job";
            assert.equal(this.status, "initializing");
            return;
        }
        assert.equal(this._notification, "entry");
        await jobs.insertOne({ ...this, not_before: null });
    });
    t.mock.method(Notification.prototype, "save", async function () { this._id = "entry"; entry = this; });
    t.mock.method(Notification.prototype, "update", async function (data) {
        if (data.queue_job) assert.deepEqual(Object.keys(data).sort(), ["queue_job", "updated_at"]);
    });
    t.mock.method(Notification, "where", () => ({ first: async () => entry }));
    NotificationService.init();
    t.after(NotificationService.onChange(({ notification, target_id }) => {
        states.push([target_id, notification.changing_status, notification.queue_job.progress.current]);
    }));
    QueueJobsRegisty.registerJob(ExportJob);
    await ExportJob.createWithNotification({ secret: "private input" }, {
        target: "user", target_id: "alice", progress: { current: 0, total: 2 }, detail: { description: "Test" },
    });
    await Queue.runOnce(["ExportJob"]);
    assert.equal((await jobs.findOne({ _id: "job" })).status, "finished");
    assert.deepEqual(states, [
        ["alice", "pending", 0], ["alice", "running", 0], ["alice", "running", 1],
        ["alice", "running", 2], ["alice", "success", 2],
    ]);
    assert.ok(entry.output_channels_finished_at);
    assert.equal(JSON.stringify(entry).includes("private input"), false);
    assert.equal(entry.queue_job.detail.variant, "files");
    assert.equal(entry.queue_job.detail.description, "Test");
    assert.equal(entry.queue_job.detail.fields[0].value, 2);
    assert.equal(await NotificationService.getTypeOrFail(entry.key).getTitle(entry), "Export fertig");
    await NotificationService.setChangingStatus(entry, "error", "secret exception");
    assert.doesNotMatch(entry.changing_error, /secret/);
    await assert.rejects(new ExportJob().incrementProgress({ notification: entry }), RangeError);
    await assert.rejects(ExportJob.createWithNotification({}, { title: "  " }), /title/);
    await assert.rejects(ExportJob.createWithNotification({}, { progress: { current: 0, total: 0 } }), RangeError);
});
