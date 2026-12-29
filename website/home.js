// Both language pages load this script from the site root, including under /uking/.
(() => {
  const base = new URL('.', document.currentScript.src);
  const t = (zh, en) => document.documentElement.lang === 'en' ? en : zh;
  const find = selector => document.querySelector(selector);
  const all = selector => Array.from(document.querySelectorAll(selector));
  const primary = find('#primary');
  const note = find('#device-note');
  const cloud = 'https://u-claw-updates.oss-cn-shenzhen.aliyuncs.com/uking/';
  const mirrors = [
    'https://u-claw.org.cn/download/',
    'https://www.u-king.org/download/',
    'https://cloud.u-claw.org/download/',
  ];

  // A mirror should offer a way back to the primary site, not link to itself.
  const mirror = find('[data-site-mirror]');
  if (mirror && ['u-king.org', 'www.u-king.org'].includes(location.hostname)) {
    mirror.href = find('link[rel=canonical]').href;
    mirror.textContent = t('国内官网', 'Main site');
  }

  let timer;
  function notify(message) {
    clearTimeout(timer);
    find('#notice').textContent = message;
    timer = setTimeout(() => { find('#notice').textContent = ''; }, 3800);
  }

  async function copy(element, text) {
    try {
      await navigator.clipboard.writeText(text);
      notify(element === note
        ? t('链接已复制，请在电脑上打开', 'Link copied. Open it on your computer.')
        : t('已复制安装命令', 'Command copied'));
    } catch {
      if (element === note) {
        note.hidden = false;
        note.textContent = text;
      }
      window.getSelection().selectAllChildren(element);
      notify(t('已选中文字，请手动复制', 'Text selected. Copy it manually.'));
    }
  }
  for (const button of all('[data-copy]')) {
    button.hidden = false;
    const code = document.getElementById(button.dataset.copy);
    button.addEventListener('click', () => copy(code, code.textContent));
  }

  function setPrimary(href, title) {
    primary.href = href;
    delete primary.dataset.file;
    find('#primary span').textContent = title;
  }
  const ua = navigator.userAgent;
  if (/Android|iPhone|iPad|Mobile/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) {
    setPrimary('#download', t('复制下载链接', 'Copy link'));
    const icon = find('#primary use');
    icon.setAttribute('href', icon.getAttribute('href').replace('#download', '#copy'));
    primary.addEventListener('click', event => {
      event.preventDefault();
      copy(note, find('link[rel=canonical]').href);
    });
  } else if (/Macintosh|Mac OS X/.test(ua)) {
    setPrimary('#mac', t('安装 macOS 版', 'Get for macOS'));
  } else if (/Windows NT (5\.|6\.[0-3])/.test(ua)) {
    setPrimary('#oldwinHelp', t('系统版本不支持', 'Unsupported Windows'));
    note.hidden = false;
    note.textContent = t('请升级到 Windows 10 或 11 后再安装。', 'Upgrade to Windows 10 or 11 before installing.');
  } else if (!/Windows/.test(ua)) {
    setPrimary('#download', t('免费下载', 'Free download'));
  }

  for (const dropdown of all('details.dropdown')) {
    document.addEventListener('click', event => {
      if (!dropdown.contains(event.target) || event.target.closest('a')) dropdown.open = false;
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && dropdown.open) {
        dropdown.open = false;
        dropdown.querySelector('summary').focus();
      }
    });
    dropdown.addEventListener('focusout', event => {
      if (event.relatedTarget && !dropdown.contains(event.relatedTarget)) dropdown.open = false;
    });
  }

  const steps = all('.steps a');
  const examples = all('.window article');
  const next = find('.controls button');
  let active = 0;
  function showStep(index) {
    active = index;
    steps.forEach((step, n) => {
      examples[n].hidden = index !== n;
      if (index === n) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
    });
    find('#count').textContent = (index + 1) + ' / ' + steps.length;
    next.firstChild.textContent = index === steps.length - 1 ? t('再看一次', 'Start over') : t('下一步', 'Next step');
  }
  steps.forEach((step, index) => step.addEventListener('click', event => {
    event.preventDefault();
    showStep(index);
    if (matchMedia('(max-width: 800px)').matches) find('.stage').scrollIntoView({ block: 'nearest' });
  }));
  next.addEventListener('click', () => showStep((active + 1) % steps.length));
  find('.controls').hidden = false;
  find('.window').setAttribute('aria-live', 'polite');
  showStep(0);

  function reveal(hash) {
    const target = document.getElementById(hash.slice(1));
    if (target instanceof HTMLDetailsElement) target.open = true;
    if (examples.includes(target)) showStep(examples.indexOf(target));
  }
  for (const a of all('a[href^="#"]')) a.addEventListener('click', () => reveal(a.hash));
  window.addEventListener('hashchange', () => reveal(location.hash));
  reveal(location.hash);

  async function request(url, method, ms) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), ms);
    try {
      const res = await fetch(url, { method, cache: 'no-store', signal: controller.signal });
      if (!res.ok || /text\/html/i.test(res.headers.get('content-type'))) return null;
      return method === 'HEAD' ? res : await res.json();
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  // If a manifest is missing, the static download links and manifest link still work.
  // Background requests can queue behind the hero image on slow connections.
  const manifestTimeout = 30000;
  request(new URL('version.json', base), 'GET', manifestTimeout).then(data => {
    if (data?.version) all('[data-version]').forEach(el => { el.textContent = 'v' + data.version; });
  });
  request(new URL('stable-version.json', base), 'GET', manifestTimeout).then(data => {
    if (!data?.version || !data.downloads) return;
    find('[data-stable-version]').textContent = 'v' + data.version;
    for (const link of all('[data-stable-file]')) {
      const entry = data.downloads[link.dataset.stableFile];
      const url = [entry?.url, entry?.mirror].find(value =>
        typeof value === 'string' && [cloud, ...mirrors].some(root => value.startsWith(root + 'stable/')));
      if (url) link.href = url;
      else link.hidden = true;
    }
    find('.archives').hidden = false;
  });

  // A cross-origin opaque response cannot distinguish a package from a 404.
  // Prefer the local mirror when available. Always retain the direct link as fallback.
  let choosing = false;
  for (const link of all('[data-file]')) {
    link.addEventListener('click', async event => {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (choosing) return;
      choosing = true;
      const file = link.dataset.file;
      const sources = file.endsWith('.dmg') ? [...mirrors] : [cloud, ...mirrors];
      const local = sources.findIndex(root => new URL(root).origin === location.origin);
      if (local > 0) sources.unshift(...sources.splice(local, 1));
      notify(t('正在检查下载线路…', 'Checking download mirrors…'));
      let url = link.href;
      for (const root of sources) {
        const response = await request(root + file, 'HEAD', 1800);
        if (response && response.headers.get('content-length') !== '0') {
          url = root + file;
          break;
        }
      }
      choosing = false;
      notify(t('正在请求下载 ', 'Requesting ') + file);
      const download = document.createElement('a');
      download.href = url;
      download.download = file;
      document.body.append(download);
      download.click();
      download.remove();
    });
  }
})();
