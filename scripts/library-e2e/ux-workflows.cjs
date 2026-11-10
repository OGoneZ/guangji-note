/* Isolated UI regression. No live library requests or writes. */
const assert = require('node:assert/strict');
const { chromium } = require('./browser.cjs');
const base = process.env.FRONTEND_URL || 'http://127.0.0.1:3015';
const video = {
  id: 'video', kind: 'video', title: '视频甲', platform: 'bilibili', author: '示例作者',
  created_at: '2026-11-05T10:00:00Z', tags: [], collections: [], source_url: 'https://example.com/video',
  archive_status: 'none', note_status: 'none', transcript_status: 'none', duration_seconds: 1200,
  position_seconds: 390, progress: {}, personal_note: { content: '' },
};
const article = {
  ...video, id: 'article', kind: 'article', platform: 'wechat', title: '文章乙', duration_seconds: null,
  reading_location: '第二章 方法', reading_percent: 42, source_url: 'https://example.com/article',
};
const folder = { id: 'folder', name: '研究资料', count: 1 };
const trashRows = Array.from({ length: 120 }, (_, index) => ({
  ...video, id: `trash-${index + 1}`, title: `回收站第 ${index + 1} 条`,
}));
const list = (items, next_cursor = null, total = items.length) => ({ items, next_cursor, total });
const job = {
  id: 'j1', item_id: video.id, item_title: video.title, kind: 'archive', status: 'running',
  stage: 'downloading', progress: { stage: 'downloading', percent: 42 },
};

