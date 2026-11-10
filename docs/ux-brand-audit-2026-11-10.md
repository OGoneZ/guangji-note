# 广记用户体验与品牌统一审计

审计日期：2026 年 11 月 10 日。范围为当前工作树的 Web 收藏库、内容详情、设置、队列、回收站、桌面首启，以及浏览器扩展的弹窗、侧栏、设置和网页浮层。

**审计时结论：项目名称迁移基本完成，但品牌图形、产品介绍、扩展管理功能与新收藏库尚未同步。** 当前页面的深绿和纸色方向可以保留；优先完成跨端品牌统一、内容读取错误处理、个人想法草稿保护及收藏整理闭环。单纯更换 Logo 无法解决剩余的操作问题。

下文保留审计时的问题与建议。P1 表示建议上线前完成，P2 表示下一轮体验优化，P3 表示维护清理。标注“浏览器复现”的问题已经通过隔离 API 验证，其余为代码与资源核查；不将视觉建议等同于功能故障。

## 本轮实施结果

用户选择了第三版「归集书签」，并确认在前层加入复古刻印风格的「记」字。正式母版和生成方法见 [品牌规范](../branding/README.md)，[定稿预览](../branding/preview.png) 随仓库保留。

- 品牌：统一网页、首启、扩展弹窗/设置/侧栏/浮层和桌面图标；21 项派生资源由同一 SVG 生成。更新页面语言、标题、产品描述和 README；旧截图退出当前产品展示，前端静态目录中的旧预览移至历史资料。
- 内容读取：正文、笔记、逐字稿、章节与问答记录均区分加载、空内容、缺失和读取失败；可原位重试，读取失败不再引导重复生成。
- 个人想法：按后端与条目保存设备草稿，覆盖刷新、返回、保存失败、保存中继续输入及切换条目后保存回执等情况；存储不可用时说明限制并保留内存草稿。
- 设置：AI 与偏好读取失败不会伪装成未配置；保留已读取值并保护编辑；本地模型下载状态自动更新。
- 扩展：修复真实模型 ID、供应商归属、凭证配置状态、供应商改名、首次加载失败和默认模型切换；模型验证失败仍可只收藏；写入成功但随后读取失败分别反馈。

收藏夹完整整理、移动文章布局、首页密度和管理界面合并仍属于后续阶段，本轮没有将其标记为已完成。下方代码行号对应审计时版本，实施后可能移动。

完成后验证：前端与扩展生产构建、类型检查通过；5 项草稿单测、15 项扩展测试、22 项后端相关测试通过。可靠性故障回归、390/1440px 收藏库流程、四宽度详情阅读，以及真实加载 Chromium 生产扩展的收藏流程通过。生成器校验 21 项图标一致。前端 lint 无错误，保留四项已有 Fast Refresh 警告；扩展改动文件 lint 通过。桌面图标格式已验证，本轮未重新构建桌面安装包。测试使用隔离数据库或模拟 API，不写入真实收藏库。

## 审计时的品牌资源与替换范围

