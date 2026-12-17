export type MaintenanceWindowState = {
  readonly active: boolean;
  readonly windowId?: string;
  readonly reason?: string;
  readonly startsAt?: string;
  readonly endsAt?: string;
};

export interface SessionFlushPort {
  flushInProgressSessions(windowId?: string): Promise<number>;
}

export class MaintenanceModeError extends Error {
  readonly statusCode = 503;
  readonly code = "MAINTENANCE_READ_ONLY";

  constructor(
    message = "Service is in read-only maintenance mode; write operations are temporarily disabled.",
    public readonly windowId?: string,
  ) {
    super(message);
    this.name = "MaintenanceModeError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class MaintenanceModeService {
  private readOnly = false;
  private windowState: MaintenanceWindowState = { active: false };
  private lockTransitionPromise: Promise<void> | null = null;

  constructor(private readonly sessionFlusher?: SessionFlushPort) {}

  public isReadOnly(): boolean {
    return this.readOnly;
  }

  public getWindowState(): MaintenanceWindowState {
    return { ...this.windowState };
  }

  /**
   * Transitions into read-only mode for an active maintenance window.
   * Ensures in-progress puzzle sessions are flushed before the write lock becomes active,
   * and serializes concurrent activation calls idempotently.
   */
  public async activateMaintenanceWindow(
    window: Omit<MaintenanceWindowState, "active">,
  ): Promise<{ flushedCount: number }> {
    if (this.readOnly && this.windowState.windowId === window.windowId) {
      return { flushedCount: 0 };
    }

    if (this.lockTransitionPromise) {
      await this.lockTransitionPromise;
      return { flushedCount: 0 };
    }

    let flushedCount = 0;

    const transition = (async () => {
      if (this.sessionFlusher) {
        flushedCount = await this.sessionFlusher.flushInProgressSessions(window.windowId);
      }

      this.windowState = {
        ...window,
        active: true,
      };
      this.readOnly = true;
    })();

    this.lockTransitionPromise = transition;

    try {
      await transition;
      return { flushedCount };
    } finally {
      if (this.lockTransitionPromise === transition) {
        this.lockTransitionPromise = null;
      }
    }
  }

  public deactivateMaintenanceWindow(): void {
    this.readOnly = false;
    this.windowState = { active: false };
  }

  public assertWritable(): void {
    if (this.readOnly) {
      throw new MaintenanceModeError(
        this.windowState.reason ??
          "Service is currently in read-only maintenance mode. Write requests are blocked.",
        this.windowState.windowId,
      );
    }
  }
}