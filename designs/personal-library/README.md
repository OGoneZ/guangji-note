# 广记 · 个人内容收藏库交互原型

当前仓库：`/Users/zhubaoduo/dev/guangji-note`。完整改造实施方案见 [`../../docs/personal-library-redesign.md`](../../docs/personal-library-redesign.md)。

## 统一选择控件

来源、排序、收藏夹、移动收藏夹、密度、字号和画质使用统一的设计菜单，不再弹出浏览器原生下拉框。支持选中勾选、悬停、解释行、方向键 / Home / End / Enter、Esc / 外部点击关闭与焦点归还。收集弹窗的复选框保留原生语义并自绘视觉。

`select.js` 仅是本地原型适配，正式 React 实现应复用项目已有 Radix Select 并单独验证。菜单在 dialog 内保持同层；移动端限制在视口内。

## 打开

无需安装依赖或启动后端。macOS 在仓库目录执行：

```bash
open designs/personal-library/index.html
```

也可用 Chrome / Edge 直接打开 `index.html`。若浏览器限制本地文件的历史导航或存储，可启动仅监听本机的静态服务：

```bash
python3 -m http.server 4317 --bind 127.0.0.1 --directory designs/personal-library
```

然后访问 http://127.0.0.1:4317 。文件方式与 HTTP 方式的浏览器存储不互通。

## 建议体验路径

1. 首页在视频 / 文章、来源与网格 / 列表间切换；搜索标题、作者、标签。
2. 新建收藏夹，点击「收集内容」粘贴链接，分别选择本地副本与 AI 笔记。
3. 打开视频收藏，切换笔记 / 章节 / 逐字稿 / 问答，点击章节演示跳转。
4. 点击「专注模式」只保留播放器；按 Esc 退出。
5. 打开文章，尝试目录、阅读字号、收藏夹移动与自己的想法。
6. 打开「存储与偏好」，切换舒适 / 紧凑布局，查看 NAS 存储管理方案。

## 设计边界

- 这是独立原型，不替换现有 React 页面，不修改 Python 后端或数据库。
- 不联网，不抓取链接，不下载文件，不生成真实 AI 笔记，不播放真实媒体。
- 收藏、正文、作者、封面插图、章节、笔记、归档状态与容量全部是示例。
- 「演示归档」仅切换示例状态；等待归档时再次点击可演示完成。
- URL 类型识别只是原型启发式，不代表真实支持平台范围。
- 收藏、星标、个人想法、时间轴位置和偏好保存在此浏览器的 localStorage。
- 视频时间轴仅模拟播放；文章保存并恢复阅读位置。无实际时间戳引用来源。当前原型像素恢复依赖版式，正式方案使用段落锚点与相对偏移。
- 问答仅展示流程，不编造关于视频的 AI 答案。
- 重置只清理原型示例；不触碰真实归档。删除收藏 / 文件的真实回收站流程待正式实现。

## 正式实现建议

首页以统一内容实体而不是生成任务为中心；收藏、媒体归档、转写和笔记是独立状态。文件未来保存在后端电脑 / NAS。通过可靠媒体校验后才显示「已归档」，归档失败仍保留收藏与笔记。

现有 `backend/collection/server.py` 和 `backend/app/services/video_archive.py` 仅作技术参考。按全新产品建立唯一收藏库首页、新 API、单一服务端数据库与统一设置，不保留旧工作区、旧接口或历史导入层。schema 版本化只为未来升级，不承担旧数据迁移。

## 验证

脚本语法可用 `node --check designs/personal-library/app.js` 检查。

本次通过本机 Chrome + Playwright 检查主要交互和移动端布局边界；不是人工视觉验收。自动化脚本在 `qa.cjs`，不属于页面运行依赖。

```bash
PLAYWRIGHT_MODULE=/path/to/node_modules/playwright \
CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
node designs/personal-library/qa.cjs
```

脚本采用隔离浏览器上下文，不改动用户原型数据；截图输出到系统临时目录。
