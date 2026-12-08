import type { ToolAuditEvent } from '@/backend/interceptors/tool-audit-observers';

/**
 * Cheap, bounded size estimate of an event, for the recorder's byte bound: string
 * lengths through a few levels of nesting, visiting a fixed number of nodes, so it is
 * safe on the hot path. What it does not visit is charged at a flat conservative
 * rate, so a huge nested input cannot slip under the bound by being too big to count.
 */
const BASE_BYTES = 512;
const NODE_BUDGET = 200;
const MAX_DEPTH = 4;
const UNCOUNTED_INPUT_BYTES = 64 * 1024;

class Estimate {
  bytes = BASE_BYTES;
  skipped = false;
  private budget = NODE_BUDGET;

  /** Take one node from the budget; false once it is spent. `peek` only checks. */
  private take(peek = false): boolean {
    if (this.budget <= 0) {
      this.skipped = true;
      return false;
    }
    if (!peek) {
      this.budget -= 1;
    }
    return true;
  }

  visit(value: unknown, depth: number): void {
    if (!this.take()) {
      return;
    }
    if (typeof value === 'string') {
      // UTF-8 takes at most three bytes per UTF-16 unit; counting by bytes would cost a scan.
      this.bytes += value.length * 3;
    } else if (typeof value !== 'object' || value === null) {
      this.bytes += 8;
    } else if (depth >= MAX_DEPTH) {
      this.skipped = true;
    } else {
      this.bytes += 16;
      this.visitChildren(value, depth + 1);
    }
  }

  /** Stops at the budget without materialising the whole collection. */
  private visitChildren(collection: object, depth: number): void {
    if (Array.isArray(collection)) {
      for (let i = 0; i < collection.length && this.take(true); i += 1) {
        this.visit(collection[i], depth);
      }
      return;
    }
    for (const key in collection) {
      if (!this.take(true)) {
        break;
      }
      // Property names are retained too.
      this.bytes += key.length * 3;
      this.visit((collection as Record<string, unknown>)[key], depth);
    }
  }
}

export function estimateBytes(event: ToolAuditEvent): number {
  const estimate = new Estimate();
  try {
    estimate.visit(event.input, 0);
  } catch {
    // An unreadable input is dealt with when the record is built.
  }
  return estimate.skipped ? estimate.bytes + UNCOUNTED_INPUT_BYTES : estimate.bytes;
}
