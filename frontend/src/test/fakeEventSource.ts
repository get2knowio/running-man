/**
 * Minimal controllable `EventSource` test double.
 *
 * jsdom does not implement `EventSource`, and pulling in a full SSE polyfill
 * is overkill for what these tests need: a way to construct an instance,
 * dispatch synthetic named events (`status`) or trigger `onerror`, flip
 * `readyState`, and assert on `close()` calls.
 */
export class FakeEventSource {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 2

  readonly CONNECTING = FakeEventSource.CONNECTING
  readonly OPEN = FakeEventSource.OPEN
  readonly CLOSED = FakeEventSource.CLOSED

  url: string
  readyState: number = FakeEventSource.CONNECTING
  onerror: ((ev: Event) => void) | null = null
  onopen: ((ev: Event) => void) | null = null
  onmessage: ((ev: MessageEvent) => void) | null = null
  closeCalls = 0

  private listeners = new Map<string, Set<(ev: MessageEvent) => void>>()

  constructor(url: string | URL, _eventSourceInitDict?: EventSourceInit) {
    this.url = String(url)
    this.readyState = FakeEventSource.OPEN
    instances.push(this)
  }

  addEventListener(type: string, listener: (ev: MessageEvent) => void): void {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(listener)
  }

  removeEventListener(type: string, listener: (ev: MessageEvent) => void): void {
    this.listeners.get(type)?.delete(listener)
  }

  dispatchEvent(): boolean {
    return true
  }

  close(): void {
    this.readyState = FakeEventSource.CLOSED
    this.closeCalls += 1
  }

  /** Test helper: dispatch a named SSE event (e.g. `status`) with a JSON payload. */
  emit(type: string, data: unknown): void {
    const event = { data: JSON.stringify(data) } as MessageEvent
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event)
    }
  }

  /** Test helper: fire the `onerror` handler as the browser would. */
  emitError(): void {
    this.onerror?.(new Event('error'))
  }
}

/** All instances constructed since the last {@link resetFakeEventSourceInstances} call. */
export let instances: FakeEventSource[] = []

export function resetFakeEventSourceInstances(): void {
  instances = []
}

export function installFakeEventSource(): typeof FakeEventSource {
  resetFakeEventSourceInstances()
  // @ts-expect-error -- test double stands in for the DOM EventSource type
  globalThis.EventSource = FakeEventSource
  return FakeEventSource
}
