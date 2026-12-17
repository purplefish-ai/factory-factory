import { ApplicationError } from '@/backend/lib/application-error';

/** One synchronous admission boundary shared by runtime starts, queues and update readiness. */
export class ApplicationUpdateAdmission {
  private closed = false;
  private activeOperations = 0;

  isClosed(): boolean {
    return this.closed;
  }

  assertOpen(): void {
    if (this.closed) {
      throw new ApplicationError(
        'PRECONDITION_FAILED',
        'An application update is preparing. Try again after reconnecting.'
      );
    }
  }

  async run<T>(operation: () => Promise<T>): Promise<T> {
    this.assertOpen();
    this.activeOperations += 1;
    try {
      return await operation();
    } finally {
      this.activeOperations -= 1;
    }
  }

  /** No await between inspecting work and closing admission. */
  tryClose(hasWork: () => boolean): boolean {
    if (this.closed) {
      return true;
    }
    if (this.activeOperations > 0 || hasWork()) {
      return false;
    }
    this.closed = true;
    return true;
  }

  /** The old writer can hand off only once every volatile operation has drained. */
  canSwitchWriter(hasPendingWork: () => boolean): Promise<boolean> {
    return Promise.resolve(this.closed && this.activeOperations === 0 && !hasPendingWork());
  }

  release(): void {
    this.closed = false;
  }
}

export const applicationUpdateAdmission = new ApplicationUpdateAdmission();
