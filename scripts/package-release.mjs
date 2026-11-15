// 构建 Node.js 运行包：release/koharu-<version>/
// 用法：node scripts/package-release.mjs [--no-build]
// 产物只含编译后的 dist、运行时配置目录、生产 package.json 与 lockfile；
// 若仓库根目录存在 front_dist/dist（或 front_dist 本身含 index.html），
// 会复制到发布包的 frontend/dist 下。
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
const noBuild = process.argv.includes('--no-build');

const step = (message) => console.log(`\n[release] ${message}`);

function copy(src, dest) {
  fs.cpSync(src, dest, { recursive: true });
}

function emptyDir(relative) {
  fs.mkdirSync(path.join(outDir, relative), { recursive: true });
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

if (!noBuild) {
  step('nest build');
  const nestBin = path.join(root, 'node_modules', '@nestjs', 'cli', 'bin', 'nest.js');
  execFileSync(process.execPath, [nestBin, 'build'], { cwd: root, stdio: 'inherit' });
}

step(`清理 ${path.relative(root, outDir)}`);
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

step('复制 dist');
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

step('复制前端 dist');
const frontendCandidates = [
  { src: path.join(root, 'front_dist', 'dist'), label: 'front_dist/dist' },
  { src: path.join(root, 'front_dist'), label: 'front_dist' },
  { src: path.join(root, 'frontend_dist', 'dist'), label: 'frontend_dist/dist' },
  { src: path.join(root, 'frontend_dist'), label: 'frontend_dist' },
];
const frontendSource = frontendCandidates.find(({ src }) => fs.existsSync(src));
if (frontendSource) {
  const target = path.join(outDir, 'frontend', 'dist');
  fs.rmSync(target, { recursive: true, force: true });
  copy(frontendSource.src, target);
  console.log(`  使用 ${frontendSource.label}`);
} else {
  console.warn('[release] 未找到 front_dist/dist（或 front_dist / frontend_dist），frontend/dist 保持为空');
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
