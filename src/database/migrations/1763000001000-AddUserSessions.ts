import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 按设备撤销会话。
 *
 * access / refresh / reauth 令牌都带 sid；每次请求由 JwtStrategy 检查会话未撤销且未过期。
 * 这样撤销某一个设备的会话不会影响其它设备，而 tokenVersion 仍然保留为全局失效开关。
 *
 * 与 1763000000000 一样保持幂等：开发库 `synchronize: true` 可能已经建过这张表。
 */
export class AddUserSessions1763000001000 implements MigrationInterface {
  name = 'AddUserSessions1763000001000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('user_sessions'))) {
      await queryRunner.query(`
        CREATE TABLE "user_sessions" (
          "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
          "userId" uuid NOT NULL,
          "userAgent" character varying(500),
          "ip" character varying(64),
          "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
          "lastUsedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
          "expiresAt" TIMESTAMP WITH TIME ZONE NOT NULL,
          "revokedAt" TIMESTAMP WITH TIME ZONE,
          "revokeReason" character varying(50),
          CONSTRAINT "PK_user_sessions" PRIMARY KEY ("id")
        )
      `);
    }

    const table = await queryRunner.getTable('user_sessions');
    if (
      table &&
      !table.indices.some(
        (index) => index.columnNames.length === 1 && index.columnNames[0] === 'userId',
      )
    ) {
      await queryRunner.query(
        `CREATE INDEX "IDX_user_sessions_userId" ON "user_sessions" ("userId")`,
      );
    }

    if (
      table &&
      !table.foreignKeys.some(
        (fk) => fk.columnNames.includes('userId') && fk.referencedTableName === 'users',
      )
    ) {
      await queryRunner.query(
        `ALTER TABLE "user_sessions" ADD CONSTRAINT "FK_user_sessions_user" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE`,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('user_sessions'))) {
      return;
    }
    const table = await queryRunner.getTable('user_sessions');
    if (
      table?.foreignKeys.some(
        (fk) => fk.columnNames.includes('userId') && fk.referencedTableName === 'users',
      )
    ) {
      await queryRunner.query(`ALTER TABLE "user_sessions" DROP CONSTRAINT "FK_user_sessions_user"`);
    }
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_user_sessions_userId"`);
    await queryRunner.query(`DROP TABLE "user_sessions"`);
  }
}
