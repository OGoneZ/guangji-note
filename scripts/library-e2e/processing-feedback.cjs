const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.FRONTEND_URL || 'http://127.0.0.1:3015';
const id = 'processing-fixture';
const now = new Date().toISOString();
const item = { id, kind: 'video', title: '处理中视频', platform: 'bilibili', author: '作者', created_at: now,
  source_url: 'https://example.com/video', tags: [], collections: [], duration_seconds: 1764,
  progress: {}, personal_note: { content: '' } };
function job(kind, status, stage, progress = {}, error_message = '') {
  return { id: kind, item_id: id, kind, status, stage, progress, attempts: 1, max_attempts: 3,
    created_at: now, started_at: status === 'queued' ? null : now, finished_at: null,
    error_code: kind === 'note' ? 'dependency_failed' : 'transcription_failed', error_message };
}
(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    for (const width of [1440, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 1000 } });
      let phase = 'download';
      let retries = 0;
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/api/**', async route => {
        const path = new URL(route.request().url()).pathname;
        if (route.request().method() === 'POST' && path.endsWith('/retry')) {
          retries += 1;
          phase = 'asr';
          return route.fulfill({ json: { code: 0, data: job('note', 'queued', 'waiting_dependencies') } });
        }
        let jobs;
        if (phase === 'download') jobs = [job('archive', 'running', 'downloading', { stage: 'downloading', percent: 42, downloaded_bytes: 42 * 1024 ** 2, total_bytes: 100 * 1024 ** 2 }), job('transcript', 'queued', 'queued'), job('note', 'queued', 'waiting_dependencies')];
        else if (phase === 'failed') jobs = [job('archive', 'ready', 'ready'), job('transcript', 'failed', 'failed', {}, "Client error '413 Request Entity Too Large'"), job('note', 'failed', 'failed', {}, '前置内容处理未完成，请重试此任务')];
        else if (phase === 'asr') jobs = [job('archive', 'ready', 'ready'), job('transcript', 'running', 'transcribing', { stage: 'transcribing', percent: 51, completed_seconds: 900, total_seconds: 1764 }), job('note', 'queued', 'waiting_dependencies')];
        else jobs = ['archive', 'transcript', 'note'].map(kind => job(kind, 'ready', 'ready'));
        let data = {};
        if (path.endsWith(`/items/${id}`)) data = { ...item, ...Object.fromEntries(jobs.map(entry => [`${entry.kind}_status`, entry.status])) };
        else if (path.endsWith('/jobs')) data = jobs;
        else if (path.endsWith('/notes')) data = phase === 'done' ? [{ id: 'v1', created_at: now }] : [];
        else if (path.endsWith('/notes/v1')) data = { id: 'v1', content: '# 处理已完成的笔记' };
        else if (path.endsWith('/assets') || path.endsWith('/chapters')) data = [];
        await route.fulfill({ json: { code: 0, msg: 'success', data } });
      });
      await page.goto(`${base}/items/${id}`);
      const panel = page.getByRole('region', { name: '内容处理进度' });
      // section has a named landmark and must show measured bytes and percentage.
      await panel.getByText('42%（当前文件）', { exact: true }).waitFor();
      assert.equal(await panel.getByRole('progressbar', { name: '保存本地副本进度' }).getAttribute('value'), '42');
      await panel.getByText('42.0 MB / 100.0 MB', { exact: true }).waitFor();
      await panel.getByText('等待前置任务完成', { exact: true }).waitFor();
      phase = 'failed';
      await panel.getByRole('heading', { name: '处理未全部完成' }).waitFor({ timeout: 10000 });
      await panel.getByText('音频大小或时长超过 ASR 服务单次限制', { exact: false }).waitFor();
      await panel.getByRole('button', { name: '重试转写并生成笔记', exact: true }).click();
      await panel.getByText('已识别 900 / 1764 秒音频', { exact: true }).waitFor();
      assert.equal(retries, 1);
      await panel.getByText('51%（音频识别）', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => {
        const root = document.querySelector('.h-dvh'); return root.scrollWidth <= root.clientWidth + 1;
      }), true, 'feedback never overflows at narrow widths');
      phase = 'done';
      await panel.getByRole('heading', { name: '内容处理完成' }).waitFor({ timeout: 10000 });
      await page.getByRole('heading', { name: '处理已完成的笔记' }).waitFor();
      assert.equal(await panel.getByRole('progressbar').count(), 0, 'completed task stops indeterminate animation');
      await panel.getByRole('button', { name: '处理记录' }).click();
      assert.equal(await panel.getByText('已完成并保存', { exact: true }).count(), 3);
      assert.deepEqual(errors, []);
      console.log(`${width}px: measured progress, waiting dependency, 413 error, retry, ASR progress and final completion passed`);
      await page.close();
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
