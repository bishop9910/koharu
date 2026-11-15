import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 本轮改造涉及的表结构：
 *   users.tokenVersion            再认证/access token 撤销
 *   users.emailVerified 默认 false 邮件验证预留
 *   avatar_submissions.rejectReason 头像拒绝原因
 *   album_reports.imageId         举报定位到单张图片
 *   albums.likeCount/favoriteCount 点赞收藏计数落库
 *
 * 迁移写成幂等的：开发库通常 `synchronize: true`，实体已经先把列/表建出来了，
 * 直接 ADD COLUMN 会报 42701；生产库 `synchronize: false` 则按正常增量执行。
 */
export class AddReviewAndCounts1763000000000 implements MigrationInterface {
  name = 'AddReviewAndCounts1763000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('users', 'tokenVersion'))) {
      await queryRunner.query(`ALTER TABLE "users" ADD "tokenVersion" integer NOT NULL DEFAULT 0`);
    }
    await queryRunner.query(`ALTER TABLE "users" ALTER COLUMN "emailVerified" SET DEFAULT false`);

    if (!(await queryRunner.hasColumn('avatar_submissions', 'rejectReason'))) {
      await queryRunner.query(
        `ALTER TABLE "avatar_submissions" ADD "rejectReason" character varying(255)`,
      );
    }

    if (!(await queryRunner.hasColumn('album_reports', 'imageId'))) {
      await queryRunner.query(`ALTER TABLE "album_reports" ADD "imageId" uuid`);
    }
    const reportTable = await queryRunner.getTable('album_reports');
    if (
      reportTable &&
      !reportTable.foreignKeys.some(
        (fk) => fk.columnNames.includes('imageId') && fk.referencedTableName === 'images',
      )
    ) {
      await queryRunner.query(
        `ALTER TABLE "album_reports" ADD CONSTRAINT "FK_album_reports_image" FOREIGN KEY ("imageId") REFERENCES "images"("id") ON DELETE SET NULL`,
      );
    }
    if (
      reportTable &&
      !reportTable.indices.some(
        (index) => index.columnNames.length === 1 && index.columnNames[0] === 'imageId',
      )
    ) {
      await queryRunner.query(
        `CREATE INDEX "IDX_album_reports_imageId" ON "album_reports" ("imageId")`,
      );
    }

    if (!(await queryRunner.hasColumn('albums', 'likeCount'))) {
      await queryRunner.query(`ALTER TABLE "albums" ADD "likeCount" integer NOT NULL DEFAULT 0`);
    }
    if (!(await queryRunner.hasColumn('albums', 'favoriteCount'))) {
      await queryRunner.query(
        `ALTER TABLE "albums" ADD "favoriteCount" integer NOT NULL DEFAULT 0`,
      );
    }

    // 已有数据回填，避免上线后计数全是 0；重复执行也只会得到同样的结果。
    await queryRunner.query(
      `UPDATE "albums" SET "likeCount" = (SELECT COUNT(*) FROM "album_likes" WHERE "album_likes"."albumId" = "albums"."id")`,
    );
    await queryRunner.query(
      `UPDATE "albums" SET "favoriteCount" = (SELECT COUNT(*) FROM "album_favorites" WHERE "album_favorites"."albumId" = "albums"."id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasColumn('albums', 'favoriteCount')) {
      await queryRunner.query(`ALTER TABLE "albums" DROP COLUMN "favoriteCount"`);
    }
    if (await queryRunner.hasColumn('albums', 'likeCount')) {
      await queryRunner.query(`ALTER TABLE "albums" DROP COLUMN "likeCount"`);
    }

    const reportTable = await queryRunner.getTable('album_reports');
    if (
      reportTable?.foreignKeys.some(
        (fk) => fk.columnNames.includes('imageId') && fk.referencedTableName === 'images',
      )
    ) {
      await queryRunner.query(
        `ALTER TABLE "album_reports" DROP CONSTRAINT "FK_album_reports_image"`,
      );
    }
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_album_reports_imageId"`);
    if (await queryRunner.hasColumn('album_reports', 'imageId')) {
      await queryRunner.query(`ALTER TABLE "album_reports" DROP COLUMN "imageId"`);
    }

    if (await queryRunner.hasColumn('avatar_submissions', 'rejectReason')) {
      await queryRunner.query(`ALTER TABLE "avatar_submissions" DROP COLUMN "rejectReason"`);
    }

    await queryRunner.query(`ALTER TABLE "users" ALTER COLUMN "emailVerified" SET DEFAULT true`);
    if (await queryRunner.hasColumn('users', 'tokenVersion')) {
      await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "tokenVersion"`);
    }
  }
}
