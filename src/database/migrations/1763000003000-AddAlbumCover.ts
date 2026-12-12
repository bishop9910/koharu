import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 图集封面：
 *   albums.coverImageId  所有者自选的封面图片；为空时展示时按第一张已过审图片回退
 *
 * 图片被硬删除时由外键 ON DELETE SET NULL 自动清空封面，避免封面指向不存在的记录。
 * 迁移写成幂等的，开发库 synchronize 已经建过列/约束时不会因为 42701/42710 失败。
 */
export class AddAlbumCover1763000003000 implements MigrationInterface {
  name = 'AddAlbumCover1763000003000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('albums', 'coverImageId'))) {
      await queryRunner.query(`ALTER TABLE "albums" ADD "coverImageId" uuid`);
    }

    const albumTable = await queryRunner.getTable('albums');
    if (
      albumTable &&
      !albumTable.foreignKeys.some(
        (fk) => fk.columnNames.includes('coverImageId') && fk.referencedTableName === 'images',
      )
    ) {
      await queryRunner.query(
        `ALTER TABLE "albums" ADD CONSTRAINT "FK_albums_coverImage" FOREIGN KEY ("coverImageId") REFERENCES "images"("id") ON DELETE SET NULL`,
      );
    }
    if (
      albumTable &&
      !albumTable.indices.some(
        (index) => index.columnNames.length === 1 && index.columnNames[0] === 'coverImageId',
      )
    ) {
      await queryRunner.query(
        `CREATE INDEX "IDX_albums_coverImageId" ON "albums" ("coverImageId")`,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const albumTable = await queryRunner.getTable('albums');
    if (
      albumTable?.foreignKeys.some(
        (fk) => fk.columnNames.includes('coverImageId') && fk.referencedTableName === 'images',
      )
    ) {
      await queryRunner.query(`ALTER TABLE "albums" DROP CONSTRAINT "FK_albums_coverImage"`);
    }
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_albums_coverImageId"`);
    if (await queryRunner.hasColumn('albums', 'coverImageId')) {
      await queryRunner.query(`ALTER TABLE "albums" DROP COLUMN "coverImageId"`);
    }
  }
}
