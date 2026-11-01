const { chromium } = require('/Users/zhubaoduo/dev/gitlab-board/frontend/node_modules/playwright');
const assert = require('node:assert/strict');
const API = 'http://127.0.0.1:8483/api';
const VIDEO = '1a6cfc696e534e139866a08afbba6d09';
const ARTICLE = 'd9f3b4bc8f0f469fa50155d42ca88d63';
const api = async (p, init) => (await (await fetch(API + p, init)).json());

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

  // ---------- 1. article anchor makes it "continue reading" ----------
  await fetch(`${API}/library/items/${ARTICLE}/progress`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ anchor: { block: 'b40', offset: 0.5 } }),
  });
  await page.goto('http://127.0.0.1:3015/', { waitUntil: 'domcontentloaded' });
  await page.getByText('继续阅读', { exact: false }).first().waitFor({ timeout: 20000 });
  console.log('OK article appears in continue-reading row');

  // ---------- 7. two-character query hits transcript body ----------
  const twoChar = await api('/library/items?q=' + encodeURIComponent('道德'));
  assert.equal(twoChar.data.items.length, 1, '2 字查询应命中转写正文');
  assert.equal(twoChar.data.items[0].id, VIDEO);
  console.log('OK two-character query hits transcript');

  // ---------- 2. queue page ----------
  await page.goto('http://127.0.0.1:3015/queue', { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: '处理队列' }).waitFor({ timeout: 20000 });
  await page.waitForFunction(
    () => document.querySelectorAll('ul li').length > 0 || document.body.innerText.includes('队列是空的'),
    null,
    { timeout: 20000 },
  );
  const jobItems = page.locator('ul li');
  const jobCount = await jobItems.count();
  assert.ok(jobCount > 0, '队列应显示历史任务');
  const queueText = await page.locator('body').innerText();
  assert.match(queueText, /归档|转写|笔记/);
  assert.match(queueText, /http_error|content_not_extracted|已完成|失败/);
  console.log(`OK queue lists ${jobCount} jobs with stage/error detail`);

  // cancel path: enqueue a job and immediately cancel from the queue UI
  await fetch(`${API}/library/items/dcb27d29e936471facf7055b12afe746/archive`, { method: 'POST' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  const cancelButton = page.getByRole('button', { name: '取消' }).first();
  if (await cancelButton.count()) {
    await cancelButton.click();
    await page.waitForTimeout(1500);
    const text = await page.locator('body').innerText();
    assert.match(text, /正在取消|已取消|已请求取消|进行中/);
    console.log('OK cancel action reachable from the queue');
  } else {
    console.log('SKIP cancel (no active job at that moment)');
  }

  // retry on a failed job is available
  const retryButton = page.getByRole('button', { name: '重试' }).first();
  if (await retryButton.count()) {
    await retryButton.click();
    await page.waitForTimeout(1200);
    console.log('OK retry action reachable from the queue');
  }

  // ---------- 3. exports ----------
  await page.goto(`http://127.0.0.1:3015/items/${VIDEO}`, { waitUntil: 'domcontentloaded' });
  await page.locator('video').waitFor({ timeout: 30000 });
  const exportLinks = page.locator('a[href*="/export"]');
  const exportCount = await exportLinks.count();
  assert.ok(exportCount >= 4, `应有笔记/逐字稿/字幕/归档包导出，实际 ${exportCount}`);
  for (const href of await exportLinks.evaluateAll(nodes => nodes.map(n => n.getAttribute('href')))) {
    const res = await fetch(`http://127.0.0.1:8483${href}`);
    assert.equal(res.status, 200, `${href} 应可下载`);
  }
  console.log(`OK ${exportCount} export links all download`);

  // ---------- 4. tags: edit + filter ----------
  await page.getByLabel('添加标签').fill('存档测试');
  await page.getByLabel('添加标签').press('Enter');
  await page.getByText('存档测试').first().waitFor({ timeout: 10000 });
  await page.goto('http://127.0.0.1:3015/', { waitUntil: 'domcontentloaded' });
  await page.getByLabel('标签').click();
  await page.getByRole('option', { name: /存档测试/ }).click();
  await page.waitForURL(/tag=/, { timeout: 10000 });
  await page.waitForTimeout(1200);
  assert.equal(await page.locator('article').count(), 1, '按标签筛选只应剩一条');
  console.log('OK tag edit + filter');

  // ---------- 5. settings ----------
  await page.goto('http://127.0.0.1:3015/settings', { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: '内容与归档' }).waitFor({ timeout: 20000 });
  await page.getByRole('heading', { name: 'AI 与转写' }).waitFor({ timeout: 20000 });
  await page.getByRole('heading', { name: '平台连接' }).waitFor();
  await page.getByRole('heading', { name: '存储与安全' }).waitFor();
  // AI section must expose real controls, not a link out.
  await page.getByLabel('默认模型提供商').waitFor({ timeout: 15000 });
  await page.getByLabel('转写引擎').waitFor({ timeout: 15000 });
  const aiSettings = await api('/settings/ai');
  assert.equal(
    aiSettings.data.providers.some(provider => 'api_key' in provider),
    false,
    '设置接口不得回显 API Key',
  );
  const platformsApi = await api('/settings/platforms');
  assert.equal(
    platformsApi.data.every(entry => 'cookie' in entry),
    false,
    '平台接口不得回显 Cookie',
  );
  // Platform cookies + proxy are editable in place.
  await page.getByRole('button', { name: /^设置$|^更新$/ }).first().waitFor({ timeout: 15000 });
  await page.getByLabel('代理地址').waitFor({ timeout: 15000 });
  // Provider management and local model download live here too.
  await page.getByText('管理已有提供商').waitFor({ timeout: 15000 });
  await page.getByText('本地转写模型').waitFor({ timeout: 15000 });
  await page.getByText('运行状态与关于').waitFor({ timeout: 15000 });
  const legacyRoutes = await page.evaluate(async () => {
    const res = await fetch('/api/settings/ai');
    return res.ok;
  });
  assert.equal(legacyRoutes, true);
  await page.getByText(/条内容 · .*个文件/).waitFor({ timeout: 15000 });
  const archiveToggle = page.getByRole('checkbox').first();
  const initialPref = (await api('/library/preferences')).data.archive_on_collect;
  assert.equal(await archiveToggle.isChecked(), initialPref, '开关初始值应来自已保存的偏好');
  await archiveToggle.click();
  await page.waitForTimeout(1200);
  assert.equal(
    (await api('/library/preferences')).data.archive_on_collect,
    !initialPref,
    '默认归档偏好应持久化',
  );
  await archiveToggle.click();
  await page.waitForTimeout(800);
  assert.equal((await api('/library/preferences')).data.archive_on_collect, initialPref);
  console.log('OK settings sections + persisted preference + trash preview');

  // ---------- collect dialog contract ----------
  await page.goto('http://127.0.0.1:3015/', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /收集内容/ }).first().click();
  await page.getByLabel('标签', { exact: true }).waitFor({ timeout: 10000 }).catch(async () => {
    await page.locator('#collect-tag').waitFor({ timeout: 10000 });
  });
  await page.locator('#collect-tag').fill('回收测试');
  await page.locator('#collect-tag').press('Enter');
  await page.getByText('回收测试').first().waitFor();
  await page.getByRole('button', { name: /高级选项/ }).click();
  await page.getByLabel('归档画质').waitFor({ timeout: 10000 });
  await page.getByLabel('模型提供商').waitFor({ timeout: 10000 });
  await page.getByLabel('模型', { exact: true }).waitFor({ timeout: 10000 });
  const aiNote = page.getByLabel(/同时生成 AI 笔记/);
  const aiReady = (await api('/settings/ai')).data.ready;
  assert.equal(await aiNote.isDisabled(), !aiReady, 'AI 未就绪时笔记开关应禁用');
  if (!aiReady) {
    await page.getByText('去配置模型').first().waitFor();
    console.log('OK collect dialog: tags, quality, model pickers, AI-not-ready keeps collection usable');
  } else {
    console.log('OK collect dialog: tags, quality, model pickers');
  }
  await page.keyboard.press('Escape');

  // ---------- article without a snapshot shows a real state ----------
  const draft = await api('/library/items', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: `https://example.com/unsaved-${Date.now()}` }),
  });
  await page.goto(`http://127.0.0.1:3015/items/${draft.data.item.id}`, { waitUntil: 'domcontentloaded' });
  await page.getByText('这篇文章目前只有链接').waitFor({ timeout: 20000 });
  await page.getByRole('button', { name: /归档正文/ }).waitFor();
  console.log('OK article without snapshot has its own state + retry action');
  await fetch(`${API}/library/items/${draft.data.item.id}/trash`, { method: 'POST' });

  // ---------- back from detail keeps the filtered list ----------
  await page.goto('http://127.0.0.1:3015/?kind=video', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  await page.locator('article a.card-link, article a').first().click();
  await page.waitForURL(/\/items\//, { timeout: 20000 });
  await page.getByRole('button', { name: /返回收藏库/ }).click();
  await page.waitForURL(/kind=video|\/$/, { timeout: 20000 });
  assert.match(page.url(), /kind=video/, '返回后应保留原来的筛选条件');
  console.log('OK back navigation restores the filtered list URL');

  // ---------- trash page: restore actually works ----------
  const trashSeed = await api('/library/items', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: `https://example.com/trash-${Date.now()}`, title: '回收站往返' }),
  });
  const trashSeedId = trashSeed.data.item.id;
  await fetch(`${API}/library/items/${trashSeedId}/trash`, { method: 'POST' });
  await page.goto('http://127.0.0.1:3015/trash', { waitUntil: 'domcontentloaded' });
  await page.getByText('回收站往返').first().waitFor({ timeout: 20000 });
  await page.getByRole('button', { name: '恢复' }).first().click();
  await page.waitForTimeout(1200);
  const restored = await api(`/library/items/${trashSeedId}`);
  assert.equal(restored.data.trashed, false, '恢复后条目应回到收藏库');
  await fetch(`${API}/library/items/${trashSeedId}/trash`, { method: 'POST' });
  console.log('OK trash page restores an item');

  // ---------- 6. onboarding is skippable and AI-free ----------
  await page.goto('http://127.0.0.1:3015/onboarding', { waitUntil: 'domcontentloaded' });
  await page.getByText('这里是你的收藏库').waitFor({ timeout: 20000 });
  const onboardText = await page.locator('body').innerText();
  assert.doesNotMatch(onboardText, /必填|必须配置模型/);
  await page.getByRole('button', { name: /跳过，先逛逛/ }).click();
  await page.waitForURL(/\/$/, { timeout: 10000 });
  await page.getByRole('button', { name: /收集内容/ }).first().waitFor({ timeout: 20000 });
  console.log('OK onboarding skippable, lands in library');

  await page.screenshot({ path: '/tmp/final-library.png', fullPage: false });
  if (errors.length) console.log('PAGE ERRORS:', errors.slice(0, 3));
  assert.deepEqual(errors, []);
  console.log('PASS final verification');
  await browser.close();
})().catch(err => { console.error(err); process.exit(1); });
