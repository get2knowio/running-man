/**
 * The listener of the test by data (contracts/launch-method.md §5.2): the only thing this worker ever listens
 * on. It exists for the length of one check, reads a little from each connection, answers nothing, and notes
 * which of the check's own one-time values arrived. A method that answers connections itself cannot make a
 * value appear here: only data that really crossed can.
 *
 * "Did not arrive" is a finding only while the listener could have received it. Once it is closed, was told to
 * stop, or had to turn a connection away, it says `null` — it cannot tell — and a test that cannot tell proves
 * nothing. A listener that somebody keeps busy therefore holds the offering; it never passes it.
 */
import { timingSafeEqual } from "crypto";

/** More than a check opens by an order of magnitude. One connection turned away makes every later "no" a "cannot tell". */
export const MAX_CONNECTIONS = 64;
const MAX_BYTES = 256;

export interface ProbeListener {
  readonly port: number;
  /**
   * Whether the value named so has arrived: true once it has; false only while this listener is open and has
   * turned nothing away; otherwise null — it could not have been received, so nothing is known.
   */
  read(label: string): boolean | null;
  /** Whether it is open and has turned nothing away: whether a "no" from it means anything now. */
  readonly able: boolean;
  /** How many connections were accepted at all: said in the detail, never judged. */
  readonly connections: number;
  close(): void;
}

export interface ListenOptions {
  /** The longest the whole test may take: every request at its own limit, and a margin. Closed after it, whatever happens. */
  windowMs: number;
  /** The port to listen on, for a second address of the same test; one the system chooses where none is given. */
  port?: number;
}

export type Listen = (address: string, expected: ReadonlyMap<string, string>, options: ListenOptions) => Promise<ProbeListener>;

const HEX = /[0-9a-f]{32}/g;

/** Which of the expected values this text holds. Each candidate is compared with each value in constant time. */
export function arrivedIn(text: string, expected: ReadonlyMap<string, string>): string[] {
  const found: string[] = [];
  for (const candidate of text.match(HEX) ?? []) {
    const bytes = Buffer.from(candidate);
    for (const [label, nonce] of expected) {
      const own = Buffer.from(nonce);
      if (own.length === bytes.length && timingSafeEqual(own, bytes)) found.push(label);
    }
  }
  return found;
}

/**
 * Listens on one address, on a port the system chooses. Each connection is read up to 256 bytes and then closed
 * without a byte written, so whoever sent to it returns only after what it sent was noted here.
 */
export const listen: Listen = async (address, expected, options) => {
  const seen = new Set<string>();
  let connections = 0;
  let closed = false;
  let turnedAway = false;
  type State = { text: string };
  const server = Bun.listen<State>({
    hostname: address,
    port: options.port ?? 0,
    socket: {
      open(socket) {
        connections += 1;
        if (closed || connections > MAX_CONNECTIONS) {
          // Not read: from here on this listener cannot say that something did not arrive.
          turnedAway = true;
          return void socket.end();
        }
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
  const timer = setTimeout(close, options.windowMs);
  const able = () => !closed && !turnedAway;
  return {
    port: server.port,
    read: (label) => (seen.has(label) ? true : able() ? false : null),
    get able() {
      return able();
    },
    get connections() {
      return connections;
    },
    close,
  };
};

/** One value sent to a listener from this process itself: that the listener is open and reading, now. */
export async function sendTo(address: string, port: number, nonce: string, timeoutMs = 3000): Promise<void> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    void Bun.connect({
      hostname: address,
      port,
      socket: { open: (socket) => void socket.write(`GET /${nonce} HTTP/1.1\r\n\r\n`), data() {}, close: done, error: done, connectError: done },
    }).catch(done);
  });
}
