import { extractFile, listPackage } from '@electron/asar';
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import ts from 'typescript';

// Inspect the actual archive. Renderer dependencies are bundled by Vite.
// Only main-process and preload imports require installed packages at run time.
export function auditPackage(archive, root) {
  const files = new Set(listPackage(archive).map((file) => file.replaceAll('\\', '/').replace(/^\/+/, '')));
  const requireFile = (name) => {
    if (!files.has(name)) throw new Error('安装包缺少文件 ' + name);
  };
  const manifest = JSON.parse(extractFile(archive, 'package.json'));
  if (manifest.scripts || manifest.devDependencies) throw new Error('安装包误带开发配置');
  const expected = [
    manifest.main,
    'dist-electron/electron/preload/index.cjs',
    'dist/index.html',
    'dist/icon.svg',
    'dist/river.svg',
    'assets/icon.png',
  ];
  for (const file of readdirSync(path.join(root, 'dist/assets'))) expected.push('dist/assets/' + file);
  expected.forEach(requireFile);
  for (const dependency of Object.keys(manifest.dependencies))
    requireFile('node_modules/' + dependency + '/package.json');

  for (const name of files) {
    if (
      !/^(?:node_modules|dist|dist-electron|assets)(?:\/|$)|^package\.json$/.test(name) ||
      /\.map$/.test(name)
    )
      throw new Error('安装包出现非运行时内容 ' + name);
    if (name.startsWith('node_modules/') || name === 'package.json') continue;
    const compiled = path.join(root, name);
    if (!existsSync(compiled)) throw new Error('安装文件无构建来源 ' + name);
    if (!statSync(compiled).isFile()) continue;
    const bytes = extractFile(archive, name);
    if (!bytes.equals(readFileSync(compiled))) throw new Error('安装内容与本次构建不一致 ' + name);
    if (!name.startsWith('dist-electron/')) continue;
    const source = name
      .slice('dist-electron/'.length)
      .replace(/\.cjs$/, '.cts')
      .replace(/\.js$/, '.ts');
    if (!/^(?:electron\/|src\/shared\/).+\.c?ts$/.test(source) || !existsSync(path.join(root, source)))
      throw new Error('安装包存在已删除或未纳入主进程的模块 ' + name);
    for (const { fileName: specifier } of ts.preProcessFile(bytes.toString('utf8'), true, true).importedFiles) {
      if (isBuiltin(specifier) || specifier === 'electron') continue;
      if (specifier.startsWith('.')) {
        requireFile(path.posix.join(path.posix.dirname(name), specifier));
        continue;
      }
      const dependency = specifier
        .split('/')
        .slice(0, specifier.startsWith('@') ? 2 : 1)
        .join('/');
      if (!Object.hasOwn(manifest.dependencies, dependency))
        throw new Error(name + ' 引用了未声明的运行依赖 ' + dependency);
    }
  }
  return { entries: files.size, bytes: statSync(archive).size };
}

export default function verifyPackage({ appOutDir, packager }) {
  const archive = path.join(packager.getResourcesDir(appOutDir), 'app.asar');
  const result = auditPackage(archive, packager.projectDir);
  console.log('叙舟安装包校验通过，' + result.entries + ' 个条目，' + result.bytes + ' 字节。');
}
