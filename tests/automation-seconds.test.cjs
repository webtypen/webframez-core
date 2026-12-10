const test = require("node:test");
const assert = require("node:assert/strict");
const moment = require("moment-timezone");
const { getDueAutomationExecutions, nextAutomationExecution, matchesAutomationExecutions } = require("../dist/Queue/AutomationSchedule");
const { QueueWorkerCommand } = require("../dist/Commands/QueueWorkerCommand");

test("second intervals preserve boundaries, reject invalid values and coalesce catch-up", () => {
    const since = moment.utc("2026-12-10T12:00:00Z"), until = since.clone().add(35, "seconds");
    const due = getDueAutomationExecutions([["every_x_secs", 10]], since, until);
    assert.deepEqual(due.map(item => item.dueAt.toISOString()), ["2026-12-10T12:00:10.000Z", "2026-12-10T12:00:20.000Z", "2026-12-10T12:00:30.000Z"]);
    assert.equal(getDueAutomationExecutions([["every_x_secs", 10, { catchUp: "latest" }]], since, until).length, 1);
    assert.equal(getDueAutomationExecutions([["every_x_secs", 10, { catchUp: "latest" }]], since, since.clone().add(5, "seconds")).length, 0);
    for (const value of [0, -1, 1, 2.5, "10", NaN, 86401]) assert.equal(getDueAutomationExecutions([["every_x_secs", value]], since, until).length, 0);
    assert.equal(nextAutomationExecution([["every_x_secs", 10]], since.toDate()).toISOString(), "2026-12-10T12:00:10.000Z");
    assert.equal(nextAutomationExecution([["every_x_secs", 10, { catchUp: "latest" }]], since.toDate()).toISOString(), "2026-12-10T12:00:10.000Z");
    assert.equal(matchesAutomationExecutions([["every_x_secs", 10]], "2026-12-10T12:00:20Z"), true);
    assert.equal(matchesAutomationExecutions([["every_x_secs", 10]], "2026-12-10T12:00:21Z"), false);
    assert.equal(matchesAutomationExecutions([["every_x_mins", 1]], "2026-12-10T12:00:21Z"), true);
});

test("queue occurrence keys distinguish seconds and repeated DST hours, preserving legacy minute keys", () => {
    const entry = QueueWorkerCommand.prototype.createAutomationEntry;
    const context = { getAutomationExecutionPayload: () => null };
    const key = value => entry.call(context, { jobclass: "Tick" }, "every_x_secs", 10, null, "ticks", "every_x_secs-10", moment(value).tz("Europe/Berlin"))._execution.key;
    assert.notEqual(key("2026-12-10T12:00:10Z"), key("2026-12-10T12:00:20Z"));
    assert.notEqual(key("2026-10-25T00:30:10Z"), key("2026-10-25T01:30:10Z"));
    const legacy = entry.call(context, { jobclass: "Tick" }, "every_x_mins", 1, null, "ticks", "every_x_mins-1", moment.utc("2026-12-10T12:00:00Z"));
    assert.equal(legacy._execution.key, "Tick_every_x_mins-1_ticks_2026-12-10_12:00");
});
