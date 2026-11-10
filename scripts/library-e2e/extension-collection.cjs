/* Load the production Chromium extension against a temporary local API. */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('./browser.cjs');

const extension = path.resolve(__dirname, '../../guangji_extension/extension');
const sourceUrl = 'https://www.xiaohongshu.com/explore/fixture';
const articleUrl = 'https://mp.weixin.qq.com/s/fixture';
const item = { id: 'test-item', title: '小红书测试内容', platform: 'xiaohongshu', archive_status: 'none', note_status: 'none' };
const requests = [];
let finish = false;
const server = http.createServer(async (request, response) => {
  let raw = '';
  for await (const chunk of request) raw += chunk;
  const endpoint = new URL(request.url, 'http://localhost').pathname;
  let data = {};
  if (endpoint.endsWith('/items/preview')) {
    data = { kind: 'link', platform: 'xiaohongshu', existing: requests.length ? item : null };
  } else if (endpoint.endsWith('/settings/ai')) {
    data = { ready: true, providers: [{
      id: 'fixture-provider', name: '演示模型', enabled: true, configured: true,
      models: ['fixture-model'],
      model_details: [{ id: 1, model_name: 'fixture-model', provider_id: 'fixture-provider' }],
    }] };
  } else if (endpoint.endsWith('/collections')) {
    data = [{ id: 'test-folder', name: '稍后整理' }];
  } else if (endpoint.endsWith('/items') && request.method === 'POST') {
    const input = JSON.parse(raw);
    requests.push(input);
    const content = input.url === articleUrl ? { ...item, id: 'wechat-test', title: '公众号测试文章' } : item;
    data = { item: content, created: requests.length === 1 || input.url === articleUrl, jobs: input.archive ? [{ status: 'queued' }] : [], warnings: [] };
  } else if (endpoint.endsWith('/jobs')) {
    data = [
      { kind: 'archive', status: finish ? 'ready' : 'running', progress: { percent: 42 } },
      { kind: 'archive', status: 'failed', error_message: '旧任务失败' },
    ];
  }
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ code: 0, data }));
});

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const context = await chromium.launchPersistentContext('', {
    headless: true,
    args: ['--headless=new', `--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 8000 });
    const id = new URL(worker.url()).host;
    await worker.evaluate(async (backendUrl) => {
      const deadline = Date.now() + 5000;
      while (!chrome.storage && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
      await chrome.storage.local.set({
        'guangji-settings': JSON.stringify({
          backendUrl, libraryUrl: backendUrl + '/library-web', archiveOnCollect: true,
          noteOnCollect: true, archiveQuality: '720p', providerId: 'fixture-provider', modelName: 'fixture-model',
        }),
      });
    }, origin);
    await context.route('https://www.xiaohongshu.com/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<title>小红书测试内容</title>' }));
    await context.route('https://mp.weixin.qq.com/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<title>公众号测试文章</title>' }));
    const source = context.pages()[0] ?? await context.newPage();
    await source.goto(sourceUrl);
    await source.locator('#guangji-extension').waitFor({ state: 'attached' });

    await source.bringToFront();
    const session = await context.newCDPSession(source);
    await worker.evaluate(() => chrome.action.openPopup());
    const { targetInfos } = await session.send('Target.getTargets');
    const target = targetInfos.find(target => target.url === `chrome-extension://${id}/dist/popup/index.html`);
    assert.ok(target, 'Chrome opens the actual action popup');
    const { sessionId } = await session.send('Target.attachToTarget', { targetId: target.targetId });
    let commandId = 0;
    const pending = new Map();
    session.on('Target.receivedMessageFromTarget', event => {
      if (event.sessionId !== sessionId) return;
      const message = JSON.parse(event.message);
      const resolve = pending.get(message.id);
      if (resolve) { pending.delete(message.id); resolve(message); }
    });
    async function command(method, params = {}) {
      const id = ++commandId;
      const result = new Promise(resolve => pending.set(id, resolve));
      await session.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) });
      const response = await result;
      assert.equal(response.error, undefined, JSON.stringify(response.error));
      return response.result;
    }
    async function evaluate(expression) {
      const result = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
      return result.result?.value;
    }
    async function waitFor(expression) {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        if (await evaluate(expression)) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error('Popup condition timed out: ' + expression + '\n' + await evaluate('document.body.innerText'));
    }
    async function click(label) {
      const position = await evaluate(`(() => {
        const button = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === ${JSON.stringify(label)});
        if (!button || button.disabled) return null;
        const rect = button.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      })()`);
      assert.ok(position, 'Enabled popup button: ' + label);
      await command('Input.dispatchMouseEvent', { type: 'mousePressed', ...position, button: 'left', clickCount: 1 });
      await command('Input.dispatchMouseEvent', { type: 'mouseReleased', ...position, button: 'left', clickCount: 1 });
    }
    await waitFor("document.body.innerText.includes('小红书测试内容') && !!document.querySelector('[role=combobox]')");
    await evaluate("document.querySelector('[role=combobox]').click()");
    await waitFor("[...document.querySelectorAll('[role=option]')].some(option => option.textContent.trim() === '稍后整理')");
    await evaluate("[...document.querySelectorAll('[role=option]')].find(option => option.textContent.trim() === '稍后整理').click()");
    await waitFor("[...document.querySelectorAll('button')].some(button => button.textContent.trim() === '收藏当前页' && !button.disabled)");
    await click('收藏当前页');
    await waitFor("!![...document.querySelectorAll('a')].find(link => link.textContent.trim() === '打开这条收藏')");
    assert.equal(await evaluate("document.querySelector('[role=status] a').href"), origin + '/library-web/items/test-item');
    assert.deepEqual(requests[0], {
      url: sourceUrl, title: '小红书测试内容', collection_ids: ['test-folder'],
      archive: true, note: true, style: 'minimal', quality: '720p',
      provider_id: 'fixture-provider', model_name: 'fixture-model',
    });
    await waitFor("document.body.innerText.includes('保存本地副本 · 42%')");
    finish = true;
    await waitFor("document.body.innerText.includes('已收藏 · 后台处理完成')");
    await waitFor("document.body.innerText.includes('打开已有收藏')");
    await click('加入所选收藏夹');
    await waitFor("document.querySelector('[role=status]')?.textContent.includes('这条内容已在收藏库')");
    assert.equal(requests[1].archive, false);
    assert.equal(requests[1].note, false);
    assert.deepEqual(requests[1].collection_ids, ['test-folder']);

    await source.goto(articleUrl);
    await source.locator('#guangji-extension').waitFor({ state: 'attached' });
    const cdp = await context.newCDPSession(source);
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const findHost = node => node.attributes?.includes('guangji-extension') ? node
      : node.children?.map(findHost).find(Boolean);
    const host = findHost(root);
    assert.ok(host?.shadowRoots?.length, 'production content script injects a shadow root');
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: host.shadowRoots[0].nodeId, selector: 'button' });
    const { model } = await cdp.send('DOM.getBoxModel', { nodeId });
    await source.mouse.click((model.border[0] + model.border[4]) / 2, (model.border[1] + model.border[5]) / 2);
    const deadline = Date.now() + 8000;
    while (requests.length < 3 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(requests[2]?.url, articleUrl);
    assert.equal(requests[2]?.archive, true);
    assert.equal(requests[2]?.note, true);
    const sidepanel = await context.newPage();
    const panelErrors = [];
    sidepanel.on('pageerror', error => panelErrors.push(error.message));
    await sidepanel.goto(`chrome-extension://${id}/dist/sidepanel/index.html`);
    await sidepanel.getByRole('link', { name: '打开这条收藏' }).waitFor();
    assert.equal(await sidepanel.getByRole('link', { name: '打开这条收藏' }).getAttribute('href'),
      origin + '/library-web/items/wechat-test');
    await sidepanel.getByText('已收藏 · 后台处理完成', { exact: true }).waitFor();
    assert.deepEqual(panelErrors, []);
    if (process.env.BRAND_SCREENSHOTS) {
      const directory = path.resolve(process.env.BRAND_SCREENSHOTS);
      fs.mkdirSync(directory, { recursive: true });
      const options = await context.newPage();
      await options.setViewportSize({ width: 1120, height: 860 });
      await options.goto(`chrome-extension://${id}/dist/options/index.html`);
      await options.getByText('已加载 1 个可用供应商', { exact: true }).waitFor();
      await options.screenshot({ path: path.join(directory, 'extension.png') });
    }
    console.log('Installed Chromium extension: popup, collection options, duplicate, task progress, item link, sidepanel and WeChat content button passed.');
  } finally {
    await context.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => server.close());
