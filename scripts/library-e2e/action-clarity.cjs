/* Action ownership and export/confirmation checks against isolated fixtures. */
const assert = require('node:assert/strict');
const { chromium } = require('./browser.cjs');
const base = process.env.FRONTEND_URL || 'http://127.0.0.1:3015';
(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [1440, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [], writes = [];
      page.on('pageerror', error => (errors.push(error.message), console.error('PAGE:', error.message)));
      const item = { id: 'actions', kind: 'article', title: '操作语义验收', platform: 'web', author: '测试作者', created_at: '2026-11-10', tags: [], collections: [], source_url: 'https://example.invalid/article', archive_status: 'none', note_status: 'none', transcript_status: 'none', progress: { anchor: {} }, personal_note: { content: '' } };
      let jobs = [];
      await page.route('**/api/**', async route => {
        const req = route.request(), path = new URL(req.url()).pathname;
        if (req.method() !== 'GET') writes.push(path);
        let data = {};
        if (path.endsWith('/items/actions')) data = item;
        else if (path.endsWith('/notes')) data = item.note_status === 'ready' ? [{ id: 'v1', is_default: true }] : [];
        else if (path.endsWith('/notes/v1')) data = { content: '# AI 笔记示例' };
        else if (path.endsWith('/jobs')) data = jobs;
        else if (path.endsWith('/assets') || path.endsWith('/annotations')) data = [];
        else if (path.endsWith('/article')) data = { item_id: item.id, title: item.title, site: '测试站点', reading_seconds: 60, archived_at: '2026-11-10', blocks: [{ id: 'p1', type: 'paragraph', text: '可阅读正文' }] };
        else if (path.endsWith('/settings/status')) data = { health: {}, deploy: {} };
        else if (path.endsWith('/archive')) data = { created: true };
        return route.fulfill({ json: { code: 0, msg: 'success', data } });
      });
      await page.goto(base + '/items/actions');
      await page.getByRole('button', { name: '保存本地副本', exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: '保存本地副本', exact: true }).count(), 1);
      await page.getByRole('button', { name: '保存本地副本', exact: true }).click();
      assert.equal(writes.filter(path => path.endsWith('/archive')).length, 1);
      item.archive_status = 'queued';
      await page.reload();
      await page.getByRole('button', { name: '正在保存副本…' }).waitFor();
      assert.equal(await page.getByRole('button', { name: '正在保存副本…' }).isDisabled(), true);
      item.archive_status = 'failed'; item.note_status = 'failed';
      jobs = ['archive', 'note'].map(kind => ({ id: kind, item_id: item.id, kind, status: 'failed', attempts: 1, max_attempts: 3, error_message: '隔离测试失败', stage: 'failed' }));
      await page.reload();
      const panel = page.getByRole('region', { name: '内容处理进度' });
      await panel.getByRole('button', { name: '重试保存副本' }).waitFor();
      assert.equal(await page.getByRole('button', { name: '重试保存副本' }).count(), 1);
      assert.equal(await page.getByRole('button', { name: '重试生成 AI 笔记' }).count(), 1);
      await panel.getByRole('button', { name: '重试保存副本' }).click();
      assert.ok(writes.some(path => path.includes('/archive/retry')));
      item.archive_status = 'ready'; item.note_status = 'ready'; item.transcript_status = 'ready'; jobs = [];
      await page.reload();
      await page.getByText('导出', { exact: true }).click();
      for (const [label, kind] of [['AI 笔记（Markdown）', 'note'], ['逐字稿（TXT）', 'transcript'], ['字幕（VTT）', 'subtitles']]) {
        assert.ok((await page.getByRole('link', { name: label, exact: true }).getAttribute('href')).endsWith(`/export/${kind}`));
      }
      assert.ok((await page.getByRole('link', { name: '完整副本（ZIP）' }).getAttribute('href')).endsWith('/export-package.zip'));
      assert.equal(await page.getByRole('button', { name: '移入回收站', exact: true }).isVisible(), false);
      await page.getByText('更多操作', { exact: true }).click();
      await page.getByRole('button', { name: '移入回收站', exact: true }).click();
      await page.getByRole('dialog').getByRole('button', { name: '取消' }).click();
      assert.equal(writes.some(path => path.endsWith('/trash')), false, 'cancel does not delete the item');
      assert.equal(await page.evaluate(() => document.querySelector('.h-dvh').scrollWidth > innerWidth), false);
      assert.deepEqual(errors, []);
      console.log(`${width}px: single archive/retry action, AI/manual distinction, explicit export formats, deletion confirmation passed`);
      await page.close();
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
