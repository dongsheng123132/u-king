// node website/verify-home.mjs （使用已安装的 Chrome 可设 PLAYWRIGHT_CHANNEL=chrome）
// 仅从 website/ 模拟站点根目录和 /uking/。所有请求由本地路由处理，不访问下载源。
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const latest = require('./version.json');
const stable = require('./stable-version.json');
const cases = [
  ['zh-CN', '/uking/', 1440, 'Windows NT 10.0; Win64; x64', 'U-King-Setup.exe'],
  ['en',    '/',       1280, 'Macintosh; Intel Mac OS X 14_0', '#mac'],
  ['zh-CN', '/',        390, 'iPhone; CPU iPhone OS 17_0 like Mac OS X', 'copy'],
  ['en',    '/uking/',  320, 'Linux; Android 13; Mobile', 'copy'],
  ['zh-CN', '/uking/', 1024, 'Windows NT 6.1; Win64; x64', '#oldwinHelp'],
];

// No real downloads, clipboard writes, or network requests.
async function checkDownloads(page) {
  await page.evaluate(() => {
    window.selected = [];
    document.addEventListener('click', event => {
      const link = event.target.closest('a[download]');
      if (link) {
        event.preventDefault();
        window.selected.push(link.href);
      }
    });
  });
  const probes = [];
  await page.route(/\.(exe|zip|dmg)$/, route => {
    assert.equal(route.request().method(), 'HEAD');
    const url = new URL(route.request().url());
    probes.push(url.hostname);
    const html = url.hostname === 'u-claw.org.cn';
    const ok = url.hostname === 'www.u-king.org' && url.pathname.endsWith('.exe');
    return route.fulfill({
      status: html || ok ? 200 : 404,
      headers: { 'Access-Control-Allow-Origin': '*', 'Content-Length': '42' },
      contentType: html ? 'text/html' : 'application/octet-stream',
    });
  });
  await page.locator('#primary').click();
  await page.waitForFunction(() => window.selected.length === 1);
  assert.equal(await page.evaluate(() => window.selected[0]), 'https://www.u-king.org/download/U-King-Setup.exe');
  assert.ok(probes.includes('u-claw.org.cn'), '应跳过返回 HTML 的下载线路');
  probes.length = 0;
  const zip = page.locator('#mac [data-file$=".zip"]');
  await zip.click();
  await page.waitForFunction(() => window.selected.length === 2);
  assert.equal(await page.evaluate(() => window.selected[1]), await zip.getAttribute('href'));
  assert.ok(probes.some(host => host.endsWith('.aliyuncs.com')), 'Mac ZIP 应尝试 OSS');
}

async function check(browser, [lang, prefix, width, device, action]) {
  const origin = prefix === '/' ? 'https://www.u-king.org' : 'https://www.u-claw.org.cn';
  const base = origin + prefix;
  const entry = base + (lang === 'en' ? 'en/' : '');
  const page = await browser.newPage({
    viewport: { width, height: 850 }, userAgent: `Mozilla/5.0 (${device})`,
    serviceWorkers: 'block', reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  function local(url) {
    if (!url.startsWith(base)) return null;
    const path = new URL(url).pathname.slice(prefix.length);
    const file = new URL('./' + path.replace(/(^|\/)$/, '$1index.html'), import.meta.url);
    return existsSync(file) ? fileURLToPath(file) : null;
  }
  await page.route('**/*', async route => {
    const url = route.request().url();
    const path = local(url);
    // On slow connections both manifests can queue behind the main image.
    if (width === 320 && /\/(stable-)?version\.json$/.test(url)) await delay(5500);
    if (path) return route.fulfill({ path });
    errors.push(url);
    return route.abort();
  });
  await page.goto(entry);
  const el = selector => page.locator(selector);
  const checkWidth = async () => assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth), width, '页面横向溢出',
  );
  assert.equal(await el('html').getAttribute('lang'), lang);
  await el('.release').filter({ hasText: latest.version }).waitFor();
  await checkWidth();
  const langPath = lang === 'en' ? 'en/' : '';
  const main = 'https://www.u-claw.org.cn/uking/' + langPath;
  const mirror = 'https://www.u-king.org/' + langPath;
  assert.equal(await el('link[rel=canonical]').getAttribute('href'), main);
  assert.equal(await el('meta[property="og:url"]').getAttribute('content'), main);
  assert.equal(await el('[data-site-mirror]').getAttribute('href'), prefix === '/' ? main : mirror);
  const links = await el('a[href]').evaluateAll(nodes => nodes.map(a => a.href));
  for (const href of new Set(links)) {
    const url = new URL(href);
    if (url.origin !== origin) continue;
    assert.ok(local(href), href);
    if (url.hash) assert.equal(await el(url.hash).count(), 1, href);
  }

  const primary = el('#primary');
  if (action === 'copy') {
    assert.match(await primary.innerText(), /复制|copy/i);
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async text => { window.copied = text; } },
    }));
    await primary.click();
    assert.equal(await page.evaluate(() => window.copied), await el('link[rel=canonical]').getAttribute('href'));
    await el('details.menu summary').click();
    await el('details.menu a[href="#download"]').waitFor();
    await checkWidth();
    await el('details.menu summary').click();
  } else if (action.startsWith('#')) {
    assert.equal(await primary.getAttribute('href'), action);
    assert.equal(await primary.getAttribute('data-file'), null);
  } else {
    assert.equal(await primary.getAttribute('data-file'), action);
    assert.ok((await primary.getAttribute('href')).endsWith('/' + action));
  }

  await el('.versions summary').click();
  await el('.versions [data-file="U-King.exe"]').waitFor();
  await checkWidth();
  await el('.versions a[href="#stable"]').click();
  await el('#stable[open]').waitFor();
  await el('[data-stable-version]').filter({ hasText: stable.version }).waitFor();
  for (const key of ['windows_setup', 'windows_portable', 'mac_dmg']) {
    const link = el(`[data-stable-file="${key}"]`);
    await link.waitFor();
    const { url, mirror } = stable.downloads[key];
    assert.ok([url, mirror].includes(await link.getAttribute('href')), key);
  }
  await checkWidth();
  await el('#setup').waitFor();
  await el('.controls button').click();
  await el('#connect').waitFor();
  assert.equal(await el('#setup').isVisible(), false);
  await el('.controls button').click();
  await el('#work').waitFor();
  await checkWidth();
  if (action === 'U-King-Setup.exe') await checkDownloads(page);
  assert.deepEqual(errors, []);
  await page.close();
}

const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
try {
  for (const row of cases) {
    console.log('检查', ...row);
    await check(browser, row);
  }
  console.log(`PASS  首页 ${cases.length} 项`);
} finally {
  await browser.close();
}
