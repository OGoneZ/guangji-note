# 发布手册

本文描述仓库内现有构建与发布入口。日常协作见 [贡献指南](./CONTRIBUTING.md)。GitHub 权限、分支保护、签名凭据及商店账号由发布维护者单独配置，不能仅凭仓库文件认定已经就绪。

## 发布准备

1. 选择经过评审和验证的提交，记录准备发布的版本与 commit。当前开发分支为 `dev`；发布目标分支由维护者确认，不依赖固定的 Git Flow 分支模型。
2. 更新 [CHANGELOG](./CHANGELOG.md)，写明用户可见变化、兼容性、数据迁移和已知限制。
3. 核对版本来源：桌面使用 `guangji_frontend/src-tauri/tauri.conf.json`；扩展 manifest 从 `guangji_extension/package.json` 读取版本。扩展工作流仅给压缩包文件名添加 tag 后缀，因此必须先修改扩展包内版本。
4. 运行相关后端测试、前端与扩展类型检查、lint、生产构建以及 [交互回归](./scripts/library-e2e/README.md)。品牌变更运行生成器 `--check` 并检查实际图标。
5. 在临时目录或干净 checkout 中验证安装、启动、数据持久化及升级；不使用个人数据库、Cookie 或 API Key 制作发布包。

## 本地构建

Web 和扩展：

```sh
# guangji_frontend/
pnpm install --frozen-lockfile
pnpm build

# guangji_extension/
pnpm install --frozen-lockfile
pnpm build
pnpm pack:zip
```

Firefox 必须先以 `EXTENSION=firefox pnpm build` 生成对应 manifest，再运行 `pnpm pack:xpi`。Chrome 与 Firefox 产物需分别验证，不能只更换文件后缀。

桌面构建需要 Rust、Tauri 平台依赖、FFmpeg 和已准备的 Python sidecar。具体打包步骤以 [桌面工作流](./.github/workflows/main.yml)、[macOS/Linux 构建脚本](./backend/build.sh)及 [Windows 构建脚本](./backend/build.bat) 为准。构建脚本会操作暂存配置与输出目录，应在干净的构建环境运行。

## 标签与工作流

确定版本和目标提交后，维护者可以创建并推送版本标签：

```sh
git tag -a vX.Y.Z <verified-commit> -m "广记 vX.Y.Z"
git push origin vX.Y.Z
```

推送 `v*` 标签会触发：

| 工作流 | 行为 |
| --- | --- |
| [main.yml](./.github/workflows/main.yml) | 构建 Windows/macOS 桌面产物，并在标签发布流程中附加到 GitHub Release |
| [docker-build.yml](./.github/workflows/docker-build.yml) | 构建并推送仓库对应的 GHCR 镜像 |
| [release-extension.yml](./.github/workflows/release-extension.yml) | 构建扩展并附加压缩包；CRX 步骤允许失败，不能假设一定存在 CRX |

工作流成功后逐项检查实际产物，不以“已触发”代替“已发布”。下载扩展包核对内部 manifest、版本、图标与浏览器差异；下载桌面包验证平台和启动；镜像使用明确版本进行试部署。最后补齐 Release 说明，链接对应 CHANGELOG。

## 商店发布

仓库不等同于已上架商店。需要发布到 Chrome Web Store、Edge Add-ons 或 Firefox AMO 时，维护者应先准备账号、扩展标识、隐私说明、截图、权限说明和对应平台产物，再按商店当时的要求提交。审核时间和结果由商店决定。

商店自动上传并非当前默认流程；工作流中注释掉的示例需要单独核对产物传递、版本、凭据与签名后才能启用。自托管 CRX 若需稳定扩展 ID，应安全保存签名密钥，不将其提交进仓库。

## 发布后

核对 Release 下载与镜像标签，记录升级验证结果。若发现缺陷，先修复并验证，再发布新的版本标签；不要静默覆盖已发布版本的来源。发布过程中的修复应同步回当前开发分支。
