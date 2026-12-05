/** Identifies the delivery journal when a resumed Policy call changes its admitted request. */
export const agentDeliveryKey = Symbol('Agent delivery journal');

/** A replay using the original operation charge may only publish an already-sealed delivery. */
export const sealedAgentReplay = Symbol('Sealed Agent replay');
