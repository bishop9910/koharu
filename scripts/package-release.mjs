// 构建 Node.js 运行包：release/koharu-<version>/
// 用法：node scripts/package-release.mjs [--no-build] [--skip-frontend]
//
// 默认流程：
//   1. 前端子模块：缺 node_modules 时 pnpm install --frozen-lockfile
//   2. 前端检查：pnpm type-check
//   3. 前端构建：pnpm build-only（产物 frontend/dist）
//   4. 后端构建：nest build
//   5. 组装 release/koharu-<version>/ 与 tar.gz
//
// --no-build        跳过前端检查/构建与 nest build，直接使用现有 frontend/dist 与 dist
// --skip-frontend   完全不处理前端（发布包中的 frontend/dist 为空）
// 服务器上执行 pnpm install --prod 后 node dist/main.js 即可运行。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const releaseRoot = path.join(root, 'release');
const folderName = `koharu-${pkg.version}`;
const outDir = path.join(releaseRoot, folderName);
const archive = path.join(releaseRoot, `${folderName}.tar.gz`);
const frontendRoot = path.join(root, 'frontend');
const frontendDist = path.join(frontendRoot, 'dist');
const noBuild = process.argv.includes('--no-build');
const skipFrontend = process.argv.includes('--skip-frontend');

const step = (message) => console.log(`\n[release] ${message}`);

function copy(src, dest) {
  fs.cpSync(src, dest, { recursive: true });
}

function emptyDir(relative) {
  fs.mkdirSync(path.join(outDir, relative), { recursive: true });
}

function pnpm(args) {
  // Windows 上 pnpm 是 pnpm.cmd，需要 shell 才能解析。
  execFileSync('pnpm', args, {
    cwd: frontendRoot,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
}

function sizeOf(target) {
  const stat = fs.statSync(target);
  if (!stat.isDirectory()) return stat.size;
  return fs
    .readdirSync(target, { withFileTypes: true })
    .reduce((total, entry) => total + sizeOf(path.join(target, entry.name)), 0);
}

function mb(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

if (!skipFrontend && !noBuild) {
  step('前端：检查子模块');
  if (!fs.existsSync(path.join(frontendRoot, 'package.json'))) {
    console.error('[release] 未找到 frontend/package.json，前端子模块未初始化。');
    console.error('[release] 首次打包前请执行：git submodule update --init --recursive');
    process.exit(1);
  }
  if (!fs.existsSync(path.join(frontendRoot, 'node_modules'))) {
    step('前端：安装依赖');
    pnpm(['install', '--frozen-lockfile']);
  }
  step('前端：类型检查');
  pnpm(['type-check']);
  step('前端：构建');
  pnpm(['build-only']);
}

if (!noBuild) {
  step('nest build');
  const nestBin = path.join(root, 'node_modules', '@nestjs', 'cli', 'bin', 'nest.js');
  execFileSync(process.execPath, [nestBin, 'build'], { cwd: root, stdio: 'inherit' });
}

step(`清理 ${path.relative(root, outDir)}`);
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

step('复制 dist');
if (!fs.existsSync(path.join(root, 'dist'))) {
  console.error('[release] 未找到 dist，请先执行 pnpm build');
  process.exit(1);
}
copy(path.join(root, 'dist'), path.join(outDir, 'dist'));

step('创建运行时目录');
for (const dir of [
  'configs',
  'uploads/images',
  'uploads/image_cache',
  'uploads/avatars',
  'logs',
  'adminInfo',
  'frontend/dist',
]) {
  emptyDir(dir);
}

if (!skipFrontend) {
  step('复制前端 dist');
  if (fs.existsSync(frontendDist)) {
    const target = path.join(outDir, 'frontend', 'dist');
    fs.rmSync(target, { recursive: true, force: true });
    copy(frontendDist, target);
    console.log('  使用 frontend/dist');
  } else {
    console.warn('[release] 未找到 frontend/dist，发布包中的前端为空');
    console.warn('[release] 请执行 pnpm type-check && pnpm build-only，或去掉 --no-build');
  }
}

const exampleConfig = path.join(root, 'configs', 'config.example.yaml');
if (fs.existsSync(exampleConfig)) {
  copy(exampleConfig, path.join(outDir, 'configs', 'config.example.yaml'));
}

step('复制部署文档与 OpenAPI');
for (const file of ['README_deploy.md']) {
  const src = path.join(root, file);
  if (fs.existsSync(src)) copy(src, path.join(outDir, file));
}
for (const file of ['openapi.json', 'openapi.yaml', '04-data-model.md']) {
  const src = path.join(root, 'docs', file);
  if (fs.existsSync(src)) {
    emptyDir('docs');
    copy(src, path.join(outDir, 'docs', file));
  }
}

step('生成生产 package.json');
const releasePkg = {
  name: pkg.name,
  version: pkg.version,
  description: pkg.description,
  author: pkg.author,
  private: true,
  license: pkg.license,
  type: pkg.type,
  engines: { node: '>=22' },
  scripts: {
    start: 'node dist/main.js',
    'start:prod': 'node dist/main.js',
    'migration:run': 'typeorm migration:run -d dist/database/data-source.js',
    'migration:revert': 'typeorm migration:revert -d dist/database/data-source.js',
    'migration:show': 'typeorm migration:show -d dist/database/data-source.js',
  },
  dependencies: pkg.dependencies,
};
fs.writeFileSync(
  path.join(outDir, 'package.json'),
  `${JSON.stringify(releasePkg, null, 2)}\n`,
  'utf8',
);

step('复制 pnpm-lock.yaml');
copy(path.join(root, 'pnpm-lock.yaml'), path.join(outDir, 'pnpm-lock.yaml'));

step('生成 tar.gz');
let archived = false;
try {
  fs.rmSync(archive, { force: true });
  // Windows 10+ 与 Linux 都自带 tar；不引入额外打包依赖。
  execFileSync('tar', ['-czf', archive, '-C', releaseRoot, folderName], {
    stdio: 'inherit',
  });
  archived = true;
} catch (error) {
  console.warn(`[release] tar 打包失败，保留目录版本：${error.message}`);
}

step('完成');
console.log(`  目录：${path.relative(root, outDir)}（${mb(sizeOf(outDir))}）`);
if (archived && fs.existsSync(archive)) {
  console.log(`  压缩包：${path.relative(root, archive)}（${mb(fs.statSync(archive).size)}）`);
}
console.log('\n服务器解压后：');
console.log('  pnpm install --prod --frozen-lockfile');
console.log('  cp configs/config.example.yaml configs/config.yaml   # 修改数据库与 token.key');
console.log('  pnpm migration:run   # 数据库需要时');
console.log('  pnpm start');
