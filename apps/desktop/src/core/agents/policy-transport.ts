import type { JSONRPCMessage, Transport, TransportSendOptions } from "@modelcontextprotocol/server";
import type { TransportPolicy } from "./socket-transport";

// The edge's policy around any MCP transport (ADR 063): the local HTTP
// endpoint's, as the socket transport applies it inline. Every message from
// the CLI passes `inbound` before the MCP server sees it, every message to
// it passes `outbound`: access, deletions, limits and the call log are
// decided the same way whatever carries them.

export class PolicyTransport implements Transport {
  onclose?: (() => void) | undefined;
  onerror?: ((error: Error) => void) | undefined;
  onmessage?: Transport["onmessage"];

  readonly #inner: Transport;
  readonly #policy: TransportPolicy;

  constructor(inner: Transport, policy: TransportPolicy) {
    this.#inner = inner;
    this.#policy = policy;
    inner.onclose = () => this.onclose?.();
    inner.onerror = (error) => this.onerror?.(error);
    inner.onmessage = (message, extra) => {
      const answer = this.#policy.inbound(message);
      if (answer === null) {
        this.onmessage?.(message, extra);
        return;
      }
      void this.#inner.send(answer.reply).then(
        () => {
          if (answer.thenClose) void this.close();
        },
        (error: unknown) =>
          this.onerror?.(error instanceof Error ? error : new Error(String(error))),
      );
    };
  }

  start(): Promise<void> {
    return this.#inner.start();
  }

  async send(message: JSONRPCMessage, options?: TransportSendOptions): Promise<void> {
    const answer = this.#policy.outbound(message);
    await this.#inner.send(answer.reply, options);
    if (answer.thenClose) await this.close();
  }

  close(): Promise<void> {
    return this.#inner.close();
  }
}
