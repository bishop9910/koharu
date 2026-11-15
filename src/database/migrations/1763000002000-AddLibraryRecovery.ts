import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 图库恢复密钥。
 *
 * library_secrets 额外保存 recoverySalt / recoveryHash / recoveryKeys：
 * recoveryKey 是独立于图库密码的第二把根密钥，用它再包裹一份数据密钥。
 * 当 adminInfo/info.json 的图库密码丢失或与数据库不一致时，超级管理员可以用
 * recoveryKey 解出数据密钥并重新设置图库密码，不需要重加密图片。
 *
 * 与 1763000000000 / 1763000001000 一样保持幂等：开发库 `synchronize: true`
 * 可能已经按实体建过这些列。
 */
export class AddLibraryRecovery1763000002000 implements MigrationInterface {
  name = 'AddLibraryRecovery1763000002000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('library_secrets', 'recoverySalt'))) {
      await queryRunner.query(
        `ALTER TABLE "library_secrets" ADD "recoverySalt" character varying(64)`,
      );
    }
    if (!(await queryRunner.hasColumn('library_secrets', 'recoveryHash'))) {
      await queryRunner.query(
        `ALTER TABLE "library_secrets" ADD "recoveryHash" character varying(255)`,
      );
    }
    if (!(await queryRunner.hasColumn('library_secrets', 'recoveryKeys'))) {
      await queryRunner.query(
        `ALTER TABLE "library_secrets" ADD "recoveryKeys" jsonb NOT NULL DEFAULT '[]'::jsonb`,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasColumn('library_secrets', 'recoveryKeys')) {
      await queryRunner.query(`ALTER TABLE "library_secrets" DROP COLUMN "recoveryKeys"`);
    }
    if (await queryRunner.hasColumn('library_secrets', 'recoveryHash')) {
      await queryRunner.query(`ALTER TABLE "library_secrets" DROP COLUMN "recoveryHash"`);
    }
    if (await queryRunner.hasColumn('library_secrets', 'recoverySalt')) {
      await queryRunner.query(`ALTER TABLE "library_secrets" DROP COLUMN "recoverySalt"`);
    }
  }
}
