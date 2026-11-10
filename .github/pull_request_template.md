## 改动与原因

<!-- 描述具体问题、改动后的行为，关联 Issue（如 Fixes #123）。 -->

## 验证

<!-- 只保留本次相关的检查，写明结果。UI 改动附演示数据截图。 -->

- 前端：`pnpm typecheck && pnpm test && pnpm lint && pnpm build`
- 扩展：`pnpm typecheck && pnpm test && pnpm build`
- 后端：`uv run pytest`
- 交互回归：见 `scripts/library-e2e/README.md`

## 影响与注意事项

<!-- 配置/数据库迁移、兼容性和仍未覆盖的场景。没有则写“无”。 -->

- [ ] 提交标题遵循 `type(scope): subject`
- [ ] 已更新受影响的文档
- [ ] 未包含凭据、个人数据、运行缓存或无关改动
