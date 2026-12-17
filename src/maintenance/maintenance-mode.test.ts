import { describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import {
  MaintenanceModeError,
  MaintenanceModeService,
  type SessionFlushPort,
} from "./maintenance-mode.service.js";
import { createReadOnlyMaintenanceMiddleware } from "./read-only-maintenance.middleware.js";

function createMockRes() {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return res as unknown as Response & { statusCode: number; body: unknown };
}

function mockReq(method: string, path: string): Request {
  return { method, path } as unknown as Request;
}

describe("Read-only mode during maintenance (#510)", () => {
  it("flushes in-progress puzzle sessions before activating the read-only lock", async () => {
    const events: string[] = [];
    const maintenance = new MaintenanceModeService();

    const flusher: SessionFlushPort = {
      flushInProgressSessions: vi.fn(async () => {
        events.push("flush:start");
        // While flushing, read-only mode must not yet block pre-lock persistence
        expect(maintenance.isReadOnly()).toBe(false);
        await new Promise((resolve) => setTimeout(resolve, 10));
        events.push("flush:done");
        return 3;
      }),
    };

    const serviceWithFlusher = new MaintenanceModeService(flusher);
    const result = await serviceWithFlusher.activateMaintenanceWindow({
      windowId: "mw-2026-12-17",
      reason: "Scheduled quest ledger compaction",
    });

    events.push("locked");

    expect(result).toEqual({ flushedCount: 3 });
    expect(flusher.flushInProgressSessions).toHaveBeenCalledWith("mw-2026-12-17");
    expect(serviceWithFlusher.isReadOnly()).toBe(true);
    expect(events).toEqual(["flush:start", "flush:done", "locked"]);
  });

  it("blocks write requests with MAINTENANCE_READ_ONLY during an active window while allowing reads", async () => {
    const maintenance = new MaintenanceModeService();
    await maintenance.activateMaintenanceWindow({
      windowId: "mw-01",
      reason: "Maintenance active",
      endsAt: "2026-12-17T18:00:00.000Z",
    });

    const middleware = createReadOnlyMaintenanceMiddleware(maintenance);

    // Read endpoint stays accessible
    const getRes = createMockRes();
    const getNext = vi.fn();
    middleware(mockReq("GET", "/quests/active"), getRes, getNext);
    expect(getNext).toHaveBeenCalledTimes(1);
    expect(getRes.statusCode).toBe(200);

    // Write endpoints return 503 with maintenance error code
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const writeRes = createMockRes();
      const writeNext = vi.fn();
      middleware(mockReq(method, "/puzzles/session-1/move"), writeRes, writeNext);

      expect(writeNext).not.toHaveBeenCalled();
      expect(writeRes.statusCode).toBe(503);
      expect(writeRes.body).toEqual({
        error: {
          code: "MAINTENANCE_READ_ONLY",
          message: "Maintenance active",
          readOnly: true,
          windowId: "mw-01",
          endsAt: "2026-12-17T18:00:00.000Z",
        },
      });
    }
  });

  it("restores full write access after deactivating the maintenance window", async () => {
    const maintenance = new MaintenanceModeService();
    await maintenance.activateMaintenanceWindow({ windowId: "mw-02" });
    expect(() => maintenance.assertWritable()).toThrow(MaintenanceModeError);

    maintenance.deactivateMaintenanceWindow();
    expect(maintenance.isReadOnly()).toBe(false);
    expect(() => maintenance.assertWritable()).not.toThrow();
  });
});