const assert = require("node:assert/strict");
const test = require("node:test");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { BaseQueueJob, DBConnection, Queue, QueueJobsRegisty } = require("../dist");
const { ErrorHandler } = require("../dist/ErrorHandling/ErrorHandler");

function mockJobs(t, collection, Handler) {
    t.mock.method(DBConnection, "getDocumentStore", async () => ({ collection: () => collection }));
    t.mock.method(QueueJobsRegisty, "getJobOrFail", () => Handler);
}

for (const stage of ["recovery", "claim", "reservation", "policy"]) {
    test(`stopping the default worker during ${stage} leaves unstarted work pending`, async t => {
        const row = {
            _id: "job",
            jobclass: "Build",
            status: "pending",
            attempts_made: 2,
            failed_attempts: 1,
            first_started_at: new Date(),
            handoffs: [{ sequence: 1, to: null, resumed_at: null }],
        };
        const previous = structuredClone(row);
        let stopping;
        const stopAt = step => {
            if (stage === step) stopping = Queue.stop();
        };
        let handled = 0;
        let claims = 0;
        let releaseFilter;
        let token;
        class Build extends BaseQueueJob {
            async retryPolicy() {
                stopAt("policy");
            }

            async handle() {
                handled++;
            }
        }

        mockJobs(t, {
            async updateMany() {
                stopAt("recovery");
            },

            async findOneAndUpdate(filter, update) {
                claims++;
                Object.assign(row, update.$set);
                token = row.lease_token;
                stopAt("claim");
                return structuredClone(row);
            },

            async updateOne(filter, update) {
                if (update.$set.status === "pending") releaseFilter = filter;
                if (!update.$set.status) stopAt("reservation");
                Object.assign(row, update.$set);
                return { matchedCount: 1 };
            },
        }, Build);
        t.after(() => Queue.stop());
        Queue.start(["Build"], 60000);
        await nextTurn();
        assert.ok(stopping);
        await stopping;
        assert.equal(handled, 0);
        assert.equal(claims, stage === "recovery" ? 0 : 1);
        assert.equal(row.status, "pending");
        assert.equal(row.attempts_made, previous.attempts_made);
        assert.equal(row.failed_attempts, previous.failed_attempts);
        assert.deepEqual(row.first_started_at, previous.first_started_at);
        assert.deepEqual(row.handoffs, previous.handoffs);
        if (claims) {
            assert.deepEqual(releaseFilter, { _id: row._id, lease_token: token, status: "running" });
            assert.equal(row.lease_token, null);
            assert.equal(row.lease_until, null);
            assert.equal(row.worker, null);
        }
    });
}

test("the default worker cancels only its own active job and a restart gets a fresh signal", async t => {
    const signals = {};
    let finish;
    const gate = new Promise(resolve => {
        finish = resolve;
    });
    class Build extends BaseQueueJob {
        async handle(job) {
            signals[job.jobclass] = job.signal;
            await gate;
        }
    }

    mockJobs(t, {
        async updateMany() {},

        async findOneAndUpdate(filter, update) {
            const jobclass = filter.jobclass.$in[0];
            return { _id: jobclass, jobclass, ...update.$set };
        },

        async updateOne() {
            return { matchedCount: 1 };
        },
    }, Build);
    const worker = Queue.createWorker(["Pool"], { intervalMs: 60000 });
    const standalone = Queue.runOnce(["Standalone"]);
    Queue.start(["Default"], 60000);
    t.after(async () => {
        finish();
        await Promise.all([Queue.stop(), worker.stop(), standalone]);
    });
    await nextTurn();
    let stopped = false;
    const stopping = Queue.stop().then(() => {
        stopped = true;
    });
    Queue.start(["Restart"], 60000);
    await nextTurn();
    assert.equal(stopped, false);
    assert.equal(signals.Default.aborted, true);
    assert.equal(signals.Pool.aborted, false);
    assert.equal(signals.Standalone.aborted, false);
    assert.equal(signals.Restart, undefined);
    finish();
    await stopping;
    await nextTurn();
    assert.equal(signals.Restart.aborted, false);
});

test("a pool shares recovery per round, reports a failed round once and retries on the next tick", async t => {
    const ticks = [];
    t.mock.method(global, "setInterval", tick => {
        ticks.push(tick);
        return { unref() {} };
    });
    t.mock.method(global, "clearInterval", () => {});
    const errors = [];
    t.mock.method(ErrorHandler, "report", async error => errors.push(error));
    const offline = new Error("offline");
    const tokens = new Set();
    const recoveries = [];
    mockJobs(t, {
        async updateMany(filter) {
            recoveries.push(filter);
            if (recoveries.length === 2) throw offline;
        },

        async findOneAndUpdate(filter, update) {
            tokens.add(update.$set.lease_token);
            return null;
        },
    });
    const worker = Queue.createWorker(["Build"], { concurrency: 32 });
    t.after(() => worker.stop());
    await nextTurn();
    assert.equal(recoveries.length, 1);
    assert.equal(recoveries[0].embedded_queue, true);
    assert.equal(recoveries[0].status, "running");
    assert.ok(recoveries[0].lease_until.$lt instanceof Date);
    assert.equal(tokens.size, 32);

    ticks[0]();
    await nextTurn();
    assert.equal(recoveries.length, 2);
    assert.equal(tokens.size, 32);
    assert.deepEqual(errors, [offline]);

    ticks[0]();
    await nextTurn();
    assert.equal(recoveries.length, 3);
    assert.equal(tokens.size, 64);
    await Queue.runOnce(["Build"]);
    assert.equal(recoveries.length, 4);
    assert.equal(tokens.size, 65);
});

test("draining a pool during shared recovery waits for it and skips every claim", async t => {
    let recoveries = 0;
    let claims = 0;
    let release;
    const gate = new Promise(resolve => {
        release = resolve;
    });
    mockJobs(t, {
        async updateMany() {
            recoveries++;
            await gate;
        },

        async findOneAndUpdate() {
            claims++;
            return null;
        },
    });
    const worker = Queue.createWorker(["Build"], { concurrency: 4, intervalMs: 60000 });
    await nextTurn();
    let stopped = false;
    const stopping = worker.stop({ drain: true }).then(() => {
        stopped = true;
    });
    await nextTurn();
    const waited = !stopped;
    release();
    await stopping;
    assert.equal(waited, true);
    assert.equal(recoveries, 1);
    assert.equal(claims, 0);
});
