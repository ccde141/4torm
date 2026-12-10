import { copyFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));

function emittedModules(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return emittedModules(file);
    return entry.isFile() && entry.name.endsWith('.js') ? [file] : [];
  });
}

// tsc's bundler resolution accepts source imports without extensions. Preserve the
// emitted file layout and make those specifiers explicit for native Node ESM.
for (const file of emittedModules(dist)) {
  const content = readFileSync(file, 'utf8');
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const replacements = [];
  function visit(node) {
    const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
      : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
    if (specifier && ts.isStringLiteral(specifier) && /^\.\.?\//.test(specifier.text) && !path.extname(specifier.text)) {
      const stem = path.resolve(path.dirname(file), specifier.text);
      const suffix = existsSync(`${stem}.js`) ? '.js' : existsSync(path.join(stem, 'index.js')) ? '/index.js' : undefined;
      if (!suffix) throw new Error(`Compiled ESM import cannot be resolved in ${path.relative(dist, file)}: ${specifier.text}`);
      replacements.push({ at: specifier.end - 1, suffix });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (!replacements.length) continue;
  let output = content;
  for (const { at, suffix } of replacements.reverse()) {
    output = output.slice(0, at) + suffix + output.slice(at);
  }
  writeFileSync(file, output);
}

copyFileSync(new URL('../src/engine/conversation/baseline.md', import.meta.url), path.join(dist, 'engine/conversation/baseline.md'));
