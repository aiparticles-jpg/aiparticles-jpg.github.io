export const DIAGNOSTIC_EVENT_QUEUE_LIMIT = 1000;

/** Fixed-capacity FIFO ring buffer. A push at capacity overwrites the oldest event. */
export function createDiagnosticEventQueue(limit = DIAGNOSTIC_EVENT_QUEUE_LIMIT) {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError("Queue limit must be a positive integer.");
  const buffer = new Array(limit);
  let head = 0;
  let length = 0;

  return {
    get length() { return length; },
    push(value) {
      if (length < limit) {
        buffer[(head + length) % limit] = String(value);
        length += 1;
      } else {
        buffer[head] = String(value);
        head = (head + 1) % limit;
      }
      return length;
    },
    clear() {
      buffer.fill(undefined);
      head = 0;
      length = 0;
    },
    replace(values) {
      this.clear();
      for (const value of values) this.push(value);
      return length;
    },
    toArray() {
      return Array.from({ length }, (_, index) => buffer[(head + index) % limit]);
    },
    toString() {
      return this.toArray().join("\n");
    }
  };
}
