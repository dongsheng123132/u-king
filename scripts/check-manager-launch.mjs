/** Browser binding checks with fake Tauri calls; native PTY behavior is checked separately. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');
import { mkdirSync } from 'node:fs';
const url = process.env.UKING_DEV_URL || 'https://fixture.invalid/';
const folder = 'C:/Users/demo/中文 项目 100% & !';
const tools = [
  { id: 'claude-code', name: 'Claude Code CLI', installed: true, launch_cmd: 'claude', launch_app: '', config_target: 'claude', kind: 'deep' },
  { id: 'hermes', name: 'Hermes Agent', installed: true, launch_cmd: 'hermes', launch_app: '', config_target: 'hermes', kind: 'deep' },
  { id: 'claude-app', name: 'Claude 桌面版', installed: true, launch_cmd: '', launch_app: 'claude-app', config_target: null, kind: 'standalone' },
  { id: 'kimi-code', name: 'Kimi Code', installed: false, launch_cmd: 'kimi', launch_app: '', config_target: null, kind: 'standalone' },
  { id: 'mimo-code', name: 'MiMo Code', installed: false, launch_cmd: 'mimo', launch_app: '', config_target: null, kind: 'standalone', target: 'https://mimo.mi.com/docs/zh-CN/tokenplan/integration/mimo-code' },
  { id: 'codebuddy-code', name: 'CodeBuddy Code', installed: false, launch_cmd: 'codebuddy', launch_app: '', config_target: null, kind: 'standalone' },
  { id: 'qoder-cn', name: 'Qoder CN CLI', installed: false, launch_cmd: 'qodercn', launch_app: '', config_target: null, kind: 'standalone' },
  { id: 'qwen-code', name: 'Qwen Code', installed: true, launch_cmd: 'qwen', launch_app: '', config_target: 'qwen', kind: 'standalone' },
  { id: 'crush', name: 'Crush', installed: true, launch_cmd: 'crush', launch_app: '', config_target: 'crush', kind: 'standalone' },
  { id: 'gemini-cli', name: 'Gemini CLI', installed: true, launch_cmd: 'gemini', launch_app: '', config_target: null, kind: 'standalone' },
  { id: 'grok-build', name: 'Grok Build', installed: true, launch_cmd: 'grok', launch_app: '', config_target: null, kind: 'standalone' },
  { id: 'harness-doctor', name: 'Harness Doctor', installed: true, launch_cmd: 'harness-doctor --target all --no-ports', launch_app: '', config_target: null, kind: 'utility' },
  { id: 'cline', name: 'Cline CLI', installed: true, launch_cmd: 'cline', launch_app: '', config_target: null, kind: 'standalone' },
  ...['codex', 'pi', 'antigravity-cli'].map(id => ({ id, name: id, installed: false, launch_cmd: id, launch_app: '', config_target: null, kind: 'standalone' })),
  ...['codex-app', 'workbuddy', 'uu-remote'].map(id => ({ id, name: id, installed: true, launch_cmd: '', launch_app: id, config_target: null, kind: 'standalone' })),
  ...['clawx'].map(id => ({ id, name: id, installed: false, launch_cmd: '', launch_app: id, config_target: null, kind: 'standalone' })),
].map(t => ({ action: 'install', target: '', ...t, launch_mode: t.launch_app ? 'gui_app' : 'embedded_pty', hidden: false, summary: t.name }));
const browser = await chromium.launch({ channel: process.env.UKING_TEST_CHANNEL });
const errors = [];
let page;
try {
  page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  if (!process.env.UKING_DEV_URL) {
    const dist = path.resolve('dist');
    await page.route('**/*', route => {
      const u = new URL(route.request().url());
      const file = path.resolve(dist, '.' + (u.pathname === '/' ? '/index.html' : decodeURIComponent(u.pathname)));
      if (u.origin !== 'https://fixture.invalid' || !file.startsWith(dist + path.sep)) return route.abort();
      return route.fulfill({ path: file });
    });
  }
  page.setDefaultTimeout(10000);
  page.setDefaultNavigationTimeout(30000);
  page.on('pageerror', e => errors.push(String(e)));
  await page.addInitScript(({ tools, folder }) => {
    localStorage.setItem('uking.seenGuide', '1');
    localStorage.setItem('uking.launchIn', 'ucli');
    localStorage.setItem('uking.launchFolders', JSON.stringify({ v: 1, items: [{ path: folder, usedAt: Date.now() }], lastByTool: { hermes: folder } }));
    window.testCalls = [];
    window.testTools = tools;
    const probe = { found: true, version: '1.2.3' };
    const driver = { active: { claude: 'official', hermes: 'xiapan' }, claude_own_key: true, claude_model: null, codex_model: null, hermes_model: 'demo-model', discovered: [], clawx_installed: false, extra_installed: { qwen: true, crush: true } };
    const invoke = async (cmd, args) => {
      window.testCalls.push({ cmd, args });
      switch (cmd) {
        case 'list_tasks': return [];
        case 'list_tools': return tools;
        case 'get_env': return { platform: 'windows', home_dir: 'C:/Users/demo', running_from_local: true, opened_dir: null };
        case 'get_driver_status': return driver;
        case 'get_device_key': return { key: 'sk-abc123', charged: true, balance: { text: 'demo' }, recharge_url: 'https://example.com/recharge' };
        case 'get_setup_state': return { has_tool: true, has_driver: true, charged: true, next_step: '', hint: '' };
        case 'check_update': return { current: '1.3.4', latest: '1.3.4', has_update: false, checked_ok: true };
        case 'instance_role': return { role: 'primary' };
        case 'produced_file_info': return { is_dir: true };
        case 'list_providers': return [];
        case 'detect_stack': return { node: probe, npm: probe, git: probe, claude: probe, codex: { found: false, version: null }, claude_desktop: true, codex_app: false, portable_node: false, system_proxy: null };
        case 'install_tool': {
          const tool = tools.find(t => t.id === args.toolId);
          if (tool) tool.installed = true;
          return { ok: true, tool: args.toolId, version: '1.2.3', attempts: 1, error: null };
        }
        case 'action_parity_call': {
          const id = args.request.action_id;
          let result = {};
          if (id === 'runtime.tool.inspect') result = { tools: tools.map(t => ({ tool_id: t.id, mode: t.launch_app ? 'gui_app' : 'embedded_pty' })) };
          if (id === 'runtime.tool.launch') {
            const tool = tools.find(t => t.id === args.request.input.tool_id);
            result = { next: tool.launch_app ? 'done' : 'embedded_pty', launch_cmd: tool.launch_cmd, message: 'started' };
          }
          if (id === 'runtime.provider.effective') result = { targets: [] };
          return { ok: true, version: 1, action_id: id, execution_id: 'demo', result };
        }
        case 'term_snapshot_pending': return {sessions:[
          {cwd:'D:/other',tool:'claude',cmd:'claude'},
          {cwd:folder,tool:'codex',cmd:'codex exec demo'},
        ]};
        case 'term_window_plan': return {cwd:folder, cmd:'hermes',ticket:'1',opening:false,live:[]};
        case 'term_open': return 'demo-pty';
        default: return cmd.startsWith('plugin:event|') ? 1 : null;
      }
    };
    window.__TAURI_INTERNALS__ = {
      invoke, convertFileSrc: p => 'https://asset.localhost/' + encodeURIComponent(p),
      transformCallback: cb => { const id = Math.floor(Math.random() * 1e9); window['_' + id] = cb; return id; },
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } }, plugins: {},
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => Promise.resolve() };
  }, { tools, folder });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.locator('h1', { hasText: '我的 AI' }).waitFor();
  assert.equal(await page.evaluate(() => window.testCalls.filter(c => c.args?.request?.action_id === 'runtime.tool.inspect').length), 0, 'Rendering launch buttons must not trigger a full health inspection');
  const tile = id => page.locator(`[data-testid="toolhub-tile"][data-tool-id="${id}"]`);
  for (const id of ['qwen-code', 'crush', 'gemini-cli', 'grok-build', 'harness-doctor', 'cline']) {
    await tile(id).waitFor({ state: 'visible' });
  }
  await page.getByTestId('toolhub-group-more').click();
  assert.equal(await page.getByTestId('toolhub-group-daily').count(), 0);
  assert.equal(await tile('clawx').count(), 0, 'ClawX must stay out of new installs');
  for (const id of ['kimi-code', 'mimo-code', 'codebuddy-code', 'qoder-cn']) {
    const icon = tile(id).locator('[data-icon-source="brand"] img');
    await icon.waitFor();
    await icon.evaluate(img => img.decode());
    assert.ok(await icon.evaluate(img => img.complete && img.naturalWidth > 0), `${id}: brand artwork must load locally`);
  }
  await tile('claude-code').click();
  await page.getByText('官方登录', { exact: true }).first().waitFor();
  await tile('hermes').dblclick();
  await page.getByTestId('launch-folder-dialog').waitFor();
  await page.getByRole('button', { name: '在这里打开', exact: true }).click();
  await page.waitForFunction(() => window.testCalls.some(c => c.cmd === 'open_terminal_window'));
  const launch = await page.evaluate(() => window.testCalls.find(c => c.cmd === 'open_terminal_window'));
  assert.deepEqual(launch.args, { cwd: folder, cmd: 'hermes' });
  await page.evaluate(() => localStorage.setItem('uking.launchIn', 'system'));
  await tile('hermes').dblclick();
  await page.getByTestId('launch-folder-dialog').waitFor();
  await page.getByRole('button', { name: '在这里打开', exact: true }).click();
  await page.waitForFunction(() => window.testCalls.some(c => c.cmd === 'term_open_external'));
  assert.deepEqual(await page.evaluate(() => window.testCalls.find(c => c.cmd === 'term_open_external').args), { cwd: folder, cmd: 'hermes' });
  assert.equal(await tile('codex-app').count(), 0);
  for (const id of ['claude-app', 'workbuddy', 'uu-remote']) {
    await tile(id).dblclick();
    await page.waitForFunction(tool => window.testCalls.some(c => c.cmd === 'action_parity_call' && c.args.request.action_id === 'runtime.tool.launch' && c.args.request.input.tool_id === tool), id);
    assert.equal(await page.getByTestId('launch-folder-dialog').count(), 0, id + ' should launch directly');
  }
  await tile('mimo-code').click();
  await page.getByTestId('toolhub-config-guide').click();
  await page.waitForFunction(() => window.testCalls.some(c => c.args?.url === 'https://mimo.mi.com/docs/zh-CN/tokenplan/integration/mimo-code'));
  await page.getByTestId('toolhub-batch-toggle').click();
  // Obsolete identifiers may still have guide links, but must not enter the install queue.
  assert.ok(await tile('mimo-code').isDisabled());
  const batch = ['codex', 'pi', 'antigravity-cli'];
  for (const id of batch) await tile(id).click();
  await page.getByTestId('toolhub-batch-install').click();
  await page.getByText('所选软件安装流程已结束。', { exact: false }).waitFor();
  const calls = await page.evaluate(() => window.testCalls);
  assert.deepEqual(calls.filter(c => c.cmd === 'install_tool').map(c => c.args.toolId), batch);
  assert.equal(calls.filter(c => c.cmd === 'apply_provider').length, 0, 'Batch install must preserve existing providers');
  for (const id of batch) assert.ok(await page.evaluate(key => window.testTools.find(tool => tool.id === key)?.installed, id), id + ' must be detected after installation');
  if (process.env.UKING_PREVIEW) {
    mkdirSync(process.env.UKING_PREVIEW, { recursive: true });
    await page.screenshot({ path: path.join(process.env.UKING_PREVIEW, 'install-result.png') });
  }
  await page.goto(url, { waitUntil:'domcontentloaded' });
  const restore = page.getByTestId('toolhub-term-restore');
  await restore.nth(1).waitFor();
  assert.equal(await page.evaluate(() => window.testCalls.some(c => c.cmd === 'term_open')),false);
  await restore.nth(1).evaluate(b => { b.click(); b.click(); });
  await page.waitForFunction(() => window.testCalls.some(c => c.cmd === 'term_open'));
  await page.getByTestId('toolhub-term-snapshot').waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(() => window.testCalls.filter(c => c.cmd === 'term_open').map(c => [c.args.cwd,c.args.initialCmd])),[[folder,null]]);
  assert.equal(await page.evaluate(() => window.testCalls.some(c => c.cmd === 'term_snapshot_consume' || c.cmd === 'term_write')),false);
  await page.goto(url + '?pane=terminal', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.testCalls.some(c => c.cmd === 'term_open'));
  const pty = await page.evaluate(() => window.testCalls.filter(c => c.cmd === 'term_open'));
  assert.equal(pty.length, 1, 'Only the final mount can consume a launch');
  assert.ok(pty.some(c => c.args.cwd === folder && c.args.initialCmd === 'hermes'), 'Terminal window must pass cwd and initial command to native PTY');
  assert.equal(errors.length, 0, errors.join('\n'));
  console.log('PASS: restored installed agents visible, retired tools preserved for existing users, official sign-in label, Hermes folder launch, desktop launch, ordered batch install, preserved config, terminal cwd and initial command');
} catch (error) {
  console.error('UI errors:', errors);
  console.error((await page?.textContent('body').catch(() => '') || '').slice(0, 1400));
  console.error(await page?.evaluate(() => window.testCalls?.slice(-8)).catch(() => []));
  throw error;
} finally {
  await browser.close();
}
