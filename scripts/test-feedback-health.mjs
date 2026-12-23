#!/usr/bin/env node
// 离线测试。仅访问本进程启动的环回服务，逐例验证 CLI 的退出码和输出。
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

const script = fileURLToPath(new URL('./check-feedback-health.mjs', import.meta.url));
const repo = 'demo/hidden-target';
const healthy = { ok: true, hasToken: true, reportsRepo: repo, landing: { ok: true, repo }, detail: 'hidden-detail' };
let reply;
let requests = 0;
const server = createServer((req, res) => {
  assert.equal(req.method, 'GET');
  assert.equal(req.url, '/healthz?deep=1');
  requests++;
  reply(res);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = String(server.address().port);
let passed = 0;
async function run(response, expected, env = {}) {
  reply = typeof response === 'function' ? response : res => res.end(JSON.stringify(response));
  const before = requests;
  const { error, stdout, stderr } = await new Promise(resolve => {
    execFile(process.execPath, [script], {
      timeout: 5000,
      env: { FEEDBACK_HEALTH_PORT: port, FEEDBACK_TIMEOUT_MS: '1500', ...env },
    }, (error, stdout, stderr) => resolve({ error, stdout, stderr }));
  });
  assert.equal(requests - before, response === null ? 0 : 1);
  assert.doesNotMatch(stdout + stderr, /hidden-|demo\/|hasToken|reportsRepo|at file:/);
  if (expected) {
    assert.equal(error?.code, 1);
    assert.equal(stdout, '');
    assert.match(stderr, /^::error title=Feedback health::反馈服务告警/);
    assert.match(stderr, expected);
  } else {
    assert.ifError(error);
    assert.equal(stderr, '');
    assert.match(stdout, /深度检查通过/);
  }
  passed++;
}

try {
  await run(healthy);
  await run(healthy, null, { FEEDBACK_EXPECTED_REPO: repo });
  await run({ ...healthy, ok: 'true' }, /未就绪/);
  await run({ ...healthy, hasToken: false }, /访问凭证/);
  await run({ ...healthy, landing: undefined }, /深度检查失败/);
  await run({ ...healthy, landing: { ok: false, repo } }, /深度检查失败/);
  await run({ ...healthy, landing: { ok: true, repo: 'demo/hidden-other' } }, /不匹配/);
  await run({ ...healthy, reportsRepo: '', landing: { ok: true, repo: '' } }, /缺失/);
  await run(healthy, /不匹配/, { FEEDBACK_EXPECTED_REPO: 'demo/hidden-pinned' });
  await run(res => res.writeHead(503).end('hidden-error'), /HTTP 503/);
  await run(res => res.writeHead(302, { Location: '/hidden-url' }).end(), /HTTP 302/);
  await run(res => res.end('hidden-invalid'), /JSON/);
  await run(res => res.end('x'.repeat(65537)), /过大/);
  await run(res => res.write('hidden-partial'), /超时/, { FEEDBACK_TIMEOUT_MS: '200' });
  await run(null, /配置无效/, { FEEDBACK_HEALTH_PORT: 'hidden-invalid' });
} finally {
  server.close();
}
await run(null, /无法连接/);
console.log(`反馈健康检查离线测试通过 ${passed} 项`);
