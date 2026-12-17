import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SharedModule } from '@quest-service/shared';
import { AppDataSource } from '@/config/orm-config';
import { FriendsModule } from '@/friends/friends.module';
import { LeaderboardsModule } from '@/leaderboards/leaderboards.module';
import { RoomsModule } from '@/rooms/rooms.module';
import { GatewayModule } from '@/common/gateways/gateway.module';
import { EventSubscriberModule } from '@/events/event-subscriber.module';
import { ServiceRegistrationService } from '@/services/service-registration.service';
import { BookmarksModule } from '@/bookmarks/bookmarks.module';
import { ListsModule } from '@/lists/lists.module';
import { AppController } from '@/app.controller';
import { AppService } from '@/app.service';

const INFRASTRUCTURE_MODULES = [
  ConfigModule.forRoot({
    isGlobal: true,
    envFilePath: ['.env.local', '.env'],
    cache: true,
    expandVariables: true,
  }),
  TypeOrmModule.forRootAsync({
    useFactory: () => ({
      ...AppDataSource.options,
      autoLoadEntities: true,
      retryAttempts: Number(process.env.DB_RETRY_ATTEMPTS ?? 3),
      retryDelay: Number(process.env.DB_RETRY_DELAY_MS ?? 1000),
    }),
  }),
  SharedModule,
  EventSubscriberModule,
  GatewayModule,
];

const FEATURE_MODULES = [
  FriendsModule,
  LeaderboardsModule,
  RoomsModule,
  BookmarksModule,
  ListsModule,
];

@Module({
  imports: [...INFRASTRUCTURE_MODULES, ...FEATURE_MODULES],
  controllers: [AppController],
  providers: [AppService, ServiceRegistrationService],
})
export class AppModule {}