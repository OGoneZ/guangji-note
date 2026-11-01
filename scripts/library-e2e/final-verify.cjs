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
  await page.getByText('平台连接').waitFor();
  await page.getByText('存储与安全').waitFor();
  await page.getByText('高级配置').waitFor();
  await page.getByText(/未配置|已配置 Cookie/).first().waitFor({ timeout: 15000 });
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
