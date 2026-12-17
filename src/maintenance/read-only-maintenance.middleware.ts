import type { NextFunction, Request, Response } from "express";
import { MaintenanceModeError, MaintenanceModeService } from "./maintenance-mode.service.js";

const SAFE_READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const DEFAULT_ALLOWED_WRITE_PATHS = new Set([
  "/health",
  "/healthz",
  "/ready",
  "/maintenance/status",
]);

export interface ReadOnlyMaintenanceOptions {
  allowedWritePaths?: ReadonlySet<string>;
}

export function createReadOnlyMaintenanceMiddleware(
  maintenance: MaintenanceModeService,
  options: ReadOnlyMaintenanceOptions = {},
) {
  const allowedPaths = new Set([
    ...DEFAULT_ALLOWED_WRITE_PATHS,
    ...(options.allowedWritePaths ?? []),
  ]);

  return function readOnlyMaintenanceMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    if (!maintenance.isReadOnly()) {
      next();
      return;
    }

    const method = req.method.toUpperCase();
    if (SAFE_READ_METHODS.has(method) || allowedPaths.has(req.path)) {
      next();
      return;
    }

    const windowInfo = maintenance.getWindowState();
    const err = new MaintenanceModeError(
      windowInfo.reason ??
        "This endpoint is temporarily read-only while a maintenance window is active.",
      windowInfo.windowId,
    );

    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        readOnly: true,
        windowId: windowInfo.windowId ?? null,
        endsAt: windowInfo.endsAt ?? null,
      },
    });
  };
}