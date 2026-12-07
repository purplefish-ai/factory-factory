export class ClaudeProbeCache<T> {
  private readonly readings = new Map<string, { value: T; expiresAt: number }>();
  private readonly requests = new Map<string, Promise<T>>();

  constructor(private readonly ttlMs: number) {}

  read(key: string, load: () => Promise<T>, canReuse: (result: T) => boolean = () => true) {
    const previous = this.readings.get(key);
    if (previous && previous.expiresAt > Date.now() && canReuse(previous.value)) {
      return Promise.resolve(previous.value);
    }
    const inflight = this.requests.get(key);
    if (inflight) {
      return inflight;
    }
    const request = Promise.resolve()
      .then(load)
      .then((value) => {
        if (this.ttlMs && this.requests.get(key) === request) {
          this.readings.set(key, { value, expiresAt: Date.now() + this.ttlMs });
        }
        return value;
      })
      .finally(() => {
        if (this.requests.get(key) === request) {
          this.requests.delete(key);
        }
      });
    this.requests.set(key, request);
    return request;
  }

  invalidate(key: string) {
    this.readings.delete(key);
    this.requests.delete(key);
  }
}
