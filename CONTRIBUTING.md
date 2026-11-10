# 贡献指南

欢迎为广记修复问题、改进体验或完善文档。项目入口和安装方式见 [README](./README.md)，代码结构与开发命令见 [开发说明](./CLAUDE.md)。

## 开始贡献

1. 问题报告尽量包含使用方式、系统与浏览器、复现步骤、预期和实际行为。日志先移除密钥、Cookie、个人路径及不必要的内容信息；安全问题按 [安全说明](./SECURITY.md) 处理。
2. 较大的功能或架构调整先通过 Issue 说明目标与影响范围，避免重复实现。
3. 从维护者指定的目标分支创建短期分支；当前开发集成分支为 `dev`。提交 PR 时核对目标分支，不假设所有 fork 使用同一分支布局。
4. 一个 PR 聚焦一个明确问题。跨前后端的同一接口修复可以一起提交，无关清理请分开。

分支名称使用 `feature/<事项>`、`fix/<事项>`、`docs/<事项>` 或 `chore/<事项>`。人工与自动化协作遵守同一规则；名称应简短、可理解，不包含工具或代理名称、个人姓名，避免长期临时分支。

## 安装与验证

在仓库根目录复制 `.env.example` 为 `.env`，然后分别安装工作区依赖。不要提交真实配置。

| 修改范围 | 基本检查 |
| --- | --- |
| 后端 | 在 `backend/` 运行 `uv sync`，再运行与改动相关的 `uv run pytest tests/... -q` |
| Web | 在 `guangji_frontend/` 运行 `pnpm typecheck`、`pnpm test`、`pnpm lint`、`pnpm build` |
| 扩展 | 在 `guangji_extension/` 运行 `pnpm typecheck`、`pnpm test`、`pnpm build` |
| 品牌 | 在根目录运行 `python3 scripts/generate-brand-assets.py --check`，检查实际使用尺寸 |
| 文档 | 检查命令、相对链接、截图和当前行为是否一致 |

交互与故障回归见 [验收脚本说明](./scripts/library-e2e/README.md)。优先使用隔离 API 或临时数据库；需要联网、生成费用或创建真实收藏的脚本应单独说明，不能把个人收藏库当测试夹具。

依赖变动需一起更新对应锁文件。后端使用 uv；前端与扩展使用 pnpm，避免同时维护 npm 与 pnpm 锁文件。数据库结构变更需提供 Alembic 迁移，并验证已有数据升级行为。

## 提交信息

使用 `type(scope): subject`，例如：

```text
fix(frontend): 保留保存中的个人想法草稿
fix(extension): 使用真实模型 ID 删除模型
docs: 更新本地部署说明
```

类型和长度规则以 [commitlint 配置](./.commitlintrc.json) 为准。标题用中文或英文均可，清楚说明最终变化。仓库提供 [质量检查](./.github/workflows/quality.yml) 和 commitlint 工作流；实际必需检查和分支保护由仓库设置决定。

## PR 内容

说明用户在什么情况下遇到问题、修改后的行为，以及如何验证。界面变化附使用演示数据的截图；协议、迁移或配置变化注明是否需要同步部署。可以使用仓库 [PR 模板](./.github/pull_request_template.md)，删除不适用的项目。

提交前检查：

- 修改范围清晰，已保留他人的未提交工作。
- 相应类型检查、构建和行为测试通过；未执行的检查写明原因。
- 没有提交 `.env`、API Key、Cookie、数据库、个人归档、模型缓存或构建产物。
- 新增图片、代码或依赖的来源和许可明确，保留原作者版权声明。
- 文档与实现一致；历史审计结论没有被误写成当前缺陷或当前能力。

不要为通过检查而随意跳过 Git 钩子或删除本机钩子。若遇到历史配置问题，先核对脚本来源和失败原因，再修复具体配置。

## 发布与后续维护

版本与发布产物由维护者按 [发布手册](./RELEASING.md) 管理。普通 PR 不需要自行打标签、上传商店或删除远端分支。合并后的临时分支由贡献者或维护者按实际协作需要清理。

项目沿用 [MIT 许可证](./LICENSE)，并保留 [BiliNote](https://github.com/JefferyHcool/BiliNote) 与 [vitesse-webext](https://github.com/antfu-collective/vitesse-webext) 的来源致谢。
