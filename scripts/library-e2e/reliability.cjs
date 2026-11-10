/* Isolated fault and save-race regression. No requests reach the real backend. */
const assert = require('node:assert/strict');
const { chromium } = require('./browser.cjs');
const base = process.env.FRONTEND_URL || 'http://127.0.0.1:3015';
const item = {
  id: 'reliability', kind: 'video', title: '可靠性示例', platform: 'bilibili', author: '示例作者',
  created_at: '2026-11-10T10:00:00Z', tags: [], collections: [], source_url: 'https://example.com/video',
  archive_status: 'none', note_status: 'ready', transcript_status: 'ready', duration_seconds: 120,
  progress: { anchor: {} }, personal_note: { content: '已保存的想法' },
};

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(8000);
    const errors = [], writes = [];
    page.on('pageerror', error => errors.push(error.message));
    let failing = '/notes', kind = 'video', savedThought = item.personal_note.content;
    let failSave = false, slowSave = false, finishSave;
    let downloading = false, downloadReads = 0;
    await page.route('**/api/**', async route => {
      const request = route.request(), path = new URL(request.url()).pathname;
      if (request.method() !== 'GET') writes.push(path);
      if (failing && path.endsWith(failing)) return route.fulfill({ status: 503, json: { code: 'unavailable', msg: '隔离测试读取失败' } });
      let data = {};
      if (path.endsWith('/note') && request.method() === 'PUT') {
        if (failSave) return route.fulfill({ status: 503, json: { code: 'save_failed', msg: '隔离测试保存失败' } });
        const submitted = request.postDataJSON().content;
        if (slowSave) await new Promise(resolve => { finishSave = resolve; });
        savedThought = submitted;
        data = { content: submitted };
      } else if (/\/items\/(reliability|second)$/.test(path)) {
        data = { ...item, id: path.split('/').pop(), kind, archive_status: kind === 'article' ? 'ready' : 'none', personal_note: { content: path.endsWith('/second') ? '第二条收藏' : savedThought } };
      } else if (path.endsWith('/items')) data = { items: [], next_cursor: null, total: 0 };
      else if (path.endsWith('/notes')) data = [{ id: 'v1', created_at: item.created_at, is_default: true }];
      else if (path.endsWith('/notes/v1')) data = { content: '# 已恢复的笔记正文' };
      else if (path.endsWith('/transcript')) data = { source: 'platform-subtitles', timestamps_trusted: true, full_text: '已恢复的逐字稿', segments: [] };
      else if (path.endsWith('/chapters')) data = [{ start: 0, title: '已恢复的章节' }];
      else if (path.endsWith('/ask')) data = [];
      else if (path.endsWith('/article')) data = { item_id: item.id, title: '已恢复的文章', site: '示例站点', reading_seconds: 60, archived_at: item.created_at, blocks: [{ id: 'p1', type: 'paragraph', text: '这是一段恢复后可以阅读的正文。' }] };
      else if (/\/(jobs|assets|annotations|collections)$/.test(path)) data = [];
      else if (path.endsWith('/facets')) data = { total: 0, starred: 0, later: 0, archived: 0, trashed: 0, tags: [], collections: [], platforms: [] };
      else if (path.endsWith('/queue')) data = { jobs: [], counts: { active: 0, attention: 0, history: 0 }, next_offset: null };
      else if (path.endsWith('/settings/ai')) data = { providers: [], ready: false, default_provider_id: '', default_model_name: '', note_style: '', transcriber: { type: 'fast-whisper', whisper_model_size: 'tiny', available_types: [{ value: 'fast-whisper', label: '本地 Whisper' }] } };
      else if (path.endsWith('/transcriber/models/download')) { downloading = true; data = {}; }
      else if (path.endsWith('/transcriber/models')) { if (downloading) downloadReads++; data = { models: [{ model_size: 'tiny', downloaded: downloading && downloadReads >= 3, downloading: downloading && downloadReads < 3, failed: false }] }; }
      else if (path.endsWith('/preferences')) data = { archive_on_collect: true, note_on_collect: false, note_style: '' };
      else if (path.endsWith('/storage')) data = { archived_files: 0, archived_bytes: 0, free_bytes: 1000000, max_height: 1080, archive_label: '示例归档' };
      else if (path.endsWith('/platforms')) data = [];
      else if (path.endsWith('/settings/status')) data = { health: {}, deploy: {} };
      else if (path.endsWith('/trash/preview')) data = { items: 0, files: 0, bytes: 0, snapshot: '' };
      return route.fulfill({ json: { code: 0, msg: 'success', data } });
    });
    const retry = message => page.getByRole('alert').filter({ hasText: message }).getByRole('button', { name: '重试', exact: true });
    await page.goto(base + '/items/reliability');
    await retry('笔记列表').waitFor();
    assert.equal(await page.getByRole('button', { name: '生成 AI 笔记', exact: true }).count(), 0);
    failing = ''; await retry('笔记列表').click();
    await page.getByRole('heading', { name: '已恢复的笔记正文' }).waitFor();
    failing = '/notes/v1'; await page.reload();
    await retry('笔记正文').waitFor();
    failing = ''; await retry('笔记正文').click();
    await page.getByRole('heading', { name: '已恢复的笔记正文' }).waitFor();
    for (const [tab, endpoint, marker] of [['逐字稿', '/transcript', '已恢复的逐字稿'], ['章节', '/chapters', '已恢复的章节'], ['问答', '/ask', '还没有提问。']]) {
      failing = endpoint;
      await page.getByRole('tab', { name: tab, exact: true }).click();
      await retry(tab === '问答' ? '问答记录' : tab).waitFor();
      assert.equal(await page.getByRole('button', { name: '生成逐字稿', exact: true }).count(), 0);
      failing = ''; await retry(tab === '问答' ? '问答记录' : tab).click();
      await page.getByText(marker, { exact: false }).first().waitFor();
    }
    assert.deepEqual(writes, [], 'reading retries never enqueue generation');
    kind = 'article'; failing = '/article'; await page.reload();
    await retry('正文').waitFor();
    assert.equal(await page.getByRole('link', { name: '打开原文', exact: true }).count(), 1);
    failing = ''; await retry('正文').click();
    await page.getByRole('heading', { name: '已恢复的文章' }).waitFor();

    kind = 'video'; await page.reload();
    const editor = page.locator('#video-inline-note');
    await editor.fill('刷新也不会丢失的草稿');
    await page.reload(); await editor.waitFor();
    assert.equal(await editor.inputValue(), '刷新也不会丢失的草稿');
    await page.goto(base + '/items/second'); await editor.waitFor();
    assert.equal(await editor.inputValue(), '第二条收藏');
    await page.goto(base + '/items/reliability'); await editor.waitFor();
    assert.equal(await editor.inputValue(), '刷新也不会丢失的草稿');
    failSave = true; await page.getByRole('button', { name: '保存想法', exact: true }).click();
    await page.getByText('保存失败，草稿已保存在此设备，请重试', { exact: true }).waitFor();
    await page.reload(); await editor.waitFor();
    assert.equal(await editor.inputValue(), '刷新也不会丢失的草稿');
    failSave = false; slowSave = true;
    await page.getByRole('button', { name: '保存想法', exact: true }).click();
    await page.getByRole('button', { name: '保存中…', exact: true }).waitFor();
    await editor.fill('保存过程中继续输入的内容');
    assert.ok(finishSave); finishSave();
    await page.getByRole('button', { name: '保存想法', exact: true }).waitFor();
    await page.reload(); await editor.waitFor();
    assert.equal(await editor.inputValue(), '保存过程中继续输入的内容');
    slowSave = false; await page.getByRole('button', { name: '保存想法', exact: true }).click();
    await page.getByText('已保存到收藏库', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('guangji.personal-note.draft:')).length), 0);

    // Returning to the old server value while a different value is saving is
    // a real edit. It must survive both the response and switching items.
    for (const switchItem of [false, true]) {
      const baseline = savedThought;
      await editor.fill('正在保存的另一个版本');
      slowSave = true; finishSave = undefined;
      await page.getByRole('button', { name: '保存想法', exact: true }).click();
      await page.getByRole('button', { name: '保存中…', exact: true }).waitFor();
      await editor.fill(baseline);
      if (switchItem) {
        await page.evaluate(() => { history.pushState({}, '', '/items/second'); dispatchEvent(new PopStateEvent('popstate')); });
        await page.waitForFunction(() => document.querySelector('#video-inline-note')?.value === '第二条收藏');
      }
      assert.ok(finishSave); finishSave();
      await page.getByRole('button', { name: '保存想法', exact: true }).waitFor();
      await page.goto(base + '/items/reliability'); await editor.waitFor();
      assert.equal(await editor.inputValue(), baseline, 'the final edit wins over the earlier save request');
      slowSave = false;
      await page.getByRole('button', { name: '保存想法', exact: true }).click();
      await page.getByText('已保存到收藏库', { exact: true }).waitFor();
    }

    failing = '/settings/ai'; await page.goto(base + '/settings');
    await retry('AI 配置').waitFor();
    assert.equal(await page.getByRole('button', { name: '添加模型服务' }).count(), 0);
    failing = ''; await retry('AI 配置').click();
    await page.getByRole('button', { name: '添加模型服务' }).waitFor();
    await page.getByRole('button', { name: '下载', exact: true }).click();
    await page.getByText('已下载', { exact: true }).waitFor();
    assert.ok(downloadReads >= 3, 'download status refreshes to completion without a page reload');
    failing = '/settings/ai';
    await page.getByRole('combobox', { name: 'Whisper 模型规格' }).click();
    await page.getByRole('option', { name: 'base', exact: true }).click();
    await page.getByRole('button', { name: '保存转写配置' }).click();
    await retry('AI 配置').waitFor();
    assert.equal(await page.getByRole('button', { name: '添加模型服务' }).isDisabled(), true);
    failing = ''; await retry('AI 配置').click();
    await page.waitForFunction(() => !document.querySelector('#ai fieldset')?.disabled);
    failing = '/preferences'; await page.reload();
    await retry('收藏偏好').waitFor();
    assert.equal(await page.getByRole('checkbox', { name: /默认保存本地副本/ }).count(), 0);
    failing = ''; await retry('收藏偏好').click();
    await page.getByRole('checkbox', { name: /默认保存本地副本/ }).waitFor();
    // Quota/restriction failures must not silently claim a durable device draft.
    await page.addInitScript(() => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith('guangji.personal-note.draft:')) throw new DOMException('quota', 'QuotaExceededError');
        return setItem.call(this, key, value);
      };
    });
    await page.goto(base + '/items/reliability');
    await editor.fill('设备存储不可用时的草稿');
    await page.getByText('设备存储不可用，请先保存，避免刷新后丢失', { exact: true }).waitFor();
    await page.getByRole('button', { name: '返回收藏库', exact: true }).click();
    await page.goBack(); await editor.waitFor();
    assert.equal(await editor.inputValue(), '设备存储不可用时的草稿');
    assert.deepEqual(errors, []);
    console.log('Reading faults and retries, draft reload/isolation/save races, settings failures and model-download completion passed.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
