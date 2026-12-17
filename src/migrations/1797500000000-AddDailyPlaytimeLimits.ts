import {
  MigrationInterface,
  QueryRunner,
  Table,
  TableColumn,
  TableForeignKey,
  TableIndex,
} from 'typeorm';

export class AddDailyPlaytimeLimits1797500000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    const userTable = await queryRunner.getTable('users');
    if (userTable && !userTable.findColumnByName('timezone')) {
      await queryRunner.addColumn(
        'users',
        new TableColumn({
          name: 'timezone',
          type: 'varchar',
          length: '64',
          default: "'UTC'",
        }),
      );
    }
    if (userTable && !userTable.findColumnByName('dailyPlaytimeLimitMinutes')) {
      await queryRunner.addColumn(
        'users',
        new TableColumn({
          name: 'dailyPlaytimeLimitMinutes',
          type: 'int',
          isNullable: true,
        }),
      );
    }

    const playtimeTable = await queryRunner.getTable('daily_playtime_records');
    if (!playtimeTable) {
      await queryRunner.createTable(
        new Table({
          name: 'daily_playtime_records',
          columns: [
            {
              name: 'user_id',
              type: 'uuid',
              isPrimary: true,
            },
            {
              name: 'calendar_date',
              type: 'date',
              isPrimary: true,
            },
            {
              name: 'active_seconds',
              type: 'int',
              default: 0,
            },
            {
              name: 'last_activity_at',
              type: 'timestamp with time zone',
            },
            {
              name: 'last_reminder_threshold_seconds',
              type: 'int',
              default: 0,
            },
          ],
          foreignKeys: [
            new TableForeignKey({
              columnNames: ['user_id'],
              referencedTableName: 'users',
              referencedColumnNames: ['id'],
              onDelete: 'CASCADE',
            }),
          ],
          indices: [
            new TableIndex({
              name: 'IDX_daily_playtime_user_last_activity',
              columnNames: ['user_id', 'last_activity_at'],
            }),
          ],
        }),
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const playtimeTable = await queryRunner.getTable('daily_playtime_records');
    if (playtimeTable) {
      await queryRunner.dropTable('daily_playtime_records');
    }

    const userTable = await queryRunner.getTable('users');
    if (userTable?.findColumnByName('dailyPlaytimeLimitMinutes')) {
      await queryRunner.dropColumn('users', 'dailyPlaytimeLimitMinutes');
    }
    if (userTable?.findColumnByName('timezone')) {
      await queryRunner.dropColumn('users', 'timezone');
    }
  }
}
