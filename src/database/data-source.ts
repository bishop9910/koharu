// src/database/data-source.ts
import 'reflect-metadata';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DataSource } from 'typeorm';
import loadConfig from '../common/config/configuration.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const config = loadConfig();
const db = config.database.postgres;

/**
 * 供 TypeORM CLI 使用的数据源（不经过 Nest 容器）。
 *
 * 运行前先 `pnpm build`，然后：
 *   pnpm migration:run
 *   pnpm migration:revert
 *
 * 生产环境 `synchronize` 必须为 false，表结构只通过 migrations 变更。
 */
export default new DataSource({
  type: 'postgres',
  host: db.host,
  port: db.port,
  username: db.username,
  password: db.password,
  database: db.database,
  entities: [path.join(here, '..', '**', '*.entity.js')],
  migrations: [path.join(here, 'migrations', '*.js')],
  synchronize: false,
  logging: db.logging,
});
