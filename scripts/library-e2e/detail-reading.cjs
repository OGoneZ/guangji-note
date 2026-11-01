/* Isolated UI regression: all API calls are mocked; no real library writes. */
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.FRONTEND_URL || 'http://127.0.0.1:3015';
const item = {
  id: 'reading-fixture', kind: 'video', title: '从收藏到阅读', author: '示例作者',
  platform: 'bilibili', source_url: 'https://www.bilibili.com/video/BV1u9em63E2q',
  created_at: '2026-11-01T10:00:00Z', tags: [], collections: [],
  archive_status: 'running', transcript_status: 'running', note_status: 'running',
  duration_seconds: 120, progress: {}, personal_note: { content: '' },
};
const version = { id: 'v1', model_name: 'test', created_at: item.created_at };
const longWord = 'verylongword'.repeat(100);
const markdown = '# 完整的阅读正文\n\n## 清晰的层级\n\n'
  + Array.from({ length: 35 }, (_, i) => `第 ${i + 1} 段。长内容应随页面自然滚动，不能覆盖自己的想法。`).join('\n\n')
  + `\n\n${longWord}\n\n\`\`\`text\n${longWord}\n\`\`\`\n\n`
  + '| A | B | C | D | E | F |\n|---|---|---|---|---|---|\n|1|2|3|4|5|6|\n\n正文结束';

