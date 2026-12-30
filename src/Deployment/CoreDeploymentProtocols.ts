/** Package capabilities only. The supervisor must still attest live PIDs, ownership and state. */
export const CoreDeploymentProtocols = Object.freeze({
    httpDrain: "interactive.v1",
    queueHandoff: "queue.handoff.v1",
} as const);
