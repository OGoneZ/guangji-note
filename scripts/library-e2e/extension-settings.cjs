/* Production extension settings against a disposable in-process API. */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('./browser.cjs');
const extension = path.resolve(__dirname, '../../guangji_extension/extension');
const remote = { url: '', protocol: 'custom', model: '', language: '', timeout: 1800, timestamps: false, diarization: false, trust_env: true, chunk_seconds: 60, max_upload_bytes: 8388608 };
const ai = { providers: [], default_provider_id: '', default_model_name: '', ready: false, transcriber: { type: 'remote-asr', whisper_model_size: 'tiny', available_types: [{ value: 'remote-asr', label: 'ASR' }], whisper_model_sizes: [], remote } };
const writes = [];
const server = http.createServer(async (request, response) => {
  let raw = ''; for await (const chunk of request) raw += chunk;
  const endpoint = new URL(request.url, 'http://localhost').pathname;
  let data = {};
  const input = raw.startsWith('{') ? JSON.parse(raw) : {};
  if (request.method !== 'GET') writes.push({ endpoint, input, raw, type: request.headers['content-type'] });
  if (endpoint.endsWith('/settings/ai')) {
    if (request.method === 'PATCH') Object.assign(ai, input);
    data = ai;
  } else if (endpoint.endsWith('/providers/discover')) {
    response.writeHead(400, { 'Content-Type': 'application/json' });
    return response.end(JSON.stringify({ code: 'unsupported', msg: '列表接口不支持，仍可手动输入模型并测试调用。' }));
  } else if (endpoint.endsWith('/providers/test')) data = { tested: true, model: input.model_name };
  else if (endpoint.endsWith('/settings/providers')) {
    const provider = { id: 'custom', name: input.name, base_url: input.base_url, type: 'custom', enabled: true, configured: true, models: [input.model_name], model_details: [{ id: 1, provider_id: 'custom', model_name: input.model_name }] };
    ai.providers.push(provider); ai.ready = true; data = provider;
    if (input.set_default) { ai.default_provider_id = provider.id; ai.default_model_name = input.model_name; }
  } else if (endpoint.endsWith('/settings/transcriber')) {
    ai.transcriber.type = input.transcriber_type;
    ai.transcriber.remote = { ...input.remote, api_key: undefined, api_key_configured: true };
    data = ai.transcriber;
  } else if (endpoint.endsWith('/transcriber/test')) data = { text: '扩展转写测试成功', timestamps_available: true };
  else if (endpoint.endsWith('/transcriber/models')) data = { whisper: [], mlx_whisper: [], mlx_available: false };
  else if (endpoint.endsWith('/platforms')) data = [];
  else if (endpoint.endsWith('/settings/status')) data = { health: {}, deploy: { backend: {}, cuda: {}, whisper: {}, ffmpeg: {} } };
  response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ code: 0, data }));
});
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let context;
  try {
    context = await chromium.launchPersistentContext('', { headless: true, args: ['--headless=new', `--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 10000 });
    const id = new URL(worker.url()).host;
    await worker.evaluate(async backendUrl => { await chrome.storage.local.set({ 'guangji-settings': JSON.stringify({ backendUrl, providerId: '', modelName: '' }) }); }, `http://127.0.0.1:${server.address().port}`);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => { errors.push(error.message); console.error('PAGE', error.message); });
    await page.goto(`chrome-extension://${id}/dist/options/index.html`);
    const nav = page.getByRole('navigation');
    await nav.getByRole('button', { name: '模型服务' }).click();
    await page.getByRole('button', { name: '新增', exact: true }).click();
    await page.getByLabel('Endpoint', { exact: true }).fill('https://custom.example/v1');
    await page.getByLabel('API Key', { exact: true }).fill('isolated-key');
    await page.getByRole('button', { name: '获取模型列表' }).click();
    await page.getByRole('alert').filter({ hasText: '手动输入' }).waitFor();
    await page.getByPlaceholder('选择模型或手动输入模型 ID').fill('manual-model');
    await page.getByRole('button', { name: '测试模型', exact: true }).click();
    await page.getByRole('status').filter({ hasText: '模型调用成功' }).waitFor();
    assert.equal(ai.providers.length, 0, 'draft probes do not save');
    await page.getByRole('button', { name: '创建', exact: true }).click();
    await page.getByRole('button', { name: '设为默认' }).waitFor();
    assert.equal(ai.providers[0].name, 'custom.example');
    await page.getByRole('button', { name: '设为默认' }).click();
    await page.getByRole('status').filter({ hasText: '网页与此扩展' }).waitFor();
    assert.equal(ai.default_model_name, 'manual-model');
    await nav.getByRole('button', { name: '语音转写' }).click();
    await page.getByRole('combobox', { name: '接口协议', exact: true }).click();
    await page.getByRole('option', { name: /OpenAI 兼容转写接口/ }).click();
    await page.getByLabel('转写地址（Endpoint）').fill('https://asr.example/v1/audio/transcriptions');
    await page.getByLabel('API Key（可选）').fill('isolated-asr-key');
    await page.getByLabel('模型名称', { exact: true }).fill('whisper-1');
    await nav.getByRole('button', { name: '模型服务' }).click();
    await nav.getByRole('button', { name: '语音转写' }).click();
    assert.equal(await page.getByLabel('模型名称', { exact: true }).inputValue(), 'whisper-1', 'switching sections preserves unsaved draft');
    await page.getByLabel('测试音频', { exact: true }).setInputFiles({ name: 'sample.wav', mimeType: 'audio/wav', buffer: Buffer.from('isolated sound') });
    await page.getByRole('button', { name: '测试连接与转写' }).click();
    await page.getByRole('status').filter({ hasText: '扩展转写测试成功' }).waitFor();
    assert.ok(writes.find(x => x.endpoint.endsWith('/transcriber/test')).type.includes('multipart/form-data; boundary='));
    await page.getByRole('button', { name: '保存转写配置' }).click();
    await page.getByRole('status').filter({ hasText: '后续任务使用新配置' }).waitFor();
    await page.reload();
    await nav.getByRole('button', { name: '语音转写' }).click();
    await page.getByLabel('转写地址（Endpoint）').waitFor();
    assert.equal(await page.getByLabel('转写地址（Endpoint）').inputValue(), 'https://asr.example/v1/audio/transcriptions');
    assert.equal(await page.getByLabel('API Key（可选）').inputValue(), '');
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      fs.mkdirSync('/tmp/guangji-ux-acceptance', { recursive: true });
      await page.screenshot({ path: `/tmp/guangji-ux-acceptance/extension-settings-${width}.png` });
      const picker = page.getByRole('combobox', { name: '接口协议', exact: true });
      await picker.click();
      const menu = page.getByRole('listbox');
      const rect = await menu.boundingBox();
      assert.ok(rect.x >= 0 && rect.x + rect.width <= width + 1 && rect.y >= 0 && rect.y + rect.height <= 1001);
      await page.screenshot({ animations: 'disabled', path: `/tmp/guangji-ux-acceptance/extension-select-${width}.png` });
      await picker.press('Escape');
      assert.equal(await page.getByRole('listbox').count(), 0);
      assert.equal(await page.locator('select:visible, datalist').count(), 0);
      assert.equal(await page.evaluate(() => /[\u{1F300}-\u{1FAFF}\u{FE0F}]/u.test(document.body.innerText)), false);
    }
    assert.deepEqual(errors, []);
    console.log('PASS production extension settings: custom model discovery fallback, inference test, shared defaults, ASR test/save/reload, draft retention, responsive navigation');
  } finally { if (context) await context.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
