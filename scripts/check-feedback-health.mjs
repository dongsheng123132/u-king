#!/usr/bin/env node
// 在接收服务所在机器或已建立本地转发的 CI 上运行 node scripts/check-feedback-health.mjs。
// 可用 FEEDBACK_HEALTH_PORT 和 FEEDBACK_TIMEOUT_MS 调整端口与总时限。
// 生产监控建议用私有环境变量 FEEDBACK_EXPECTED_REPO 固定预期落点，避免配置与探测结果一起漂移。
import { get } from 'node:http';

function diagnose(data, expected) {
  if (data?.ok !== true) return '服务未就绪';
  if (data.hasToken !== true) return '服务缺少访问凭证';
  if (data.landing?.ok !== true) return '反馈落点深度检查失败';
  const repo = data.reportsRepo;
  if (typeof repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repo) ||
      data.landing.repo !== repo || (expected !== undefined && expected !== repo)) {
    return '反馈落点缺失或不匹配';
  }
}

async function check() {
  const port = Number(process.env.FEEDBACK_HEALTH_PORT ?? 13300);
  const timeout = Number(process.env.FEEDBACK_TIMEOUT_MS ?? 15000);
  if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      !Number.isInteger(timeout) || timeout < 1 || timeout > 2147483647) {
    return '端口或超时配置无效';
  }

  // 只访问环回地址，不跟随跳转。总时限覆盖连接、响应头和正文。
  return new Promise((resolve) => {
    const req = get({ host: '127.0.0.1', port, path: '/healthz?deep=1', agent: false }, (res) => {
      if (res.statusCode !== 200) {
        resolve(`健康接口返回 HTTP ${res.statusCode}`);
        res.destroy();
        return;
      }
      let size = 0;
      const chunks = [];
      res.on('error', () => resolve('读取响应失败'));
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > 65536) {
          resolve('健康响应过大');
          res.destroy();
        } else chunks.push(chunk);
      });
      res.on('end', () => {
        try {
          resolve(diagnose(JSON.parse(Buffer.concat(chunks).toString()), process.env.FEEDBACK_EXPECTED_REPO));
        } catch {
          resolve('健康响应不是有效 JSON');
        }
      });
    });
    const timer = setTimeout(() => {
      resolve('深度检查超时');
      req.destroy();
    }, timeout);
    req.on('error', () => resolve('无法连接反馈服务'));
    req.on('close', () => clearTimeout(timer));
  });
}

// 仅输出固定分类和数字状态码，原始报文、错误及配置不进入 CI 日志。
const failure = await check().catch(() => '检查执行失败');
if (failure) {
  console.error(`::error title=Feedback health::反馈服务告警，${failure}`);
  process.exitCode = 1;
} else {
  console.log('反馈服务深度检查通过');
}
