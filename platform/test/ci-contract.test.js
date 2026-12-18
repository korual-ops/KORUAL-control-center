/* CI가 조용히 약해지지 않도록 워크플로와 스크립트 계약을 고정한다.
 * 워크플로 YAML을 직접 고칠 수 없는 환경에서도 테스트 실행·커버리지 기준·
 * 빌드 산출물 검증이 빠지면 이 테스트가 먼저 실패한다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('platform build runs tests with coverage floors before build', () => {
  const pkg = JSON.parse(read('../package.json'));
  assert.match(pkg.scripts.build, /npm test/);
  assert.match(pkg.scripts.test, /run-platform-tests\.mjs/);
  const runner = read('../../scripts/run-platform-tests.mjs');
  assert.match(runner, /--test-coverage-lines=90/);
  assert.match(runner, /--test-coverage-branches=75/);
  assert.match(runner, /--test-coverage-functions=85/);
});

test('KORUAL Platform CI builds from platform/ with upload-artifact', () => {
  const yml = read('../../.github/workflows/korual-platform-ci.yml');
  assert.match(yml, /working-directory: platform/);
  assert.match(yml, /run: npm run build/);
  assert.match(yml, /actions\/upload-artifact@v4/);
  assert.match(yml, /path: platform\/dist/);
});

test('Node.js CI runs root tests including platform tests and smoke test', () => {
  const rootPkg = JSON.parse(read('../../package.json'));
  assert.match(rootPkg.scripts.test, /platform\/test\/\*\.test\.js/);
  assert.match(rootPkg.scripts.test, /api-smoke-test\.mjs/);
  const yml = read('../../.github/workflows/node.js.yml');
  assert.match(yml, /run: npm test/);
});
