import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ServiceDiscovery, ServiceRegistry } from '@quest-service/shared';

export type ServiceProtocol = 'http' | 'grpc';

export interface ServiceRegistrationMetadata {
  readonly version: string;
  readonly environment: string;
}

const VALID_PROTOCOLS = new Set<ServiceProtocol>(['http', 'grpc']);

function normalizePort(rawPort: unknown, fallback = 3001): number {
  if (typeof rawPort === 'number' && Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535) {
    return rawPort;
  }
  if (typeof rawPort === 'string' && /^\d+$/.test(rawPort.trim())) {
    const parsed = Number(rawPort.trim());
    if (Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 65535) {
      return parsed;
    }
  }
  return fallback;
}

function normalizeProtocol(rawProtocol: unknown, fallback: ServiceProtocol = 'http'): ServiceProtocol {
  if (typeof rawProtocol === 'string') {
    const normalized = rawProtocol.trim().toLowerCase() as ServiceProtocol;
    if (VALID_PROTOCOLS.has(normalized)) {
      return normalized;
    }
  }
  return fallback;
}

@Injectable()
export class ServiceRegistrationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ServiceRegistrationService.name);
  private serviceId: string | null = null;
  private isShuttingDown = false;

  constructor(
    private readonly serviceRegistry: ServiceRegistry,
    private readonly serviceDiscovery: ServiceDiscovery,
    private readonly configService: ConfigService,
  ) {}

  public get registeredServiceId(): string | null {
    return this.serviceId;
  }

  public async onModuleInit(): Promise<void> {
    await this.registerService();
  }

  public async onModuleDestroy(): Promise<void> {
    this.isShuttingDown = true;
    await this.unregisterService();
  }

  private buildMetadata(): ServiceRegistrationMetadata {
    return {
      version: (this.configService.get<string>('SERVICE_VERSION', '1.0.0') ?? '1.0.0').trim(),
      environment: (this.configService.get<string>('NODE_ENV', 'development') ?? 'development').trim(),
    };
  }

  private async registerService(): Promise<void> {
    if (this.isShuttingDown || this.serviceId) {
      return;
    }

    const serviceName = (this.configService.get<string>('SERVICE_NAME', 'unknown') ?? 'unknown').trim() || 'unknown';
    const host = (this.configService.get<string>('SERVICE_HOST', 'localhost') ?? 'localhost').trim() || 'localhost';
    const port = normalizePort(this.configService.get<number | string>('SERVICE_PORT', 3001));
    const protocol = normalizeProtocol(this.configService.get<string>('SERVICE_PROTOCOL', 'http'));
    const metadata = this.buildMetadata();

    try {
      const registeredId = await this.serviceRegistry.registerService(
        serviceName,
        host,
        port,
        protocol,
        metadata,
      );

      if (this.isShuttingDown) {
        // Module was torn down while registration was in-flight; clean up immediately.
        this.serviceId = registeredId;
        await this.unregisterService();
        return;
      }

      this.serviceId = registeredId;
      this.logger.log(
        `Service registered: ${serviceName} (${protocol}://${host}:${port}) with ID ${this.serviceId}`,
      );
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(`Failed to register service "${serviceName}": ${err.message}`, err.stack);
    }
  }

  private async unregisterService(): Promise<void> {
    const currentId = this.serviceId;
    if (!currentId) {
      return;
    }

    // Clear ahead of await so concurrent/re-entrant destroy hooks do not double-unregister.
    this.serviceId = null;

    try {
      await this.serviceDiscovery.unregister(currentId);
      this.logger.log(`Service unregistered: ${currentId}`);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(`Failed to unregister service ${currentId}: ${err.message}`, err.stack);
    }
  }
}