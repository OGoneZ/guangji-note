/* Configuration acceptance: no request reaches a real service or personal library. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('./browser.cjs');
const base = process.env.FRONTEND_URL || 'http://127.0.0.1:3015';
(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: Number(process.env.UX_WIDTH || 1440), height: 1000 } });
    const errors = [], writes = [];
    page.on('pageerror', error => errors.push(error.message));
    const remote = { url: '', protocol: 'custom', model: '', language: '', timeout: 1800, timestamps: false, diarization: false, trust_env: true, chunk_seconds: 60, max_upload_bytes: 8388608, api_key_configured: false };
    const ai = { providers: [], default_provider_id: '', default_model_name: '', note_style: '', ready: false, transcriber: { type: 'remote-asr', whisper_model_size: 'tiny', available_types: [{value:'remote-asr',label:'自部署 ASR（远程）'}, {value:'fast-whisper',label:'本地 Whisper'}], whisper_model_sizes: ['tiny','base'], remote } };
    let discoverFails = false;
    await page.route('**/api/**', async route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      const body = req.method() === 'GET' || path.endsWith('/transcriber/test') ? {} : req.postDataJSON();
      if (req.method() !== 'GET') writes.push({ path, body });
      let data = {};
      if (path.endsWith('/items/settings-origin')) data = { id: 'settings-origin', kind: 'video', title: '配置后返回原内容', platform: 'bilibili', author: '', created_at: '2026-11-10', tags: [], collections: [], source_url: 'https://example.invalid/video', archive_status: 'none', note_status: 'failed', transcript_status: 'none', progress: { anchor: {} }, personal_note: { content: '' } };
      else if (path.endsWith('/jobs')) data = [{ id: 'failed-note', kind: 'note', status: 'failed', attempts: 1, max_attempts: 3, error_code: 'model_not_configured', error_message: '请配置模型服务' }];
      else if (/\/(notes|assets|chapters|ask)$/.test(path)) data = [];
      else if (path.endsWith('/providers/discover')) {
        if (discoverFails) return route.fulfill({ status: 400, json: { code: 'discovery_failed', msg: '列表接口不支持，仍可手动输入模型并测试调用。' } });
        data = { models: ['model-a', 'model-b'] };
      } else if (path.endsWith('/providers/test')) data = { tested: true, model: body.model_name };
      else if (path.endsWith('/settings/providers') && req.method() === 'POST') {
        const provider = { id: 'custom-one', name: body.name, type: 'custom', base_url: body.base_url, configured: true, enabled: true, models: body.model_names };
        ai.providers.push(provider); ai.ready = true;
        if (body.set_default) { ai.default_provider_id = provider.id; ai.default_model_name = body.model_name; }
        data = provider;
      } else if (path.endsWith('/providers/custom-one') && req.method() === 'PATCH') {
        const p = ai.providers[0];
        if (body.base_url) p.base_url = body.base_url;
        if (body.model_names) p.models = body.model_names;
        if (body.enabled !== undefined) p.enabled = body.enabled;
        data = p;
      } else if (path.endsWith('/settings/ai')) data = ai;
      else if (path.endsWith('/settings/transcriber') && req.method() === 'PUT') { ai.transcriber.type = body.transcriber_type; ai.transcriber.whisper_model_size = body.whisper_model_size; if (body.remote) ai.transcriber.remote = { ...body.remote, api_key: undefined, api_key_configured: true }; data = ai.transcriber; }
      else if (path.endsWith('/transcriber/test')) data = { text: '你好，这是测试音频。', timestamps_available: true };
      else if (path.endsWith('/preferences')) data = { archive_on_collect: true, note_on_collect: false, note_style: '' };
      else if (path.endsWith('/facets')) data = { total: 0, archived: 0, starred: 0, later: 0, trashed: 0, tags: [], collections: [], platforms: [] };
      else if (path.endsWith('/storage')) data = { archived_files: 0, archived_bytes: 0, free_bytes: 10000000, max_height: 1080, archive_label: '隔离测试目录' };
      else if (path.endsWith('/platforms')) data = [];
      else if (path.endsWith('/proxy')) data = { enabled: false, url: '', effective: '' };
      else if (path.endsWith('/settings/status')) data = { health: { ffmpeg: true }, deploy: {} };
      else if (path.endsWith('/trash/preview')) data = { items: 0, files: 0, bytes: 0, snapshot: '' };
      else if (path.endsWith('/transcriber/models')) data = { models: [] };
      return route.fulfill({ json: { code: 0, msg: 'success', data } });
    });
    await page.goto(base + '/settings');
    await page.getByRole('button', { name: '添加模型服务', exact: true }).click();
    const form = page.locator('#ai form');
    await form.getByLabel('服务地址（Endpoint）').fill('https://models.example/v1');
    await form.getByLabel('API Key', { exact: true }).fill('test-key');
    await form.getByRole('button', { name: '获取模型列表' }).click();
    await form.getByText('发现 2 个模型', { exact: false }).waitFor();
    discoverFails = true;
    await form.getByRole('button', { name: '获取模型列表' }).click();
    await form.getByRole('alert').filter({ hasText: '手动输入' }).waitFor();
    await form.getByRole('combobox', { name: '模型名称', exact: true }).fill('manual-chat');
    await form.getByRole('button', { name: '测试模型', exact: true }).click();
    await form.getByRole('status').filter({ hasText: '调用成功' }).waitFor();
    assert.equal(writes.filter(x => x.path.endsWith('/settings/providers')).length, 0, 'probes never create saved providers');
    await form.getByRole('button', { name: '加入模型列表' }).click();
    assert.equal(await form.getByRole('combobox', { name: '模型名称', exact: true }).inputValue(), 'manual-chat', 'adding a model retains the choice for save-and-use');
    await form.getByRole('button', { name: '保存并使用' }).click();
    await page.getByRole('button', { name: '编辑服务' }).waitFor();
    assert.equal(ai.default_model_name, 'manual-chat');
    await page.getByRole('button', { name: '编辑服务' }).click();
    assert.equal(await form.getByLabel('API Key', { exact: true }).inputValue(), '', 'saved secrets are never echoed');
    await form.getByLabel('服务地址（Endpoint）').fill('https://changed.example/v1');
    await form.getByRole('button', { name: '保存服务', exact: true }).click();
    await page.getByText('https://changed.example/v1', { exact: true }).waitFor();
    const asr = page.locator('#transcriber');
    await asr.getByRole('combobox', { name: '接口协议', exact: true }).click();
    await page.getByRole('option', { name: /OpenAI 兼容转写接口/ }).click();
    await asr.getByLabel('转写地址（Endpoint）').fill('https://asr.example/v1/audio/transcriptions');
    await asr.getByLabel('模型名称', { exact: true }).fill('whisper-1');
    await asr.getByLabel('API Key（可选）').fill('asr-test-key');
    await asr.getByText('高级转写配置', { exact: true }).click();
    await asr.getByLabel('识别语言').fill('zh');
    await asr.getByLabel('请求超时（秒）').fill('120');
    await asr.getByLabel('请求句子时间戳').check();
    await asr.getByLabel('测试音频', { exact: true }).setInputFiles({ name: 'sample.wav', mimeType: 'audio/wav', buffer: Buffer.from('isolated sample') });
    await asr.getByRole('button', { name: '测试连接与转写' }).click();
    await asr.getByRole('status').filter({ hasText: '你好，这是测试音频' }).waitFor();
    assert.equal(writes.filter(x => x.path.endsWith('/settings/transcriber')).length, 0, 'testing does not save ASR drafts');
    await asr.getByRole('button', { name: '保存转写配置' }).click();
    await asr.getByRole('status').filter({ hasText: '转写配置已保存' }).waitFor();
    await page.reload();
    await asr.getByLabel('转写地址（Endpoint）').waitFor();
    assert.equal(await asr.getByLabel('转写地址（Endpoint）').inputValue(), 'https://asr.example/v1/audio/transcriptions');
    assert.equal(await asr.getByLabel('API Key（可选）').inputValue(), '');
    assert.equal(await asr.getByLabel('模型名称', { exact: true }).inputValue(), 'whisper-1');
    assert.equal(ai.transcriber.remote.language, 'zh');
    assert.equal(ai.transcriber.remote.timeout, 120);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'settings fit viewport');
    fs.mkdirSync('/tmp/guangji-ux-acceptance', { recursive: true });
    await page.screenshot({ path: `/tmp/guangji-ux-acceptance/settings-${process.env.UX_WIDTH || 1440}.png`, fullPage: true });
    // Repair links retain the content origin through settings category changes.
    await page.goto(base + '/items/settings-origin');
    await page.getByRole('link', { name: '配置模型服务', exact: true }).click();
    await page.getByRole('link', { name: '返回内容', exact: true }).waitFor();
    assert.ok(page.url().endsWith('/settings#ai'));
    await page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: '语音转写', exact: true }).click();
    await page.waitForFunction(() => location.hash === '#transcriber');
    await page.getByRole('link', { name: '返回内容', exact: true }).click();
    await page.waitForURL('**/items/settings-origin');
    assert.deepEqual(errors, []);
    console.log('PASS settings: discovery/manual fallback, test-before-save, default model, endpoint editing, ASR test/persistence, secrets, viewport');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
