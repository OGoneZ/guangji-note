const { chromium } = require('/Users/zhubaoduo/dev/gitlab-board/frontend/node_modules/playwright');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
  });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('response', r => { if (r.status() >= 400) console.log('HTTP', r.status(), r.url().slice(0, 90)); });
  page.on('pageerror', e => { try { errors.push(JSON.stringify({ m: String(e?.message), s: String(e?.stack || '').slice(0, 300) })); } catch { errors.push('raw'); } });
  const visibleAsides = () =>
    page.locator('aside').evaluateAll(nodes => nodes.filter(n => n.getBoundingClientRect().width > 0).length);

  await page.goto('http://127.0.0.1:3015/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.body.innerText.length > 30, null, { timeout: 20000 });
  await page.waitForTimeout(1500);

  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, '首页不得横向溢出');
  assert.equal(await visibleAsides(), 0, '窄屏不应常驻侧栏');

  const menu = page.getByRole('button', { name: '打开导航' });
  await menu.waitFor({ timeout: 10000 });
  const box = await menu.boundingBox();
  assert.ok(box.width >= 44 && box.height >= 44, `导航按钮触控尺寸应 >=44px，实际 ${box.width}x${box.height}`);
  await menu.click();
  await page.waitForTimeout(400);
  assert.equal(await visibleAsides(), 1, '抽屉应能展开侧栏');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  assert.equal(await visibleAsides(), 0, '关闭后侧栏应收起');

  // Every primary control must stay >= 44px tall on touch screens.
  const sizes = await page.evaluate(() => {
    const pick = (label) => {
      const nodes = [...document.querySelectorAll('button, a, [role="combobox"]')];
      const node = nodes.find(n => {
        const rect = n.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return false;
        return (n.getAttribute('aria-label') || n.textContent || '').trim().includes(label);
      });
      if (!node) return null;
      const r = node.getBoundingClientRect();
      return { label, w: Math.round(r.width), h: Math.round(r.height) };
    };
    return ['收集内容', '批量整理', '全部', '视频'].map(pick).concat([
      (() => {
        const star = document.querySelector('article button[aria-pressed]');
        if (!star) return null;
        const r = star.getBoundingClientRect();
        return { label: 'star', w: Math.round(r.width), h: Math.round(r.height) };
      })(),
      (() => {
        const combo = document.querySelector('[role="combobox"]');
        if (!combo) return null;
        const r = combo.getBoundingClientRect();
        return { label: 'filter', w: Math.round(r.width), h: Math.round(r.height) };
      })(),
    ]);
  });
  for (const item of sizes) {
    if (!item) continue;
    assert.ok(item.h >= 44, `${item.label} 触控高度应 >=44px，实际 ${item.h}px`);
  }
  console.log('touch sizes:', sizes.filter(Boolean).map(i => `${i.label}:${i.w}x${i.h}`).join(' '));

  const toolbarFits = await page.evaluate(() => {
    const bar = document.querySelector('[aria-label="内容类型"]');
    if (!bar) return false;
    const r = bar.getBoundingClientRect();
    return r.right <= window.innerWidth + 1;
  });
  assert.equal(toolbarFits, true, '工具栏不得溢出视口');
  console.log('390px library OK: no overflow, drawer opens/closes, touch target ok');
  await page.screenshot({ path: '/tmp/library-390-after.png', fullPage: false });

  await page.goto('http://127.0.0.1:3015/items/d9f3b4bc8f0f469fa50155d42ca88d63', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '专注模式' }).waitFor({ timeout: 20000 });
  await page.getByRole('button', { name: /目录（/ }).waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: /目录（/ }).click();
  await page.locator('ol li button').first().waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: '专注模式' }).click();
  await page.waitForTimeout(600);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, '文章页不得横向溢出');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  console.log('390px article OK: focus toggle + mobile TOC reachable, no overflow');
  if (errors.length) console.log('PAGE ERRORS:', errors.slice(0, 3));
  assert.deepEqual(errors, []);
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
