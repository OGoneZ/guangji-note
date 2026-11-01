# 收藏库端到端验收脚本

需要本机已启动后端（8483）与前端 dev server（3015），并有一个真实的收藏库：

```bash
# 终端 A
cd backend && python main.py
# 终端 B
cd guangji_frontend && pnpm dev
# 终端 C
PLAYWRIGHT_MODULE=/path/to/node_modules/playwright \
CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
node scripts/library-e2e/rework-verify.cjs
node scripts/library-e2e/final-verify.cjs
```

两个脚本会临时创建收藏/进度/标签，跑完请按需清理，不要在正式收藏库上直接运行。
脚本里的条目 ID 是作者本机的真实归档，换环境时需要替换成该环境里已归档的条目。

## 视频详情页阅读回归（隔离数据）

`detail-reading.cjs` 拦截全部 API，使用内存中的视频、长笔记和逐字稿，不读写真实收藏库。只需前端 dev server：

```bash
PLAYWRIGHT_MODULE=/path/to/node_modules/playwright \
CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
node scripts/library-e2e/detail-reading.cjs
```

覆盖 1440/1024/768/390px：16:9 播放器及视觉占比、长 Markdown/代码/表格/逐字稿、任务完成后的资源与结果刷新、想法草稿和保存、可靠时间戳限制、键盘切换与专注模式。

`processing-feedback.cjs` 同样使用隔离 API，覆盖真实进度数值、前置任务等待、413 错误、重试、分段识别进度和最终完成；运行方式与 `detail-reading.cjs` 相同。
