import { BaseQueueJob, nextAutomationExecution, QueueAutomation, QueueDispatchContext, QueueExecution } from "../dist";

class ExampleJob extends BaseQueueJob {
    static async shouldDispatch(context: QueueDispatchContext) {
        context.setNextDueAt?.(new Date(+context.scheduledAt + 30000));
        return !context.signal.aborted;
    }
}

const executions = [["every_x_secs", 10, { catchUp: "latest" }]] as const;
const scan: QueueAutomation = {
    jobclass: ExampleJob.name,
    executions,
    probeTimeoutMs: 2000,
    idleBackoff: { multiplier: 2, maxSeconds: 120 },
    shouldDispatch: context => context.identifier !== null,
};

const legacy: QueueAutomation = { jobclass: "Existing", executions: [
    ["every_x_mins", 5], ["every_hour"], ["daily", "08:00"], ["mondays", "10:00"],
    ["monthly", 15, "15:00", { identifier: "monthly-report" }],
] };

nextAutomationExecution(scan.executions, new Date());
nextAutomationExecution(legacy.executions, new Date());

// @ts-expect-error Seconds must be numeric.
const wrongInterval: QueueExecution = ["every_x_secs", "10"];
// @ts-expect-error Probes return a boolean.
const wrongProbe: QueueAutomation = { ...scan, shouldDispatch: () => "yes" };
