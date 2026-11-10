<p align="center">
  <img src="./doc/icon.svg" alt="广记 Logo" width="72" height="72" />
</p>
<h1 align="center">广记 Guangji</h1>
<p align="center">收集视频与文章，保存本地副本，留下自己的理解。</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/frontend-React%2019-blue" alt="React 19" />
  <img src="https://img.shields.io/badge/backend-FastAPI-green" alt="FastAPI" />
</p>

广记是一个开源的个人内容收藏库。收藏不要求配置 AI；需要时，再生成笔记、查看逐字稿或围绕内容提问。Web、桌面应用和浏览器扩展共用后端，内容保存在运行后端的电脑或 NAS。

支持收藏 **Bilibili、YouTube、抖音、快手、微信公众号、小红书和普通网页链接**。收藏、归档、转写和笔记分别记录状态；可归档内容通过校验后才会显示“本地已归档”。来源页面的登录要求、访问限制及内容类型会影响归档结果，失败不会删除收藏。

## 功能

- 视频、文章与网页链接统一收藏，支持收藏夹、标签、星标与稍后看。
- 搜索标题、正文、逐字稿和笔记，展示命中片段。
- 按需保存本地视频或文章快照，查看处理进度、失败原因并重试。
- 文章原文阅读、段落标记，以及视频逐字稿与可靠时间戳跳转。
- AI 笔记多版本管理，支持默认版本与基于内容的问答。
- 记录自己的想法，保留设备草稿及阅读、观看进度。
- 批量整理、回收站恢复、归档与笔记导出。
- 浏览器扩展提供工具栏、右键菜单、页面收藏入口和处理状态侧栏。

## 界面预览

以下为当前界面的演示数据截图。

![广记收藏库](./doc/screenshots/library.png)
![广记文章阅读与笔记](./doc/screenshots/article.png)
![广记浏览器扩展设置](./doc/screenshots/extension.png)

## 快速开始

### Docker

使用预构建镜像：

```sh
docker pull ghcr.io/ogonez/guangji-note:latest
docker run -d -p 3015:80 \
  -e LIBRARY_ARCHIVE_DIR=/app/backend/data/archive \
  -e LIBRARY_WORK_DIR=/app/backend/data/work \
  -v guangji-data:/app/backend/data \
  -v guangji-config:/app/backend/config \
  -v guangji-static:/app/backend/static \
  -v guangji-models:/app/backend/models \
  --name guangji \
  ghcr.io/ogonez/guangji-note:latest
```

打开 `http://localhost:3015`。数据库、内容归档和任务临时文件位于数据卷中，删除容器后仍可保留。更新前请备份数据与配置，升级时复用这些卷。

源码构建、GPU 配置、存储路径和常见问题见 [部署说明](./docs/deployment.md)。

### 本地开发

需要 Python 3.11+、[uv](https://docs.astral.sh/uv/)、Node.js 22+、pnpm 9 和系统 FFmpeg。

```sh
git clone https://github.com/OGoneZ/guangji-note.git
cd guangji-note
cp .env.example .env
```

在两个终端中分别启动：

```sh
# 终端一：从仓库根目录启动后端
cd backend
uv sync
uv run python main.py
```

```sh
# 终端二：从仓库根目录启动前端
cd guangji_frontend
pnpm install
pnpm dev
```

默认 Web 地址为 `http://localhost:3015`，后端为 `http://localhost:8483`。首次打开可以直接收藏内容；AI 提供商、模型和平台登录信息在“设置与存储”中按需配置。

### 桌面与浏览器扩展

- 桌面发布产物见 [GitHub Releases](https://github.com/OGoneZ/guangji-note/releases)。本地构建说明见 [发布手册](./RELEASING.md)。
- 浏览器扩展的开发、加载和打包方式见 [扩展说明](./guangji_extension/README.md)。

## 仓库结构

| 目录 | 用途 |
| --- | --- |
| `backend/` | FastAPI、收藏数据、归档与 AI 处理、数据库迁移和测试 |
| `guangji_frontend/` | React 收藏库与 Tauri 桌面外壳 |
| `guangji_extension/` | Vue 浏览器扩展 |
| `branding/` | Logo SVG 母版、生成说明与设计记录 |
| `scripts/` | 图标生成、隔离回归与开发验证脚本 |
| `docs/` | 部署、设计、调研与历史审计文档 |
| `designs/personal-library/` | 独立交互原型，不是生产应用 |

[文档索引](./docs/README.md) · [开发说明](./CLAUDE.md) · [贡献指南](./CONTRIBUTING.md) · [安全与隐私](./SECURITY.md) · [版本记录](./CHANGELOG.md) · [品牌规范](./branding/README.md)

## 名字与致谢

“广记”取自《太平广记》，意为广泛收集、按类整理、随时可查。

本项目基于 [BiliNote](https://github.com/JefferyHcool/BiliNote) 演进，感谢上游作者与社区。浏览器扩展骨架来自 [vitesse-webext](https://github.com/antfu-collective/vitesse-webext)。项目采用 [MIT 许可证](./LICENSE)，各目录中的原作者版权声明继续保留。

问题与建议请提交 [Issue](https://github.com/OGoneZ/guangji-note/issues)；参与开发请阅读 [贡献指南](./CONTRIBUTING.md)。