(async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
    headless: true,
  });
  try {
    const width = Number(process.env.UX_WIDTH || 390);
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let offline = false, failing = false, videoTrashed = false, restoredTrash = false, longList = false;
    const bulkRequests = [], collectRequests = [], purgeRequests = [];
    await page.route('**/api/**', async route => {
      const request = route.request();
      const { pathname, searchParams } = new URL(request.url());
      const method = request.method();
      let data = {};
      const fail = (status, code) => route.fulfill({ status, json: { code, msg: '测试连接失败' } });
      if (pathname.endsWith('/sys_check') && offline) return route.abort();
      if (failing && (pathname.endsWith('/items') || pathname.endsWith('/items/video') || pathname.endsWith('/queue')))
        return fail(503, 'unavailable');
      if (pathname.endsWith('/items/missing')) return fail(404, 'item_not_found');
      if (pathname.endsWith('/items/preview')) {
        const { url } = request.postDataJSON();
        data = { kind: 'article', platform: 'web', url, existing: url.endsWith('/article') ? article : null };
      } else if (pathname.endsWith('/items') && method === 'POST') {
        const input = request.postDataJSON();
        collectRequests.push(input);
        data = { item: article, created: !input.url.endsWith('/article'), jobs: [], warnings: [] };
      } else if (pathname.endsWith('/items')) {
        if (searchParams.get('trashed')) {
          const rows = restoredTrash ? trashRows.slice(0, 119) : trashRows;
          data = searchParams.get('cursor') ? list(rows.slice(100), null, rows.length) : list(rows.slice(0, 100), 'second', rows.length);
        } else if (searchParams.get('in_progress')) {
          data = list([article, video]);
        } else if (searchParams.get('q')) {
          data = list([{ ...video, search_match: { source: '逐字稿', before: '前文', text: '测试词', after: '后文' } }]);
        } else {
          data = list(searchParams.get('kind') === 'article' ? [article] : videoTrashed ? [article]
            : longList ? [article, ...Array.from({ length: 24 }, (_, index) => ({
              ...article, id: 'extra-' + index, title: '更多文章 ' + index,
            })), video] : [video, article]);
        }
      } else if (pathname.endsWith('/items/bulk')) {
        const body = request.postDataJSON();
        bulkRequests.push(body);
        videoTrashed = body.action === 'trash';
        data = { ...body, updated: body.item_ids.length };
      } else if (pathname.endsWith('/trash-120/restore')) {
        restoredTrash = true;
      } else if (pathname.endsWith('/trash/preview')) {
        data = { items: restoredTrash ? 119 : 120, files: 121, bytes: 1024 ** 2, snapshot: 'confirmed-snapshot' };
      } else if (pathname.endsWith('/trash/purge')) {
        purgeRequests.push(searchParams.get('snapshot'));
        return fail(409, 'trash_changed');
      } else if (pathname.endsWith('/items/video')) {
        data = video;
      } else if (pathname.endsWith('/items/article')) {
        data = article;
      } else if (pathname.endsWith('/facets')) {
        data = { total: 2, starred: 0, later: 0, archived: 0, trashed: 120, tags: [], collections: [folder], platforms: [{ platform: 'bilibili', count: 1 }] };
      } else if (pathname.endsWith('/collections')) {
        data = [folder];
      } else if (pathname.endsWith('/queue')) {
        data = {
          jobs: searchParams.get('tab') === 'active' ? [job] : [],
          counts: { active: 1, attention: 0, history: 0 },
          next_offset: null,
        };
      } else if (pathname.endsWith('/settings/ai')) {
        data = { ready: true, providers: [{ id: 'ai', configured: true, models: ['fixture'] }] };
      } else if (pathname.endsWith('/preferences')) {
        data = { archive_on_collect: true, note_on_collect: false };
      } else if (/\/(jobs|assets|chapters|notes|annotations)$/.test(pathname)) {
        data = [];
      }
      return route.fulfill({ json: { code: 0, msg: 'success', data } });
    });

    await page.goto(base);
    const search = page.getByRole('textbox', { name: '搜索收藏' });
    await search.waitFor();
    assert.ok((await search.boundingBox()).width > Math.min(270, width - 90));
    await page.getByText('已看到 6:30').waitFor();
    await page.getByText('第二章 方法').waitFor();
    if (process.env.UX_SCREENSHOTS) await page.screenshot({ path: process.env.UX_SCREENSHOTS + '/library-' + width + '.png' });
    if (width < 768) {
      await page.getByRole('button', { name: '打开导航' }).click();
      await page.getByRole('dialog', { name: '收藏库导航' }).waitFor();
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.activeElement.getAttribute('aria-label') === '打开导航');
      await page.getByRole('button', { name: '筛选', exact: true }).click();
      const filters = page.getByRole('dialog', { name: '筛选与排序' });
      await filters.getByRole('combobox', { name: '来源' }).click();
      await page.getByRole('option', { name: /bilibili/ }).click();
      await filters.getByRole('button', { name: '查看结果' }).click();
      await page.getByRole('button', { name: '筛选（1）' }).waitFor();
    } else {
      await page.getByRole('combobox', { name: '来源' }).click();
      await page.getByRole('option', { name: /bilibili/ }).click();
    }
    await page.getByRole('button', { name: '清除筛选' }).click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    await page.getByRole('button', { name: '批量整理' }).click();
    await page.locator('[data-item-id=video] a').click();
    await page.getByRole('tab', { name: '文章', exact: true }).click();
    await page.getByText('已选择 0 条', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '移入回收站', exact: true }).isDisabled(), true);
    assert.deepEqual(bulkRequests, []);
    await page.getByRole('tab', { name: '全部', exact: true }).click();
    await page.locator('[data-item-id=video] a').click();
    await page.getByRole('button', { name: '移入回收站', exact: true }).click();
    await page.getByRole('dialog').getByText(/将 1 条选中的收藏/).waitFor();
    await page.getByRole('button', { name: '确认移入' }).click();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    assert.deepEqual(bulkRequests.map(body => [body.action, body.item_ids]), [['trash', ['video']], ['restore', ['video']]]);

    await search.fill('测试词');
    await page.locator('mark').getByText('测试词', { exact: true }).waitFor();
    await page.getByText('逐字稿 ·', { exact: true }).waitFor();
    await page.locator('[data-item-id=video] a').click();
    await page.getByRole('button', { name: '返回收藏库' }).click();
    assert.equal(new URL(page.url()).searchParams.get('q'), '测试词');
    await page.waitForFunction(() => document.activeElement.closest('[data-item-id]')?.dataset.itemId === 'video');

    longList = true;
    await page.goto(base);
    const card = page.locator('[data-item-id=video] a');
    await card.scrollIntoViewIfNeeded();
    const listScroller = page.locator('main > div').filter({ has: page.getByRole('heading', { name: '留住每一次发现' }) });
    const scrollBefore = await listScroller.evaluate(node => node.scrollTop);
    assert.ok(scrollBefore > 300, 'long list actually scrolls');
    await page.waitForFunction(() => Object.keys(sessionStorage).some(key => key.startsWith('guangji.library.scroll:') && Number(sessionStorage.getItem(key)) > 300));
    await card.click();
    await page.getByRole('button', { name: '返回收藏库' }).click();
    await card.waitFor();
    await page.waitForFunction(expected => {
      const scroller = document.querySelector('main > .lib-scroll');
      return Math.abs(scroller.scrollTop - expected) < 5;
    }, scrollBefore);

    await page.getByRole('button', { name: '收集内容', exact: true }).click();
    const collect = page.getByRole('dialog', { name: '收进你的收藏库' });
    await collect.getByLabel('内容链接').fill('https://example.com/new');
    await collect.getByText(/已识别链接/).waitFor();
    await collect.getByText('标题、收藏夹和标签').click();
    await collect.getByLabel(/标题/).fill('保留我的标题');
    await collect.getByRole('checkbox', { name: /保存本地副本/ }).uncheck();
    await collect.getByRole('button', { name: '加入收藏库' }).click();
    await collect.getByRole('button', { name: '继续收集' }).click();
    await collect.getByLabel('内容链接').fill(article.source_url);
    await collect.getByRole('button', { name: '打开已有收藏' }).waitFor();
    const folderPicker = collect.getByRole('combobox', { name: '收藏夹' });
    if (!await folderPicker.isVisible()) await collect.getByText('标题、收藏夹和标签').click();
    await folderPicker.click();
    await page.getByRole('option', { name: '研究资料' }).click();
    await collect.getByRole('button', { name: '保存到所选收藏夹 / 标签' }).click();
    await collect.getByRole('button', { name: '查看详情' }).click();
    assert.equal(collectRequests[0].title, '保留我的标题');
    assert.equal(collectRequests[0].archive, false);
    assert.deepEqual(collectRequests[1].collection_ids, [folder.id]);
    assert.equal(collectRequests[1].archive, false);

    await page.goto(base + '/queue?tab=active');
    const itemLink = page.getByRole('link', { name: video.title });
    await itemLink.waitFor();
    assert.equal(await page.getByRole('progressbar').getAttribute('value'), '42');
    await itemLink.click();
    await page.getByRole('button', { name: '返回处理队列' }).click();
    assert.equal(new URL(page.url()).searchParams.get('tab'), 'active');

    await page.goto(base + '/trash');
    await page.getByRole('button', { name: '清空回收站' }).click();
    const purge = page.getByRole('dialog', { name: '永久清空回收站' });
    await purge.getByText(/120 条内容 · 121 个文件/).waitFor();
    await purge.getByRole('button', { name: '确认永久删除' }).click();
    await purge.waitFor({ state: 'hidden' });
    assert.deepEqual(purgeRequests, ['confirmed-snapshot']);
    await page.getByRole('button', { name: '加载更多' }).click();
    const lastTrash = page.getByText('回收站第 120 条', { exact: true });
    await lastTrash.waitFor();
    await page.locator('li').filter({ has: lastTrash }).getByRole('button', { name: '恢复' }).click();
    await lastTrash.waitFor({ state: 'detached' });

    failing = true;
    await page.goto(base + '/?q=无缓存关键词');
    await page.getByText('暂时无法读取收藏库。').waitFor();
    assert.equal(await page.getByText('没有匹配的内容').count(), 0);
    await page.goto(base + '/items/video');
    await page.getByText('暂时无法读取这份收藏。').waitFor();
    await page.goto(base + '/items/missing');
    await page.getByText('这份收藏不存在').waitFor();
    await page.goto(base + '/queue');
    await page.getByText('暂时无法读取处理队列。').waitFor();
    failing = false;
    await page.getByRole('button', { name: '重试', exact: true }).click();
    await page.getByRole('link', { name: video.title }).waitFor();

    offline = true;
    await page.goto(base);
    await page.getByRole('button', { name: '查看最近缓存' }).click();
    await page.getByRole('heading', { name: '最近缓存的收藏' }).waitFor();
    await page.getByText(video.title, { exact: true }).waitFor();
    offline = false;
    await page.getByRole('button', { name: /立即重试|重新连接收藏库/ }).click();
    await search.waitFor();
    assert.deepEqual(errors, []);
    console.log(width + 'px: layout, bulk confirmation and undo, search return, collection, queue, trash pagination and recovery passed.');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
