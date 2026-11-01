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
