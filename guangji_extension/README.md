# 广记浏览器扩展

把正在浏览的视频、文章和网页链接收进广记。收藏立即保存，本地归档和 AI 笔记按需处理；不配置 AI 也能收藏。

## 功能

- 工具栏弹窗识别当前页面，选择收藏夹、本地副本与 AI 笔记。
- 重复链接可打开已有收藏、补做处理步骤，或加入所选收藏夹。
- 右键菜单和支持页面的浮动按钮提供快捷收藏入口。
- 侧栏查看最近收藏与处理状态，可直接打开收藏库中的对应内容。
- 设置后端与收藏库地址、收藏默认值、模型供应商和转写方式。
- 将浏览器中的平台登录状态同步到后端，用于需要登录的内容；界面只显示凭证是否已配置。

当前识别 Bilibili、YouTube、抖音、快手、微信公众号、小红书及普通网页链接。归档能力取决于内容类型和来源页面，失败不会删除收藏。

## 开发和使用

依赖 Node.js 22+、pnpm 9，以及本仓库后端。

```sh
cd guangji_extension
pnpm install
pnpm dev
```

1. 在 Chrome 的 `chrome://extensions/` 打开开发者模式，加载已解压的 `guangji_extension/extension/` 目录。
2. 按根目录说明启动后端与 Web 界面。
3. 打开扩展设置，填写后端地址和收藏库地址；开发环境通常分别为 `http://localhost:8483` 与 `http://localhost:3015`。
4. 在网页点击工具栏图标，选择“收藏当前页”。需要生成笔记时再配置提供商和模型。

## 检查和构建

```sh
pnpm typecheck
pnpm test
pnpm build
pnpm pack:zip
```

构建产物位于 `extension/`。Firefox 构建使用 `EXTENSION=firefox pnpm build`，再运行 `pnpm pack:xpi`。浏览器真实加载回归见 [验收脚本](../scripts/library-e2e/README.md)。

扩展元信息的源文件是 `package.json` 与 `src/manifest.ts`。图标从 [统一品牌母版](../branding/README.md) 生成，不应仅修改构建产物中的 manifest。

## 致谢

扩展骨架基于 [vitesse-webext](https://github.com/antfu-collective/vitesse-webext)（Anthony Fu）。上游许可证和作者署名保留。
