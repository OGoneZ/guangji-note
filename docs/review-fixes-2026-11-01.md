# 2026-11-01 独立代码审查修复

> 历史修复记录，保留当次验证结果。当前开发与测试命令见 [开发说明](../CLAUDE.md) 和 [回归脚本说明](../scripts/library-e2e/README.md)。

基线：65fc8a6。此次不修改真实收藏内容，不调整 H.264/1080p 归档策略。

## 修复

- 新建笔记任务自动建立内容依赖：视频先排字幕/转写任务，文章无快照时先排正文归档；依赖未完成时等待，依赖失败时明确失败。重试会重新建立缺失的依赖，已有转写仍可直接复用。
- 视频优先平台字幕。无字幕时复用已归档媒体提取音轨，或只下载转写所需音轨，不要求先归档完整视频。临时音轨在独立任务目录中清理。
- 排队任务取消后直接进入 canceled，内容状态同步；旧版本遗留的 queued+cancel_requested 状态在调度时修复。运行中的任务在阶段边界检查取消请求。
- 普通 Cookie 字符串转换为 Netscape Cookie 文件，使用平台对应域名，权限 0600；归档与音轨下载共用配置。
- 新媒体发布前验证完整音视频解码与有效时长；下载接口记录原始时长用于核对。已有归档复用前核对 manifest 大小和 SHA-256，异常不删除原文件。解码检查增加归档校验阶段的 CPU 时间，但不重新编码或修改视频画质。
- 视频和文章进度由共享前端函数在请求发出前附带 event_time；已有后端过期事件检查可实际生效。同时清理播放器残留的 visibilitychange 监听器。

## 验证

```bash
.venv/bin/python -m pytest backend/tests -q
cd guangji_frontend
npm run test:progress
./node_modules/.bin/tsc --noEmit -p tsconfig.app.json
npm run lint
npm run build
```

后端：194 passed，8 subtests passed。前端进度测试 2 passed；类型检查和构建通过；lint 0 errors，保留原有 7 warnings。

新增回归覆盖：从无转写内容的新视频生成笔记、有字幕不下载音轨、无字幕 ASR 兜底、已有媒体复用、归档与笔记自动完成、依赖等待/失败/重试、排队取消与旧状态修复、Cookie 解析与权限、截断文件解码、同大小哈希不符、非法时长。

## 真实链路（显式联网）

```bash
.venv/bin/python scripts/validate-collection.py \
  'https://www.bilibili.com/video/BV1u9em63E2q' \
  --report /tmp/guangji-live-report.json
```

脚本使用独立空数据库及临时归档根目录，不注入转写、笔记或媒体。真实调用 ASR/总结接口并下载视频；完成后自动清理临时媒体，不修改生产库。结果见 [机器可读报告](verification/2026-11-01-collection.json)。

本次：平台字幕不可用 → remote-asr（1991 字）→ 生成 1 个笔记版本 → 完整视频归档。三个状态均 ready，哈希一致，视频 118289192 字节，总计 89.5 秒。
