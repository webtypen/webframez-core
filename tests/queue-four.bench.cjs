// Run four separate console workers against independent local sinks.
// This isolates worker overhead. Collector contention is measured in Manager.
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { join } = require("node:path");
const assert = require("node:assert/strict");
const run = promisify(execFile);
const roles = ["worker_1", "worker_2", "ai_worker", "ai_background_worker"];
async function batch(mode, work) {
    const results = await Promise.all(roles.map(async role => {
        const { stdout } = await run(process.execPath, [join(__dirname, "queue-worker.bench.cjs"), mode, work, role],
            { env: { NODE_ENV: "test" }, timeout: 60000 });
        const [label, ...values] = stdout.trim().split(" ");
        assert.equal(label, mode);
        assert.equal(values.length, 4);
        assert.ok(values.every(value => Number.isFinite(+value)));
        return values.map(Number);
    }));
    const sum = index => results.reduce((total, row) => total + row[index], 0);
    console.log(work, mode, sum(0), Math.max(...results.map(row => row[1])), sum(2), sum(3).toFixed(1));
}
(async () => {
    for (const work of ["delayed", "short"]) {
        for (const mode of ["off", "base", "on", "down", "base", "on", "down", "off", "on", "down", "off", "base"])
            await batch(mode, work);
    }
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
