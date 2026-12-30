/** Package capabilities only. The supervisor must still attest live PIDs, ownership and state. */
export declare const CoreDeploymentProtocols: Readonly<{
    readonly httpDrain: "interactive.v1";
    readonly queueHandoff: "queue.handoff.v1";
}>;