(async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
    headless: true,
  });
  try {
    for (const width of [1440, 1024, 768, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      let completed = false;
      let timestampTrusted = true;
      let savedThought = '';
      let saves = 0;
      await page.route('**/api/**', async route => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith('/note') && route.request().method() === 'PUT') {
          savedThought = route.request().postDataJSON().content;
          saves += 1;
          return route.fulfill({ json: { code: 0, data: { content: savedThought } } });
        }
        const readyItem = completed ? { ...item, archive_status: 'ready', transcript_status: 'ready', note_status: 'ready' } : item;
        readyItem.personal_note = { content: savedThought };
        let data = {};
        if (path.endsWith(`/items/${item.id}`)) data = readyItem;
        else if (path.endsWith('/assets')) data = completed ? [{ id: 'video', kind: 'video', status: 'ready', bytes: 1024, url: '/api/fixture-video.mp4' }] : [];
        else if (path.endsWith('/notes/v1')) data = { ...version, content: markdown };
        else if (path.endsWith('/notes')) data = completed ? [version] : [];
        else if (path.endsWith('/transcript')) {
          if (!completed) return route.fulfill({ status: 404, json: { code: 'not_ready', msg: '尚未完成' } });
          data = { item_id: item.id, source: 'remote-asr', timestamps_trusted: timestampTrusted,
            full_text: '完整原文', segments: [{ start: 12, end: 120, text: longWord + '。长逐字稿'.repeat(1000) }] };
        } else if (path.endsWith('/chapters')) data = completed ? [{ start: 12, end: 120, title: '完整章节' }] : [];
        else if (path.endsWith('fixture-video.mp4')) return route.fulfill({ status: 200, contentType: 'video/mp4', body: '' });
        await route.fulfill({ json: { code: 0, msg: 'success', data } });
      });
      await page.goto(`${base}/items/${item.id}`);
      const tabs = page.getByRole('tablist', { name: '内容理解' });
      await tabs.waitFor();
      await page.getByRole('tab', { name: '章节', exact: true }).click();
      await page.getByRole('tab', { name: '逐字稿', exact: true }).click();
      await page.getByText('还没有可用的逐字稿。', { exact: false }).waitFor();
      // Complete jobs after empty/error results have been cached. The item's
      // polling must refresh results, chapters, and playable assets automatically.
      completed = true;
      await page.waitForFunction(() => !!document.querySelector('video'), null, { timeout: 12000 });
      await page.getByRole('tabpanel').getByRole('button').first().waitFor();
      await page.getByRole('tab', { name: '章节', exact: true }).click();
      await page.getByRole('button', { name: /完整章节/ }).waitFor();
      await page.getByRole('tab', { name: '笔记', exact: true }).click();
      await page.getByRole('heading', { name: '完整的阅读正文' }).waitFor();
      const geometry = await page.evaluate(() => {
        const card = document.querySelector('#content-reading').getBoundingClientRect();
        const body = document.querySelector('[role="tabpanel"]').getBoundingClientRect();
        const player = document.querySelector('video').getBoundingClientRect();
        const editor = document.querySelector('#video-inline-note').getBoundingClientRect();
        const root = document.querySelector('.h-dvh');
        return { cardWidth: card.width, bodyWidth: body.width, bodyBottom: body.bottom, cardBottom: card.bottom,
          player: player.toJSON(), editor: editor.toJSON(), viewport: innerWidth, scrollWidth: root.scrollWidth, rootWidth: root.clientWidth };
      });
      assert.ok(geometry.cardWidth >= width * .88, 'video reader uses the full row');
      assert.ok(geometry.bodyBottom < geometry.cardBottom, 'long note remains inside its card');
      assert.ok(Math.abs(geometry.player.width / geometry.player.height - 16 / 9) < .01, 'player stays 16:9 without artificial black bars');
      if (width >= 1024) {
        assert.ok(geometry.player.width / geometry.cardWidth >= .66, 'video receives the dominant share of the overview');
        assert.ok(geometry.editor.left > geometry.player.right, 'personal thoughts are immediately available beside the video');
      }
      assert.ok(geometry.scrollWidth <= geometry.rootWidth + 1, 'long words, tables and code cannot widen the page');
      if (width >= 1024) assert.equal(geometry.bodyWidth, 880);
      await page.getByText('正文结束', { exact: true }).scrollIntoViewIfNeeded();
      assert.ok(await tabs.isVisible(), 'reading controls remain available at the end of long notes');
      const sticky = await tabs.boundingBox();
      assert.ok(sticky.y >= 0 && sticky.y < 240, 'reading tabs stick below the toolbar');
      await page.getByRole('tab', { name: '逐字稿', exact: true }).click();
      const transcript = page.getByRole('tabpanel', { name: '逐字稿' });
      assert.ok((await transcript.boundingBox()).y < 400, 'changing tabs starts at the top of the text');
      assert.equal(await page.evaluate(() => {
        const root = document.querySelector('.h-dvh'); return root.scrollWidth <= root.clientWidth + 1;
      }), true, 'single-segment transcript does not overflow');
      // Record a thought from the sticky toolbar, preserve drafts on close,
      // and verify the existing save API rather than creating a second note store.
      await page.getByRole('button', { name: '记想法', exact: true }).click();
      const notebook = page.getByRole('dialog');
      await notebook.getByRole('textbox', { name: '自己的想法', exact: true }).fill('边看边记的想法');
      await notebook.getByRole('button', { name: '收起想法' }).click();
      assert.equal(await page.locator('#video-inline-note').inputValue(), '边看边记的想法');
      await page.getByRole('button', { name: '记想法', exact: true }).click();
      assert.equal(await notebook.getByRole('textbox').inputValue(), '边看边记的想法');
      await notebook.getByRole('button', { name: '保存想法', exact: true }).click();
      await page.waitForFunction(() => document.body.innerText.includes('想法已保存'));
      assert.equal(savedThought, '边看边记的想法');
      assert.equal(saves, 1);
      await page.keyboard.press('Escape');
      // Unreliable ASR timestamps must never become clickable citations.
      timestampTrusted = false;
      await page.reload();
      await page.getByRole('tab', { name: '逐字稿', exact: true }).click();
      await page.getByRole('tabpanel').getByRole('button').first().waitFor();
      assert.equal(await page.getByRole('tabpanel').getByRole('button').first().isDisabled(), true);
      // Roving tab focus supports keyboard reading.
      await page.getByRole('tab', { name: '逐字稿', exact: true }).focus();
      await page.keyboard.press('Home');
      assert.equal(await page.getByRole('tab', { name: '笔记', exact: true }).getAttribute('aria-selected'), 'true');
      await page.getByRole('button', { name: '专注模式', exact: true }).first().click();
      assert.equal(await page.locator('#content-reading').isVisible(), false);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#content-reading').isVisible(), true);
      assert.deepEqual(errors, []);
      console.log(`${width}px: 16:9 video hierarchy, full-width reading, personal notes, completion refresh, keyboard and focus mode passed`);
      await page.close();
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