| 优先级 | 入口与当前状态 | 替换范围 |
| --- | --- | --- |
| P1 | 浏览器 favicon 仍是蓝色笔记本加播放三角，与页面深绿「记」字不一致。[入口](../guangji_frontend/index.html#L5) | `guangji_frontend/public/icon.svg`。补齐小尺寸图标与必要的触屏图标，并核对生产页面引用。 |
| P1 | 桌面安装资源仍是相同旧图形；当前 PNG 为 830×824。[打包配置](../guangji_frontend/src-tauri/tauri.conf.json#L41) | `guangji_frontend/src-tauri/icons/icon.png`、`icon.ico`，从正方形母版生成，并补齐、验证 macOS ICNS。 |
| P1 | 扩展工具栏和管理器仍是旧图形，16/48/128 均指向同一张 512 PNG。[manifest 源码](../guangji_extension/src/manifest.ts#L16) | `guangji_extension/extension/assets/icon-512.png`，生成各尺寸文件并更新 `src/manifest.ts`。不要只改生成的 manifest。 |
| P1 | 侧栏与首启手写重复的「记」字品牌块，副标题分别为 YOUR LIBRARY 和 YOUR PERSONAL LIBRARY。[侧栏](../guangji_frontend/src/pages/LibraryPage/components/LibrarySidebar.tsx#L56)、[首启](../guangji_frontend/src/pages/Onboarding/index.tsx#L51) | 共用品牌资源和组件；确定唯一名称、副标题、字标间距与最小尺寸。 |
| P1 | 扩展网页浮层是粉色按钮加 📝，设置页使用蓝色体系。[浮层](../guangji_extension/src/contentScripts/views/App.vue#L50)、[设置](../guangji_extension/src/options/Options.vue#L25) | 浮层、popup、侧栏和设置统一图标、主色、按钮与状态样式。 |
| P1 | README 使用旧 Logo 和旧工作区截图；实看 `doc/image.png` 仍明确展示 BiliNote。[README 图标](../README.md#L4)、[截图](../README.md#界面预览) | `doc/icon.svg` 及 README 引用的 `image1.png`、`image3.png`、`image.png`、`image4.png`、`image5.png`。重拍当前收藏库、文章阅读、视频阅读、扩展收藏和设置。 |
| P2 | 扩展页面标题仍为 Popup / Options / Sidepanel，三个 HTML 与 Web HTML 都声明 `lang="en"`。[popup](../guangji_extension/src/popup/index.html#L2)、[options](../guangji_extension/src/options/index.html#L2)、[sidepanel](../guangji_extension/src/sidepanel/index.html#L2)、[Web](../guangji_frontend/index.html#L2) | 统一为“收藏到广记”“广记设置”“广记侧边栏”和 `zh-CN`。补充准确的产品描述。 |
| P2 | 扩展描述仍是四个平台的视频转 Markdown；README 仍将公众号列为扩展方向；扩展 README 仍有“P1 MVP、仅 popup”等旧说明。[包描述](../guangji_extension/package.json#L7)、[项目简介](../README.md#L22)、[扩展说明](../guangji_extension/README.md) | 统一为当前“收藏视频与文章、保存本地副本、按需生成笔记”的定位，支持范围与实现一致。 |
| P3 | 多份无活跃引用的 Logo 和模板资产留存；`public/preview_1.png` 仍含 BiliNote 且会进入静态发布资源。 | 检查后清理 `src/assets/icon.svg`、扩展 `src/assets/logo.svg`、扩展 `extension/assets/icon.svg`、`public/vite.svg`、`src/assets/react.svg`、`public/preview_1.png` 等；有历史价值的截图移入明确的历史资料目录。 |

五份 SVG（`doc/icon.svg`、前端 `public/icon.svg` 与 `src/assets/icon.svg`、扩展 `src/assets/logo.svg` 与 `extension/assets/icon.svg`）内容完全相同。审计时尚未建立独立的广记图形母版和统一生成流程；实施结果见上方。

扩展 [Logo.vue](../guangji_extension/src/components/Logo.vue#L2) 中仍有 Vitesse 模板外链，但当前仅测试引用，不是已确认的活跃用户入口。应作为模板清理处理，不能把它与正在使用的 favicon 混为一谈。

已经改对的包括项目中文名、主要包名、Tauri productName / identifier、主仓库链接和 Docker 名称。上游 LICENSE 版权声明、README 的 BiliNote 来源与致谢、第三方平台图标及历史 CHANGELOG 应保留，不做无差别字符串替换。

## 影响可靠性的体验问题

| 优先级 | 问题与证据 | 改进与验收 |
| --- | --- | --- |
| P1 | **已归档文章读取失败只显示封面。** `articleQuery` 没有错误分支，503 后仍走 CoverArt。[详情页](../guangji_frontend/src/pages/ContentDetailPage/index.tsx#L377)。浏览器复现。 | 分开显示读取中、正文缺失和连接失败；提供“重新读取”和“打开原文”。失败时仍清楚告知归档记录存在。 |
| P1 | **笔记与逐字稿把读取失败当成无内容。** 笔记列表失败显示“还没有笔记”，笔记正文失败持续转圈，逐字稿 503 显示“还没有可用的逐字稿”并提供生成按钮。[笔记列表](../guangji_frontend/src/pages/ContentDetailPage/components/InsightPanel.tsx#L296)、[正文](../guangji_frontend/src/pages/ContentDetailPage/components/InsightPanel.tsx#L386)、[逐字稿](../guangji_frontend/src/pages/ContentDetailPage/components/InsightPanel.tsx#L428)。三种场景均浏览器复现。 | 正文、笔记、章节、逐字稿、问答记录各自处理加载、空、缺失和读取失败。读取重试与重新生成分开，避免误导用户重复计算。 |
| P1 | **个人想法没有草稿保护。** 内容只存在 React state，手动保存前刷新会恢复旧值；没有未保存提示。[状态与保存](../guangji_frontend/src/pages/ContentDetailPage/index.tsx#L87)、[编辑器](../guangji_frontend/src/pages/ContentDetailPage/index.tsx#L652)。刷新丢草稿已浏览器复现。 | 按内容 ID 保存设备草稿，展示未保存、保存中、已保存及失败状态。刷新、返回列表、断网后可恢复；服务端保存成功后再清理草稿。 |
| P1 | **收藏整理未形成完整闭环。** 侧栏只能建收藏夹和切换，批量操作只能添加到收藏夹；缺少改名、删除收藏夹、移出收藏夹及详情修改所属收藏夹。已有底层接口。[侧栏](../guangji_frontend/src/pages/LibraryPage/components/LibrarySidebar.tsx#L90)、[批量](../guangji_frontend/src/pages/LibraryPage/index.tsx#L478)、[接口](../guangji_frontend/src/services/library.ts#L39) | 收藏夹增加菜单；详情增加“整理”入口修改标题、标签、所属收藏夹。明确“从收藏夹移出”和“移入回收站”的不同后果。 |
| P1 | **AI 设置加载失败会像未配置。** 查询失败后仍渲染空提供商和默认控件。[AiSection](../guangji_frontend/src/pages/SettingsPage/components/AiSection.tsx#L140) | 读取失败展示独立错误与重试；未取得配置时禁用依赖该配置的编辑，避免用户误以为配置丢失。 |
| P1 | **扩展删除模型接口不匹配。** 适配层把模型名称当 ID，删除接口却要求整数数据库 ID；`gpt-4o` 等名称会被拒绝。[扩展适配](../guangji_extension/src/logic/api.ts#L134)、[后端](../backend/app/routers/settings.py#L395) | 返回真实模型 ID，或明确使用供应商范围内的模型名称删除。验收覆盖成功删除、默认模型被删后的提示及失败恢复。 |
| P1 | **扩展已配置凭证仍显示未配置。** Cookie 的 `configured=true` 被转换为空字符串，界面按真值判断；API Key 的 configured 信息也被丢弃。[适配层](../guangji_extension/src/logic/api.ts#L62)、[Cookie 界面](../guangji_extension/src/options/pages/Downloader.vue#L96) | 独立展示“已配置”状态；输入框仅用于替换，注明留空保持不变，清除凭证使用明确操作。无需让后端返回密钥或 Cookie 原文。 |
| P1 | **扩展部分设置首次失败后没有错误或重试入口。** 转写页错误提示放在 `config` 已存在的分支内，首次断网时看不到。[转写页](../guangji_extension/src/options/pages/Transcriber.vue#L93)。供应商页也有类似嵌套。 | 在页面外层统一加载、空、错误、已加载四种状态；首次失败必须可重试。 |

## 页面结构与操作冗余

| 优先级 | 问题与证据 | 建议 |
| --- | --- | --- |
| P1 | 移动端文章的笔记、问答排在整篇正文之后，且笔记区仍为定高内滚动；标题在正文前后各出现一次。[布局](../guangji_frontend/src/pages/ContentDetailPage/index.tsx#L350)、[笔记区](../guangji_frontend/src/pages/ContentDetailPage/index.tsx#L683)、[文章标题](../guangji_frontend/src/pages/ContentDetailPage/components/ArticleReader.tsx#L323) | 增加移动端“原文 / 笔记 / 问答”直达导航，保留一个主标题与元信息区，减少嵌套滚动。 |
| P2 | 首页宣传标题和续读卡片占较多首屏空间。390×844 验证场景有两条续读记录时，首张常规内容卡片约从 y=600 开始，标题接近屏幕底部。[首页](../guangji_frontend/src/pages/LibraryPage/index.tsx#L519) | 空库保留引导；已有收藏时缩短顶部介绍，移动端续读使用紧凑形式，把内容标题和常用操作提前。属于视觉与效率建议。 |
| P2 | “默认笔记风格”在设置中出现两次；“归档画质上限”也重复，普通设置直接展示环境变量名。[设置](../guangji_frontend/src/pages/SettingsPage/index.tsx#L110)、[AI 区](../guangji_frontend/src/pages/SettingsPage/components/AiSection.tsx#L184) | 每个偏好只有一个编辑入口。部署参数放高级说明，用户先看到当前画质及如何调整。 |
| P2 | Whisper 模型参数在不相关转写方式下仍可见；模型下载开始只刷新一次列表，完成状态可能停留在下载中。[模型列表](../guangji_frontend/src/pages/SettingsPage/components/AiSection.tsx#L43)、[下载](../guangji_frontend/src/pages/SettingsPage/components/AiSection.tsx#L72) | 参数随引擎显示；有下载任务时自动跟踪进度，完成或失败后停止轮询，提供重试。 |
| P2 | 视频“自己的想法”有内联与抽屉两个入口，“专注模式”也有重复按钮；未归档说明包含面向实现的解释。[想法](../guangji_frontend/src/pages/ContentDetailPage/index.tsx#L640)、[说明](../guangji_frontend/src/pages/ContentDetailPage/index.tsx#L675) | 统一编辑器，展开仅改变呈现位置；一个主要专注入口；状态说明简化为用户下一步。 |
| P2 | 扩展供应商名称可编辑但没有提交到接口；切换供应商又不清除或校验旧模型。[改名适配](../guangji_extension/src/logic/api.ts#L109)、[模型选择](../guangji_extension/src/options/pages/General.vue#L52) | 实现真实改名或取消无效控件；切换供应商后重新验证模型，界面选择与实际提交一致。 |
| P2 | 扩展复制供应商、转写、下载和部署管理，而新 API 已让这些旧界面出现漂移；侧栏还保留新收藏流程不再提供数据的 Markdown、思维导图分支。[设置导航](../guangji_extension/src/options/Options.vue#L9)、[侧栏](../guangji_extension/src/sidepanel/Sidepanel.vue#L272) | 建议扩展聚焦收藏、连接、收藏默认值、浏览器登录同步，完整管理统一进入 Web 设置。侧栏要么接通现行阅读接口，要么收敛为收藏状态与打开详情，避免保留不可达功能。 |
| P2 | 网页浮层只在注入时判断 URL，未处理 YouTube、B 站站内 SPA 跳转；从首页进入视频可能需要刷新才有按钮。[注入入口](../guangji_extension/src/contentScripts/index.ts#L7) | 监听页面导航并重新识别，支持隐藏浮层和关闭本站浮层。 |
| P2 | 文章段落标记依赖鼠标点击；收藏库 tabs 缺方向键行为；扩展部分选择使用可点击 div/li；问答清空单击立即执行。[段落](../guangji_frontend/src/pages/ContentDetailPage/components/ArticleReader.tsx#L458)、[tabs](../guangji_frontend/src/pages/LibraryPage/index.tsx#L642)、[清空](../guangji_frontend/src/pages/ContentDetailPage/components/InsightPanel.tsx#L581) | 补齐可聚焦按钮、键盘选择和当前状态；清空问答加确认或撤销。 |
| P2 | 平台显示名称不一致，部分位置直接显示 platform code；新建收藏夹一处内联输入、一处原生 prompt。[预览](../guangji_frontend/src/pages/LibraryPage/components/CollectDialog.tsx#L307)、[prompt](../guangji_frontend/src/pages/LibraryPage/components/CollectDialog.tsx#L373) | 统一平台名称映射与新建收藏夹组件，常规操作文案和交互保持一致。 |

## 建议的广记品牌方案

### 名称与产品描述

主名称统一使用“广记”，英文需要时使用“Guangji”。定位统一为“个人内容收藏库”。建议描述为：“收集视频与文章，保存本地副本，留下自己的理解。”AI 笔记作为按需能力表达，避免在商店和 README 中继续将整个产品描述为仅视频转 Markdown。

### 图形与颜色

建议延续当前页面的深绿、纸色和「记」字印章方向。它与“收集、归档、阅读”的定位一致，可以自然覆盖视频、文章和链接。现有系统字体直接渲染的「记」字仍应转为经过小尺寸验证的路径化 SVG，确保不同设备外观一致。

设计需要交付完整字标、独立图标、小尺寸简化图标，以及浅色、深色和单色版本。先验证 16px、24px、32px 的辨识度，再制作大尺寸展示。建议沿用当前主色 `#35745D`、深色文字 `#25352E` 和浅纸色背景 `#F5F6F3`；操作状态色仍承担成功、警告、失败等含义。

### 单一资源来源

建议新增 `branding/`，保存 Logo SVG 母版、颜色与文案规范；用一个生成脚本导出前端、扩展、桌面和文档所需资源。Web 使用统一 BrandLogo 组件，扩展复用同源 SVG 和颜色值。生成 16/32/48/128/256/512 PNG、多尺寸 ICO、macOS ICNS 及实际使用的 favicon；不要继续逐文件手工替换。

发布前验收四类入口：浏览器标签和页面、扩展工具栏和网页浮层、桌面安装器和应用图标、README 与下载展示。旧应用名应只出现在明确的来源说明和历史记录中。

### 文案和组件规则

统一“收藏”“归档”“AI 笔记”的含义：收藏是保存条目，归档是留存本地内容，AI 笔记是可选产物。为收集、保存、重试、删除、恢复制定一致用词。按钮、输入、菜单、确认框、空状态和错误状态共用规则，重点提高常用辅助文字的可读性，减少仅为装饰的英文标签。

## 实施顺序与验收

1. **品牌与发布入口。** 定稿母版与小尺寸版本，建立生成流程，替换四端图标、HTML 元信息、扩展描述和旧截图。验收在实际构建产物中进行，不能仅看源码。
2. **可靠性。** 优先修复五个已复现问题，以及扩展模型、凭证状态和设置加载缺陷。通过失败响应、断网、刷新和恢复测试确认用户不会误判或丢草稿。
3. **操作闭环。** 补齐收藏夹整理和内容元信息编辑；重排移动文章阅读；合并重复设置和扩展管理功能。
4. **细节完善。** 调整首页密度、字号、键盘操作、平台名称与新手引导；清理模板资产和过时说明。

审计阶段验证结果：

- 390px、1440px 的现有 `scripts/library-e2e/ux-workflows.cjs` 均通过，覆盖批量确认/撤销、筛选、搜索返回、重复收藏、队列、回收站分页和恢复。API 完全隔离，没有读写真实收藏库。
- 额外故障注入复现五项：笔记列表错误空态、笔记正文持续转圈、逐字稿错误空态、文章读取失败仅显示封面、个人想法刷新丢草稿。
- 前端 TypeScript 检查通过，ESLint 无错误，有四项已有 Fast Refresh 警告；扩展 `typecheck` 通过。
- 本轮未验证桌面安装包呈现、真实第三方平台端到端流程及所有发布外链；不能据此认定全项目已经达到生产可用标准。

11 月 5 日已经完成的批量选择范围处理、删除确认与撤销、回收站分页和范围确认、主列表与队列错误提示、移动导航、重复收藏处理、真实进度、返回定位和缓存启动，不列为本轮未完成项。详见[上一轮审计与交付记录](./ux-audit-2026-11-05.md)。
