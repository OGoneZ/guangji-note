# 广记 Web 与桌面界面

广记是个人内容收藏库：收集视频与文章，保存本地副本，留下自己的理解。此目录使用 React、TypeScript 和 Vite 构建 Web 界面，并通过 Tauri 打包桌面应用。

## 本地开发

开发与测试使用 Node.js 22+、pnpm 9。先按仓库根目录说明启动后端，再运行：

```sh
pnpm install
pnpm dev
```

默认开发地址为 `http://localhost:3015`，API 由 Vite 代理到本地后端。配置项见根目录 `.env.example`。

## 检查与构建

```sh
pnpm typecheck
pnpm test
pnpm lint
pnpm build
```

隔离交互回归见 [收藏库验收脚本](../scripts/library-e2e/README.md)。桌面构建流程见根目录 [发布说明](../RELEASING.md)。

## 品牌资源

图标从 [品牌母版](../branding/README.md) 统一生成。页面内使用 `BrandLogo` 组件；浏览器、桌面与扩展使用同源资源。不要直接修改派生图标。
