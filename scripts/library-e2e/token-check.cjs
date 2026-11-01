const { chromium } = require('/Users/zhubaoduo/dev/gitlab-board/frontend/node_modules/playwright');
const assert = require('node:assert/strict');
(async () => {
  const b = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  const p = await b.newPage({ viewport: { width: 1440, height: 1000 } });
  await p.goto('http://127.0.0.1:3015/', { waitUntil: 'domcontentloaded' });
  await p.getByRole('button', { name: /收集内容/ }).first().waitFor({ timeout: 30000 });
  const styles = await p.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const btn = [...document.querySelectorAll('button')].find(n => (n.textContent || '').includes('收集内容'));
    const input = document.querySelector('input[aria-label="搜索收藏"]');
    const b = btn ? getComputedStyle(btn) : null;
    const i = input ? getComputedStyle(input) : null;
    return {
      ink: root.getPropertyValue('--color-ink').trim(),
      accent: root.getPropertyValue('--color-accent').trim(),
      canvas: root.getPropertyValue('--color-canvas').trim(),
      buttonBg: b?.backgroundColor, buttonColor: b?.color,
      inputColor: i?.color,
      bodyBg: getComputedStyle(document.body).backgroundColor,
    };
  });
  console.log(JSON.stringify(styles, null, 1));
  assert.ok(styles.ink && styles.accent && styles.canvas, '设计 token 必须是真值');
  assert.notEqual(styles.buttonBg, 'oklch(0.97 0 0)', '主按钮不应是近白底');
  assert.notEqual(styles.inputColor, 'oklch(0.97 0 0)', '搜索文字不应是不可见的浅色');
  console.log('OK design tokens and primary action are visible');

  // Cards must show the archived poster and the article preview text.
  const covers = await p.locator('article img').count();
  assert.ok(covers >= 1, '已归档视频卡片应展示真实封面');
  const cardText = await p.locator('article').first().innerText();
  assert.ok(cardText.length > 10);
  const excerptShown = await p.locator('article p.line-clamp-1, article p.line-clamp-2').count();
  assert.ok(excerptShown >= 1, '卡片应展示文章预览摘要');
  console.log('OK cards show archived poster and excerpt');
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
