# 广记品牌资源

广记（Guangji）是个人内容收藏库。产品描述统一为：收集视频与文章，保存本地副本，留下自己的理解。

正式标识采用三层归集书签，在最前层加入具有旧书刊刻印气质的纸白色「记」字。[guangji-mark.svg](./guangji-mark.svg) 是用于构建的唯一母版，[preview.png](./preview.png) 展示最终图标。概念探索稿不参与发布资产生成。

三层圆角书签向右上错位叠放，最前层以柔和 V 形缺口表达书签。「记」字由手绘轮廓构成：菱形点、楔形起收笔、细横粗竖和向上提起的底弧，保留简体字的辨认结构，不依赖字体。层间为真实透明留白，因此在网页、工具栏及桌面背景上保持轮廓。图标四周保留至少图标宽度的八分之一留白，不拉伸，不叠加平台或 AI 服务商标识。品牌名称使用“广记”，紧凑位置可只显示图标；标准副标题为“个人内容收藏库”。来源平台保持自己的名称和识别色。

| 用途 | 色值 |
| --- | --- |
| 前层书签及主要文字 | `#25352E` |
| 主要操作 | `#35745D` |
| 中层书签 | `#35745D` |
| 后层书签 | `#DCE7DC` |
| 操作悬停 | `#285B47` |
| 页面底色及图标笔画 | `#F5F6F3` |
| 选中背景 | `#E8F0E9` |

`guangji-mark-light.svg` 用于深色背景，`guangji-mark-mono.svg` 使用 `currentColor` 作为书签颜色。16px 起优先识别三层书签轮廓；24px 以上用于同时呈现字形的应用内品牌入口。完整品牌块由同源图标、产品名称和可选副标题组成。

## 生成与校验

依赖 Python 3.10+、Pillow 和 librsvg 的 `rsvg-convert`。在 macOS 可通过 `brew install librsvg` 安装渲染器，Debian/Ubuntu 可使用 `apt install librsvg2-bin`；Pillow 通过 `python3 -m pip install Pillow` 安装。资产已提交，普通应用构建无需安装生成依赖。

在仓库根目录运行：

```sh
python3 scripts/generate-brand-assets.py
python3 scripts/generate-brand-assets.py --check
```

生成器更新 Web favicon、触屏图标、桌面 PNG/ICO/ICNS、扩展工具栏与管理器各尺寸 PNG、应用内 SVG 和文档图标。修改母版后统一生成，不手改输出文件。`--check` 对输出逐字节核对；渲染依赖版本变化可能改变 PNG 编码，此时应重新生成并审视图像。

React 使用 `src/components/BrandLogo.tsx`；Vue 使用 `src/components/BrandLogo.vue`。两者支持 `size`、`iconOnly` 和 `subtitle`。Vue 内联可信的本地 SVG，网页浮层无需请求图片或增加资源访问权限。

上游许可证、作者署名和来源致谢继续保留。品牌统一不改变桌面应用标识或已有用户数据位置。
