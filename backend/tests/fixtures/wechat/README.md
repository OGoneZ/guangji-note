# 微信公众号合成测试样本

这些 HTML 为项目自行编写的最小合成样本。它们保留提取器依赖的 DOM、元信息及内联数据结构，不包含真实文章全文、公众号标识、访问凭证、第三方脚本或可访问的图片地址。

| 文件 | 验证范围 |
| --- | --- |
| `article_semantic.html` | 嵌套语义标题、标题层级归一、`.code-snippet__fix` 代码、CSS 行号剔除、图片和说明 |
| `article_no_heading.html` | 超过 500 字的普通段落，无标题信号，结果为 `heading_source=none` |
| `short_text.html` | 没有 `#js_content`，正文来自标题，日期和号名来自 `d.ct_str` / `d.nick_name` |
| `short_image.html` | 空 `#js_content`，正文来自 description，13 张合成图片中 4 张显式标记为二维码 |
| `page_deleted.html` | HTTP 200 页面中的删除提示 |
| `page_violation.html` | HTTP 200 页面中的违规提示 |
| `page_empty.html` | 没有正文容器的空页面 |
| `page_expired.html` | 链接过期提示 |
| `page_risk_control.html` | 访问验证和风控提示 |

图片统一指向 `example.invalid`；测试会替换下载边界，不访问网络。作者、公众号、发布时间和文章链接均为占位数据。测试同时约束样本体积和外链域名，避免重新提交整页抓取数据。

隐藏重复层、推广段落、表格、嵌入媒体和付费预览等边界仍在 `tests/test_wechat_article.py` 中独立覆盖。修改样本时应保留所验证的结构，不应仅为使测试通过而删除边界。

运行：

```bash
cd backend
uv run pytest tests/test_wechat_article.py
```

真实网页的离线保真研究应保存在仓库外。`scripts/wechat_make_fixture.py` 是保真裁剪工具，不是隐私清理工具，其输出不能直接替换本目录的公开样本。
