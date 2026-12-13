import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const roots = ['src', 'scripts', 'tests'];
const sourceExtensions = new Set(['.js', '.mjs', '.cjs']);

function collectSourceFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return collectSourceFiles(fullPath);
    return entry.isFile() && sourceExtensions.has(path.extname(entry.name)) ? [fullPath] : [];
  });
}

function resolveRelativeSpecifier(fromFile, specifier, kind) {
  const target = path.resolve(path.dirname(fromFile), specifier);
  if (fs.existsSync(target) && fs.statSync(target).isFile()) return target;

  if (kind === 'require') {
    for (const extension of ['.js', '.json', '.node', '.cjs']) {
      if (fs.existsSync(target + extension) && fs.statSync(target + extension).isFile()) return target + extension;
    }
    for (const extension of ['.js', '.json', '.node', '.cjs']) {
      const index = path.join(target, 'index' + extension);
      if (fs.existsSync(index) && fs.statSync(index).isFile()) return index;
    }
  }
  return null;
}

function findRelativeImports(source) {
  const imports = [];
  const patterns = [
    { kind: 'static import/export', regex: /\b(?:import|export)\s+(?:[^;]*?\s+from\s*)?(['"])(\.{1,2}\/[^'"]+)\1/g },
    { kind: 'dynamic import()', regex: /\bimport\s*\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g },
    { kind: 'require()', regex: /\brequire\s*\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g }
  ];

  for (const { kind, regex } of patterns) {
    for (const match of source.matchAll(regex)) imports.push({ kind, specifier: match[2] });
  }
  return imports;
}

test('all static, dynamic, and CommonJS relative imports resolve in src, scripts, and tests', () => {
  const files = roots.flatMap(collectSourceFiles);
  const failures = [];

  for (const file of files) {
    // This file contains intentional import() snippets as string fixtures, not executable imports.
    if (file === path.join('tests', 'static.test.mjs')) continue;
    const source = fs.readFileSync(file, 'utf8');
    for (const { kind, specifier } of findRelativeImports(source)) {
      if (!resolveRelativeSpecifier(file, specifier, kind === 'require()' ? 'require' : 'esm')) {
        failures.push(file + ' [' + kind + '] -> ' + specifier);
      }
    }
  }

  assert.deepEqual(failures, [], 'Broken relative imports found:\n' + failures.join('\n'));
});
