import fs from 'node:fs/promises';
import ts from 'typescript';
import path from 'node:path';
import fg from 'fast-glob';

const repositoryRoot = path.resolve(import.meta.dirname, '..');
const coreGlobs = ['src/**/*.{ts,tsx}', 'electron/**/*.{ts,tsx,cts}'];
const coreFiles = await fg(coreGlobs, { cwd: repositoryRoot, absolute: true, onlyFiles: true });

const fixtureMarkers = [
  'wan-jie-zhu-shen',
  '万劫铸身',
  '江砚',
  '人间武库',
  '断星远征',
  'high-wuxia',
  'million-word-sixth-volume',
  'million-word-seventh-volume',
];

type Violation = { file: string; rule: string; marker: string; line: number };
const violations: Violation[] = [];

for (const file of coreFiles) {
  const content = await fs.readFile(file, 'utf8');
  const relative = path.relative(repositoryRoot, file);
  const lines = content.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    for (const marker of fixtureMarkers) {
      if (line.includes(marker))
        violations.push({ file: relative, rule: 'fixture-marker-in-core', marker, line: index + 1 });
    }
    if (/from\s+['"][^'"]*\bscripts\//.test(line) || /import\s*\(\s*['"][^'"]*\bscripts\//.test(line)) {
      violations.push({
        file: relative,
        rule: 'core-imports-fixture-script',
        marker: line.trim(),
        line: index + 1,
      });
    }
    if (/['"][^'"]*workspaces\/[^'"]+['"]/.test(line)) {
      violations.push({
        file: relative,
        rule: 'hardcoded-workspace-path-in-core',
        marker: line.trim(),
        line: index + 1,
      });
    }
  }
}

// A void callback may typecheck even when one branch merely returns the
// handler itself. Such a button looks enabled but never invokes the action.
const config = ts.readConfigFile(path.join(repositoryRoot, 'tsconfig.json'), ts.sys.readFile);
if (config.error) throw new Error('无法读取界面类型配置');
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repositoryRoot);
const app = ts.createProgram(parsed.fileNames, parsed.options);
const checker = app.getTypeChecker();
function inspectEvent(node: ts.Node) {
  if (
    ts.isJsxAttribute(node) &&
    ts.isIdentifier(node.name) &&
    /^on[A-Z]/.test(node.name.text) &&
    node.initializer &&
    ts.isJsxExpression(node.initializer) &&
    node.initializer.expression
  ) {
    const signatureType = checker.getTypeAtLocation(node.initializer.expression);
    for (const signature of signatureType.getCallSignatures()) {
      const value = checker.getAwaitedType(checker.getReturnTypeOfSignature(signature));
      if (!value || !(value.isUnion() ? value.types : [value]).some((item) => item.getCallSignatures().length))
        continue;
      const source = node.getSourceFile();
      violations.push({
        file: path.relative(repositoryRoot, source.fileName),
        rule: 'event-returns-callback',
        marker: node.name.text,
        line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
      });
    }
  }
  ts.forEachChild(node, inspectEvent);
}
for (const file of coreFiles) {
  if (!file.endsWith('.tsx')) continue;
  const source = app.getSourceFile(file);
  if (!source) throw new Error('界面文件未参加检查 ' + file);
  inspectEvent(source);
}
const report = {
  checkedAt: new Date().toISOString(),
  coreRoots: ['src', 'electron'],
  files: coreFiles.length,
  fixtureMarkers,
  violations,
  boundary: {
    core: '通用运行时、数据模型、Agent桥接、Observer、Git与恢复能力',
    projectData: '作品名、人物、题材、卷章、正典、规则与任务保存在各自Git仓库',
    fixtures: 'scripts与workspaces可包含专用真实验收项目，但不得成为核心运行依赖',
  },
};

process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
if (violations.length > 0) {
  process.stderr.write('通用核心审计失败，请检查作品数据边界与界面事件处理。\n');
  process.exitCode = 2;
}
