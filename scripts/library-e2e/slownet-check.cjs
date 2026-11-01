const { chromium } = require('/Users/zhubaoduo/dev/gitlab-board/frontend/node_modules/playwright');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  // Simulate slow settings endpoints: defaults arrive AFTER the user types.
  await page.route('**/api/settings/ai', async route => {
    await new Promise(r => setTimeout(r, 4000));
    return route.continue();
  });
  await page.route('**/api/library/preferences', async route => {
    await new Promise(r => setTimeout(r, 3000));
    return route.continue();
  });

  await page.goto('http://127.0.0.1:3015/', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /收集内容/ }).first().waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: /收集内容/ }).first().click();
  await page.locator('#collect-url').fill('https://example.com/slow-input');
  await page.locator('#collect-title').fill('慢网络下不要清空我');
  await page.locator('#collect-tag').fill('保留标签');
  await page.locator('#collect-tag').press('Enter');

  // Wait past both delayed responses, then assert nothing was wiped.
  await page.waitForTimeout(6000);
  assert.equal(await page.locator('#collect-url').inputValue(), 'https://example.com/slow-input');
  assert.equal(await page.locator('#collect-title').inputValue(), '慢网络下不要清空我');
  assert.equal(await page.getByText('保留标签').count() > 0, true, '标签不应被默认值覆盖');
  console.log('OK slow defaults never erase user input');
  await page.keyboard.press('Escape');

  // Focus mode keeps only the player + exit control.
  await page.goto('http://127.0.0.1:3015/items/1a6cfc696e534e139866a08afbba6d09', { waitUntil: 'domcontentloaded' });
  await page.locator('video').waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: '专注模式' }).first().click();
  await page.waitForTimeout(500);
  const headerText = await page.locator('header').first().innerText();
  for (const label of ['返回收藏库', '稍后看', '星标', '移入回收站']) {
    assert.equal(headerText.includes(label), false, `专注模式不应保留「${label}」`);
  }
  assert.match(headerText, /退出专注/);
  assert.equal(await page.locator('a[href*="/export"]').count(), 0, '专注模式不应保留导出入口');
  assert.equal(await page.locator('aside').evaluateAll(n => n.filter(x => x.getBoundingClientRect().width > 0).length), 0);
  console.log('OK focus mode only keeps player + exit');

  // Article focus mode hides its own chrome too.
  await page.goto('http://127.0.0.1:3015/items/d9f3b4bc8f0f469fa50155d42ca88d63', { waitUntil: 'domcontentloaded' });
  await page.locator('[data-block]').first().waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: '专注模式' }).click();
  await page.waitForTimeout(600);
  assert.equal(await page.getByRole('button', { name: /标记重点/ }).count(), 0, '文章专注模式不应保留标记工具');
  assert.equal(await page.getByRole('button', { name: /目录（/ }).count(), 0, '文章专注模式不应保留目录按钮');
  await page.keyboard.press('Escape');
  console.log('OK article focus hides marking + TOC chrome');

  // Storage shows a value, not undefined.
  await page.goto('http://127.0.0.1:3015/settings', { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: '存储与安全' }).waitFor({ timeout: 20000 });
  await page.getByText(/归档目录：\S+/).waitFor({ timeout: 20000 });
  const settingsText = await page.locator('body').innerText();
  assert.match(settingsText, /归档目录：\S+/, '设置页应显示归档目录标签');
  assert.doesNotMatch(settingsText, /undefined/);
  await page.goto('http://127.0.0.1:3015/onboarding', { waitUntil: 'domcontentloaded' });
  await page.getByText('这里是你的收藏库').waitFor({ timeout: 20000 });
  await page.getByRole('button', { name: '下一步' }).click();
  await page.waitForTimeout(800);
  const onboardText = await page.locator('body').innerText();
  assert.doesNotMatch(onboardText, /undefined/, '首启引导不应出现 undefined');
  console.log('OK settings + onboarding show a real archive label');

  // A link-only bookmark must not offer an archive action that always fails.
  const linkItem = await (await fetch('http://127.0.0.1:8483/api/library/items', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://example.com', title: '仅链接示例' }),
  })).json();
  await page.goto(`http://127.0.0.1:3015/items/${linkItem.data.item.id}`, { waitUntil: 'domcontentloaded' });
  await page.getByText('这篇文章目前只有链接').waitFor({ timeout: 20000 });
  assert.equal(await page.getByRole('button', { name: /归档正文/ }).count(), 0, '仅链接条目不应提供归档按钮');
  await fetch(`http://127.0.0.1:8483/api/library/items/${linkItem.data.item.id}/trash`, { method: 'POST' });
  console.log('OK link-only bookmark has no dead archive action');

  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
