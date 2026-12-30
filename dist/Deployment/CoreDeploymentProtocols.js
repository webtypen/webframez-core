"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CoreDeploymentProtocols = void 0;
/** Package capabilities only. The supervisor must still attest live PIDs, ownership and state. */
exports.CoreDeploymentProtocols = Object.freeze({
    httpDrain: "interactive.v1",
    queueHandoff: "queue.handoff.v1",
});
