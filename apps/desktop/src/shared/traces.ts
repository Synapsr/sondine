/**
 * Traces waiting for a compute server go together once there are this many,
 * without waiting for a conversation (Téo, 2026-11-25): the server has the
 * model loaded once for all of them. DiCoW on this Mac takes them the same
 * way (ADR 067).
 */
export const TRACE_BATCH = 30;
