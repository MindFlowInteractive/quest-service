import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/**
 * Puzzle archival (#471).
 *
 * Adds the archive status columns to `puzzles` and un-soft-deletes puzzles
 * that earlier code archived with softDelete(). Archiving must not delete
 * anything: a soft-deleted puzzle drops out of TypeORM relation joins, which
 * hid its completions and stats.
 */
export class AddPuzzleArchivalColumns1766400000000
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {
    const table = await queryRunner.getTable('puzzles');
    if (!table) return;

    const columns: TableColumn[] = [
      new TableColumn({
        name: 'archivedAt',
        type: 'timestamp with time zone',
        isNullable: true,
      }),
      new TableColumn({
        name: 'archivedBy',
        type: 'varchar',
        length: '128',
        isNullable: true,
      }),
      new TableColumn({
        name: 'restoredAt',
        type: 'timestamp with time zone',
        isNullable: true,
      }),
      new TableColumn({ name: 'restoredBy', type: 'uuid', isNullable: true }),
    ];

    for (const column of columns) {
      if (!table.findColumnByName(column.name)) {
        await queryRunner.addColumn('puzzles', column);
      }
    }

    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS "IDX_puzzles_archivedAt" ON "puzzles" ("archivedAt")',
    );

    await queryRunner.query(
      'UPDATE "puzzles" SET "deletedAt" = NULL, "isActive" = false WHERE "archivedAt" IS NOT NULL AND "deletedAt" IS NOT NULL',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const table = await queryRunner.getTable('puzzles');
    if (!table) return;

    await queryRunner.query('DROP INDEX IF EXISTS "IDX_puzzles_archivedAt"');
    if (table.findColumnByName('archivedBy')) {
      await queryRunner.dropColumn('puzzles', 'archivedBy');
    }
  }
}
