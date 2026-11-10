/* Current UI screenshots with isolated demonstration data; never contacts the live API. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('./browser.cjs');
const base = process.env.FRONTEND_URL || 'http://127.0.0.1:3015';
const output = path.resolve(__dirname, '../../doc/screenshots');
const folder = { id: 'demo-reading', name: '阅读与思考', count: 3 };
const article = {
  id: 'demo-article', kind: 'article', title: '给阅读留一点空白', author: '广记示例',
  platform: 'wechat', source_url: 'https://example.com/reading', created_at: '2026-11-10T10:00:00Z',
  archive_status: 'ready', note_status: 'ready', transcript_status: 'none',
  tags: ['阅读', '生活'], collections: [folder], starred: true, later: false,
  reading_seconds: 480, duration_seconds: null, reading_location: '从收藏到理解', reading_percent: 32,
  progress: {}, personal_note: { content: '读完后用自己的话写一句总结。让收藏成为理解的起点。' },
};
const items = [article,
  { ...article, id: 'demo-video', kind: 'video', title: '把日常观察写成故事', author: '创作笔记', platform: 'bilibili', reading_seconds: null, duration_seconds: 1125, position_seconds: 280, starred: false, later: true, tags: ['写作'], archive_status: 'none', note_status: 'none' },
  { ...article, id: 'demo-design', title: '一本书的版式，如何影响阅读', author: '设计观察', platform: 'web', reading_seconds: 360, starred: false, tags: ['设计'], reading_percent: 0 },
  { ...article, id: 'demo-garden', title: '在阳台种下一小片绿色', author: '日常手记', platform: 'xiaohongshu', reading_seconds: 180, starred: false, tags: ['生活'], reading_percent: 0 },
  { ...article, id: 'demo-sound', kind: 'video', title: '记录一座城市的声音', author: '声音散步', platform: 'youtube', duration_seconds: 840, starred: false, tags: ['观察'], reading_percent: 0 },
  { ...article, id: 'demo-link', kind: 'link', title: '本周想慢慢读完的清单', author: '个人书签', platform: 'web', archive_status: 'none', note_status: 'none', tags: ['清单'], reading_percent: 0 },
];
const snapshot = {
  item_id: article.id, title: article.title, author: article.author, site: '微信公众号',
  source_url: article.source_url, archived_at: article.created_at, reading_seconds: 480, text_chars: 1800,
  blocks: [
    { id: 'p1', type: 'paragraph', text: '收藏一个链接，只需要一瞬间。真正理解一篇文章，却需要一段属于自己的时间。我们可以从一个很小的习惯开始：读完以后，写下今天最想带走的一句话。' },
    { id: 'h1', type: 'heading', level: 2, text: '从收藏到理解' },
    { id: 'p2', type: 'paragraph', text: '把有价值的内容收进同一个地方，是为了让它们在需要时重新出现。按主题整理，保留原文，再留下自己的想法，让零散的信息慢慢有了联系。' },
    { id: 'q1', type: 'quote', text: '阅读的收获，不只是记住了什么，也在于我们开始怎样看待日常。' },
    { id: 'h2', type: 'heading', level: 2, text: '留一点空白' },
    { id: 'p3', type: 'paragraph', text: '不必把每一分钟都填满。给一篇文章留一点思考的余地，给一本书留一点重读的可能。看过的内容，也可以成为下一次发现的起点。' },
  ],
};
const version = { id: 'demo-note', created_at: article.created_at, model_name: '示例模型', is_default: true };

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ headless: true,
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
    await page.route('**/api/**', async route => {
      const { pathname: endpoint, searchParams } = new URL(route.request().url());
      let data = {};
      if (endpoint.endsWith('/items')) {
        const rows = searchParams.has('in_progress') ? items.slice(0, 2) : items;
        data = { items: rows, next_cursor: null, total: rows.length };
      } else if (endpoint.endsWith('/items/demo-article')) data = article;
      else if (endpoint.endsWith('/article')) data = snapshot;
      else if (endpoint.endsWith('/notes/demo-note')) data = { ...version, content: '## 留下自己的理解\n\n收藏是起点，理解需要回看与思考。\n\n- 按主题收好值得重读的内容\n- 保存原文，让出处随时可查\n- 用自己的话记下一个收获\n\n## 可以试试\n\n读完后，留下一句话：**它改变了我的哪个想法？**' };
      else if (endpoint.endsWith('/notes')) data = [version];
      else if (/\/(jobs|assets|annotations|chapters|ask)$/.test(endpoint)) data = [];
      else if (endpoint.endsWith('/facets')) data = { total: 6, starred: 2, later: 1, archived: 4, trashed: 0, collections: [folder, { id: 'demo-life', name: '生活里的灵感', count: 2 }], tags: [{ name: '阅读', count: 3 }], platforms: [{ platform: 'wechat', count: 2 }, { platform: 'bilibili', count: 1 }] };
      else if (endpoint.endsWith('/collections')) data = [folder];
      else if (endpoint.endsWith('/queue')) data = { jobs: [], counts: { active: 0, attention: 0, history: 0 }, next_offset: null };
      return route.fulfill({ json: { code: 0, msg: 'success', data } });
    });
    await page.goto(base);
    await page.getByRole('heading', { name: '留住每一次发现' }).waitFor({ timeout: 10000 }).catch(async error => {
      console.error(await page.locator('body').innerText());
      throw error;
    });
    await page.locator('[data-item-id="demo-link"]').waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(output, 'library.png') });
    await page.goto(base + '/items/demo-article');
    await page.getByRole('heading', { name: '从收藏到理解', exact: true }).waitFor();
    await page.getByRole('heading', { name: '可以试试', exact: true }).waitFor();
    await page.screenshot({ path: path.join(output, 'article.png') });
    assert.deepEqual(errors, []);
    console.log('Captured current library and article UI using isolated demonstration data.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
