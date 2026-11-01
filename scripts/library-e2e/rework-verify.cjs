const { chromium } = require('/Users/zhubaoduo/dev/gitlab-board/frontend/node_modules/playwright');
const assert = require('node:assert/strict');
const API = 'http://127.0.0.1:8483/api';
const VIDEO = '1a6cfc696e534e139866a08afbba6d09';
const ARTICLE = 'd9f3b4bc8f0f469fa50155d42ca88d63';

const api = async path => (await (await fetch(API + path)).json());

(async () => {
  const browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await ctx.route('**/*', r => {
    const u = r.request().url();
    return /^https?:\/\/(127\.0\.0\.1|localhost):3015/.test(u) || u.startsWith('data:') || u.startsWith('blob:')
      ? r.continue() : r.abort();
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => { if (!/play\(\) request was interrupted/.test(e.message)) errors.push(e.message); });

  // ---------- 7. URL state ----------
  await page.goto('http://127.0.0.1:3015/', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /收集内容/ }).first().waitFor({ timeout: 30000 });
  await page.getByLabel('搜索收藏').fill('道德经');
  await page.waitForURL(/q=/i, { timeout: 10000 });
  assert.match(page.url(), /q=/);
  await page.getByRole('tab', { name: '视频' }).click();
  await page.waitForURL(/kind=video/, { timeout: 10000 });
  await page.getByLabel('列表视图').click();
  await page.waitForURL(/layout=list/, { timeout: 10000 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /收集内容/ }).first().waitFor();
  assert.match(page.url(), /q=/);
  assert.match(page.url(), /kind=video/);
  assert.match(page.url(), /layout=list/);
  assert.equal(await page.getByLabel('搜索收藏').inputValue(), '道德经');
  console.log('OK URL state survives reload:', page.url().split('?')[1]);

  // ---------- 1. full-text search on real data ----------
  await page.goto('http://127.0.0.1:3015/', { waitUntil: 'domcontentloaded' });
  await page.getByLabel('搜索收藏').waitFor({ timeout: 30000 });
  await page.getByLabel('搜索收藏').fill('道德经');
  await page.waitForFunction(() => document.body.innerText.includes('天之道损有余而补不足'), null, { timeout: 15000 });
  console.log('OK FTS hits transcript body (道德经)');
  await page.getByLabel('搜索收藏').fill('wikipedia');
  await page.waitForFunction(() => document.body.innerText.includes('Personal knowledge management'), null, { timeout: 15000 });
  console.log('OK FTS hits article title (wikipedia)');
  await page.getByLabel('搜索收藏').fill('');

  // ---------- 7b. real pagination ----------
  await page.waitForTimeout(1200);
  const loadMore = page.getByRole('button', { name: /加载更多/ });
  if (await loadMore.count()) {
    const before = await page.locator('article').count();
    await loadMore.click();
    await page.waitForFunction(n => document.querySelectorAll('article').length > n, before, { timeout: 20000 });
    const after = await page.locator('article').count();
    assert.ok(after > before, `第二页应追加内容 (${before} -> ${after})`);
    console.log(`OK pagination appended page 2 (${before} -> ${after})`);
  } else {
    console.log('SKIP pagination (not enough items in library)');
  }

  // ---------- resume row (seeded through the real progress API) ----------
  await fetch(`${API}/library/items/${VIDEO}/progress`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ position_seconds: 60 }),
  });
  await page.goto('http://127.0.0.1:3015/', { waitUntil: 'domcontentloaded' });
  await page.getByText('继续观看', { exact: false }).first().waitFor({ timeout: 20000 });
  console.log('OK resume row rendered from real progress');
  // Leave the item as "watched a little", then reset so the demo library is clean.
  await fetch(`${API}/library/items/${VIDEO}/progress`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ position_seconds: 0 }),
  });

  // ---------- 6. bulk organise ----------
  await page.waitForTimeout(1500); // let the first list fetch settle before clicking
  await page.getByRole('button', { name: /批量整理/ }).click();
  await page.waitForTimeout(500);
  const cards = page.locator('article');
  const total = await cards.count();
  assert.ok(total >= 2, `need at least 2 items, got ${total}`);
  await cards.nth(0).getByRole('button', { name: /选择：/ }).click();
  await cards.nth(1).getByRole('button', { name: /选择：/ }).click();
  await page.getByText('已选择 2 条').waitFor();
  await page.getByRole('button', { name: '稍后看', exact: true }).click();
  await page.waitForTimeout(1500);
  console.log('OK bulk selection + action');

  // ---------- 5. collect dialog with independent actions ----------
  await page.getByRole('button', { name: /收集内容/ }).first().click();
  await page.locator('#collect-url').fill(`https://example.com/rework-${Date.now()}`);
  await page.locator('#collect-title').fill(`回收站验证 ${Date.now()}`);
  assert.equal(await page.getByLabel(/保存本地副本/).isChecked(), true);
  const aiNoteBox = page.getByLabel(/同时生成 AI 笔记/);
  const aiReady = (await api('/settings/ai')).data.ready;
  // With no configured model the note option must be disabled, not silently failing later.
  assert.equal(await aiNoteBox.isDisabled(), !aiReady);
  await page.getByLabel(/保存本地副本/).uncheck();
  await page.getByRole('button', { name: /加入收藏库/ }).click();
  await page.waitForURL(/\/items\//, { timeout: 30000 });
  const createdId = page.url().split('/items/')[1];
  const jobs = (await api(`/library/jobs?item_id=${createdId}`)).data;
  assert.deepEqual(jobs, [], '未勾选任何动作时不应排队任务');
  console.log('OK collect respects AI readiness and queues only chosen actions');

  // ---------- 3. chapters + subtitles (video) ----------
  await page.goto(`http://127.0.0.1:3015/items/${VIDEO}`, { waitUntil: 'domcontentloaded' });
  await page.locator('video').waitFor({ timeout: 30000 });
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1; });
  const tracks = await page.locator('video track').count();
  assert.equal(tracks, 1, '字幕轨道应挂载在播放器上');
  const trackSrc = await page.locator('video track').getAttribute('src');
  assert.match(trackSrc, /text|assets/);
  await page.getByRole('tab', { name: '章节' }).click();
  await page.waitForTimeout(1200);
  const chapterButtons = page.locator('section button').filter({ hasText: /^\d{2}:\d{2}/ });
  const chapterCount = await chapterButtons.count();
  assert.ok(chapterCount > 0, `章节列表应有内容，得到 ${chapterCount}`);
  const firstLabel = (await chapterButtons.nth(1).innerText()).split('\n')[0].trim();
  await chapterButtons.nth(1).click();
  await page.waitForTimeout(1200);
  const [mm, ss] = firstLabel.split(':').map(Number);
  const current = await page.locator('video').evaluate(v => v.currentTime);
  assert.ok(Math.abs(current - (mm * 60 + ss)) < 8, `章节跳转应在 ${mm}:${ss} 附近，实际 ${current}`);
  console.log(`OK subtitle track + chapters (${chapterCount}), seek → ${current.toFixed(1)}s`);

  // ---------- 4. article highlights ----------
  await page.goto(`http://127.0.0.1:3015/items/${ARTICLE}`, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-block]').first().waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: /标记重点/ }).click();
  const paragraph = page.locator('p[data-block]').nth(3);
  await paragraph.click();
  await page.getByText(/1 处标记/).waitFor({ timeout: 10000 });
  const highlightList = page.locator('ol li');
  assert.equal(await highlightList.count(), 1);
  // The list settles one render after creation; click the jump button (not 取消).
  await page.waitForTimeout(500);
  await highlightList.first().getByRole('button').first().click({ trial: false, timeout: 10000 });
  await page.waitForTimeout(600);
  assert.equal(await page.locator('ol li').count(), 1, '跳转不应删除标记');
  console.log('OK highlight created + listed + scrollable');

  // article also gets the understanding panel now
  await page.getByRole('tab', { name: '笔记' }).first().waitFor();
  console.log('OK article shows the understanding panel');

  // ---------- 4. settings shows real storage ----------
  await page.goto('http://127.0.0.1:3015/settings', { waitUntil: 'domcontentloaded' });
  await page.getByText('存储与安全').waitFor({ timeout: 20000 });
  assert.equal(await page.getByText(/归档执行与存储容量管理仍在接入中/).count(), 0, '旧的占位说明必须删除');
  await page.getByText(/归档目录：/).waitFor({ timeout: 15000 });
  await page.getByText(/已归档文件/).waitFor({ timeout: 5000 });
  console.log('OK settings shows real archive storage');

  await page.screenshot({ path: '/tmp/rework-settings.png', fullPage: false });
  if (errors.length) console.log('PAGE ERRORS:', errors.slice(0, 3));
  assert.deepEqual(errors, []);
  console.log('PASS rework verification');
  await browser.close();
})().catch(err => { console.error(err); process.exit(1); });
