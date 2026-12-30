/**
 * The listener of the test by data (contracts/launch-method.md §5.2): the only thing this worker ever listens
 * on. It exists for the seconds of a check, accepts a few connections, reads a little, answers nothing, and
 * notes which of the check's own one-time values arrived. A method that answers connections itself cannot make
 * a value appear here: only data that really crossed can.
 */
import { timingSafeEqual } from "crypto";

export const LISTEN_MS = 20_000;
const MAX_CONNECTIONS = 16;
const MAX_BYTES = 256;

export interface ProbeListener {
  readonly port: number;
  /** Whether the value named so has arrived. */
  arrived(label: string): boolean;
  /** How many connections were accepted at all: said in the detail, never judged. */
  readonly connections: number;
  close(): void;
}

export type Listen = (address: string, expected: ReadonlyMap<string, string>) => Promise<ProbeListener>;

const HEX = /[0-9a-f]{32}/g;

/** Which of the expected values this text holds. Compared in constant time, value by value. */
export function arrivedIn(text: string, expected: ReadonlyMap<string, string>): string[] {
  const found: string[] = [];
  for (const candidate of text.match(HEX) ?? []) {
    for (const [label, nonce] of expected) {
      if (nonce.length === candidate.length && timingSafeEqual(Buffer.from(nonce), Buffer.from(candidate))) found.push(label);
    }
  }
  return found;
}

/**
 * Listens on one address, on a port the system chooses. Each connection is read up to 256 bytes and then closed
 * without a byte written, so whoever sent to it returns only after what it sent was noted here.
 */
export const listen: Listen = async (address, expected) => {
  const seen = new Set<string>();
  let connections = 0;
  let closed = false;
  type State = { text: string };
  const server = Bun.listen<State>({
    hostname: address,
    port: 0,
    socket: {
      open(socket) {
        connections += 1;
        if (closed || connections > MAX_CONNECTIONS) return void socket.end();
        socket.data = { text: "" };
      },
      data(socket, chunk) {
        const state = socket.data;
        if (!state) return void socket.end();
        state.text += Buffer.from(chunk).toString("latin1").slice(0, MAX_BYTES - state.text.length);
        for (const label of arrivedIn(state.text, expected)) seen.add(label);
        // One request line is all that is ever needed; nothing is answered.
        if (state.text.length >= MAX_BYTES || state.text.includes("\n")) socket.end();
      },
      error() {},
    },
  });
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    server.stop(true);
  };
  const timer = setTimeout(close, LISTEN_MS);
  return {
    port: server.port,
    arrived: (label) => seen.has(label),
    get connections() {
      return connections;
    },
    close,
  };
};
