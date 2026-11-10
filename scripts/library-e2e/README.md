# 隔离浏览器验收

所有保留的脚本都使用模拟 API 或临时服务，不读取或修改真实收藏库。旧的个人路径与真实数据脚本已移出源码。

## 准备

在仓库根目录执行，使用 Node.js 22+ 和 pnpm 9：

```sh
pnpm --dir guangji_frontend install --frozen-lockfile
pnpm --dir guangji_extension install --frozen-lockfile
pnpm --dir guangji_extension exec playwright install chromium
pnpm --dir guangji_frontend dev --host 127.0.0.1 --strictPort
```

浏览器脚本默认从扩展依赖中加载 Playwright，并使用其安装的 Chromium。无需填写个人机器上的依赖路径。需要覆盖时可设置 `PLAYWRIGHT_MODULE` 和 `CHROME_PATH`；前端地址可用 `FRONTEND_URL` 覆盖，默认 `http://127.0.0.1:3015`。

## 收藏与阅读回归

保持前端服务运行，在另一个终端执行：

```sh
node scripts/library-e2e/reliability.cjs
node scripts/library-e2e/detail-reading.cjs
node scripts/library-e2e/processing-feedback.cjs
UX_WIDTH=390 node scripts/library-e2e/ux-workflows.cjs
UX_WIDTH=1440 node scripts/library-e2e/ux-workflows.cjs
```

- `reliability.cjs`：读取失败与重试、草稿刷新/跨条目恢复、保存竞态、存储不可用、配置读取失败和模型下载状态。
- `detail-reading.cjs`：1440/1024/768/390px 视频与长文布局、完成后的资源刷新、想法保存、时间戳、键盘切换和专注模式。
- `processing-feedback.cjs`：真实进度、前置任务、413 错误、重试与分段识别。
- `ux-workflows.cjs`：搜索与筛选、导航焦点、批量确认/撤销、返回定位、重复收藏、队列、回收站及断线恢复。

## 扩展生产构建回归

```sh
pnpm --dir guangji_extension test:e2e
```

命令先构建扩展，再使用临时 Chromium 配置和本地模拟 API，检查真实工具栏弹窗、收藏选项、重复整理、进度、详情链接、侧栏和公众号页内按钮。此流程不需要启动真实后端。

## 文档截图

README 使用演示数据截图。图标修改后可重新生成：

```sh
node scripts/library-e2e/brand-previews.cjs
BRAND_SCREENSHOTS="$PWD/doc/screenshots" node scripts/library-e2e/extension-collection.cjs
```

第二条命令需要已构建扩展。图标母版与生成命令见 [品牌规范](../../branding/README.md)。


## 设置与操作语义验收

```sh
node scripts/library-e2e/settings-connections.cjs
UX_WIDTH=390 node scripts/library-e2e/settings-connections.cjs
node scripts/library-e2e/action-clarity.cjs
pnpm --dir guangji_extension build
node scripts/library-e2e/extension-settings.cjs
```

- `settings-connections.cjs`：模型列表发现与手动兜底、测试不保存、默认模型、服务地址编辑、ASR 测试与刷新后保留、密钥不回显，以及从内容进入分类设置后返回。
- `action-clarity.cjs`：1440/390px 的唯一保存/重试入口、AI 与手写内容区分、导出格式、低频操作菜单及删除取消。
- `extension-settings.cjs`：加载生产扩展，连接临时 API，验证相同的模型与 ASR 流程、默认模型同步、切换分类保留草稿及窄屏布局。无需真实后端或密钥。

验收截图保存在系统临时目录 `guangji-ux-acceptance`，不包含真实收藏数据。

## 下拉控件视觉与键盘验收

```sh
node scripts/library-e2e/select-controls.cjs
```

覆盖 1440/390px 的菜单尺寸与定位、键盘选择、Escape 焦点返回、容器禁用、模型搜索与手动输入、长名称和无匹配提示。验证两端使用一致的视觉样式；展开菜单截图位于系统临时目录 `guangji-ux-acceptance`。扩展的 `extension-settings.cjs` 同时验证生产构建中的菜单和无 emoji 导航。
