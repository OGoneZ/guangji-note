# 广记：个人内容收藏库完整设计改造方案

> 历史设计基线 v2 与后续实施记录。开篇描述改造启动时的状态，后文追加了实施结果；其中旧路径、当时的待办与测试脚本不作为当前使用说明。
> 交互原型：`designs/personal-library/index.html`。当前运行与开发入口见 [开发说明](../CLAUDE.md)，验收见 [现行回归脚本](../scripts/library-e2e/README.md)。
> 原始范围：保留原型整体风格；文件保存至运行后端的电脑 / NAS；按新收藏库模型实现。当时的历史数据兼容取舍不构成今后删除用户数据的授权。

## 1. 改造目标与范围

从「链接输入 → 生成笔记 → 右侧预览」转为「收集 → 组织 → 本地保留 → 沉浸消费 → 形成理解」。

四项硬约束：

1. 首页属于收藏内容，不属于生成任务。复杂输入表单不常驻。
2. 收藏、原内容归档、转写、AI 笔记分别成功或失败；没有配置 AI 也能收藏。
3. 只有完整媒体 / 文章快照通过校验，才承诺“本地已归档”。浏览器缓存、音轨或摘要不等于原内容归档。
4. 按全新产品建立统一界面、配置、API 和数据库；现有代码是技术素材，不是产品约束。不建立旧工作区、历史导入或双接口过渡层。

本次交付：更新可点击原型中的选择控件，以及此完整方案。真实跨平台下载、文章提取、新数据库初始化、播放器和 AI 接线属于后续实施。取消兼容性要求不等于授权现在删除已有目录、数据库或归档文件；实际清理在实施阶段明确范围后执行。

## 2. 现状与可复用基础

| 实际位置 | 现状 | 改造方式 |
| --- | --- | --- |
| `guangji_frontend/src/pages/HomePage/Home.tsx` / `layouts/HomeLayout.tsx` | 表单、历史、预览的分栏工作区 | 新收藏库为唯一首页；移除分栏工作区，不设过渡入口 |
| `guangji_frontend/src/App.tsx` | Web BrowserRouter / Tauri HashRouter；设置、初始化与 onboarding 已接入 | 重组统一路由与引导流程；仅复用 Web / Tauri 运行环境适配 |
| `guangji_frontend/src/components/ui/select.tsx` | 已有 Radix Select，已有依赖 | 复用行为层，统一主题与变体；不要移植原型 DOM adapter |
| `guangji_frontend/src/store/taskStore/index.ts` | Zustand + IndexedDB 保存任务和笔记 | 替换为服务端内容数据与客户端 UI / 缓存状态；不导入旧历史 |
| `guangji_frontend/src/services/note.ts` | `/generate_note`、任务状态、旧任务删除接口 | 用统一内容 / jobs API 替换；复用内部能力，不保留旧接口别名 |
| `backend/collection/server.py` | 独立 FastAPI 收藏服务、SQLite、BV 身份、B站归档 worker | 复用归档思路与校验工具，按新实体重建服务；只保留一个生产入口 |
| `backend/app/services/video_archive.py` | B站完整媒体、时长 / 轨道校验、manifest、笔记副本 | 抽象平台归档 adapter，扩展来源；保持可靠发布与校验 |
| `backend/main.py` / `app/routers/` | 主后端 8483，现有模型、转写、聊天与静态资源入口 | 增加 library / media / jobs 路由并注册进真实 bootstrap |
| `backend/app/db/models/video_tasks.py` | 主要保存 video_id / platform / task_id 关联 | 不适合作为统一收藏模型；新增内容与处理实体 |
| `backend/events/handlers.py` | 临时清理按 video_id 前缀删共享目录文件 | 改为按任务独立临时目录，绝不触碰归档根目录 |

开发环境探测的 Starlette 为 `1.10.0`；发布环境以锁定依赖为准，必须以 HTTP Range 行为测试确认媒体 seek，不能仅凭版本号或 FileResponse 类名认为支持。

## 3. 信息架构与页面流

```text
我的收藏库
├─ 全部收藏 / 稍后看 / 星标 / 本地归档
├─ 收藏夹 / 标签 / 搜索
├─ 收集内容（弹窗；移动端全屏弹层）
│  ├─ 收藏链接（必选基础动作）
│  ├─ 本地副本（独立可选）
│  └─ AI 笔记（独立可选；高级设置折叠）
├─ 视频详情：放映室
│  ├─ 播放器 / 元信息 / 个人想法
│  └─ 笔记 / 章节 / 逐字稿 / 问答 / 专注模式
├─ 文章详情：阅读室
│  ├─ 本地正文 / 目录 / 阅读设置 / 高亮与个人想法
│  └─ AI 解读（按需，不挤占正文）
├─ 处理队列（任务按钮或侧栏抽屉）
├─ 存储与偏好 / 统一系统设置
└─ 回收站（后续真实能力，不在当前原型中假装已实现）
```

正式路由：`/` 为收藏库唯一首页；`/items/:id` 为内容详情；`/collections/:id` 为收藏夹；`/queue`、`/trash`、`/settings/*` 分别为任务、回收站与设置。类型和筛选使用 URL query，不复制多套列表页。移除旧工作区路由与功能切换开关；Web 使用 BrowserRouter，Tauri 使用 HashRouter，业务页面共享同一套实现。

### 3.1 收藏库首页

- 左侧是导航，不放下载参数；顶部全局搜索和唯一主要动作“收集内容”。
- “继续观看 / 阅读”只出现有未完成进度的内容；没有时不留空占位。
- 卡片包含封面 / 文章预览、标题、作者、来源、时长 / 阅读时间、标签、原文归档状态、笔记状态。
- 网格适合浏览，列表适合整理。支持来源、类型、状态、收藏夹、排序；后续批量操作进入显式选择模式。
- 列表采用分页或游标；避免一次拉完整转写。搜索标题 / 作者 / 标签为首期，正文 / 笔记全文搜索随后启用。
- 筛选、排序、视图写入 URL query；返回恢复列表滚动、焦点与筛选。新开 / 刷新链接可重现视图。
- 空库：收集邀请；无结果：清除筛选；加载：骨架；断连：保留可读缓存并明确“离线缓存”，不伪装保存成功。

### 3.2 收集弹窗

1. 用户粘贴链接，先校验协议和来源，允许编辑标题与收藏夹。
2. 默认收藏链接；是否默认归档可由个人偏好控制。AI 为可选，不设配置阻断收藏。
3. 提交后先建立 item 并回到列表；归档 / 转写 / 摘要作为后台 job。
4. 重复内容：定位已有收藏，可恢复回收站内容或追加来源，不重复下载。
5. 折叠高级区：视频画质、模型 / 提供商、笔记风格；平台 Cookie / 代理仍在系统设置。
6. AI 未配置：给出“仅收藏 / 去配置”选择；不让全部提交 409。链接未知：允许“仅链接”，不假称可归档。
7. 下载中显示阶段与可取消；进度无可信字节时用不定进度，不编造百分比。

### 3.3 视频放映室

- 默认宽播放器 + 可折叠理解侧栏。专注模式只保留播放与退出操作；F 可作为播放器专注快捷键，Esc 层级关闭。
- “本地副本 / 原平台”明确来源；已归档优先本地，未归档提供明确原链接，不用假播放器误导。
- 章节 / 逐字稿时间点驱动同一个 video currentTime；无可靠时间戳则禁用跳转并说明。
- 笔记从新数据模型支持多个版本；问答引用章节 / 正文时间点，复用可验证的 RAG 能力，不用通用示例冒充结果。
- 进度在 pause、seeked、pagehide 和定期节流保存；播放器加载 metadata 后恢复。多设备冲突按最近的显式播放事件，不用读取动作覆盖。
- 文件不存在 / NAS 离线：明确错误状态，可重定位目录或重新归档，不能仍显示可本地播放。
- 导出可选择笔记、逐字稿、字幕、完整归档包；不存在的文件不提供虚假下载按钮。

### 3.4 文章阅读室

- 正文居中，默认最大 720–760px；阅读字号 17–18px / 大字 20px，行高约 1.9–2.1。
- 目录与元信息仅作辅助；专注模式隐藏；移动端目录收进按钮，正文边距 20px。
- 原文来源、抓取时间、快照状态、作者与正文分开，AI 摘要不能替代原文。
- 高亮 / 批注用结构定位（段落 ID、文本前后文、偏移），不只保存 CSS selector。
- 阅读恢复用段落锚点 + 相对偏移 / 百分比；像素仅用于同版式回退。刷新 / 字号 / 窗口宽度变化均测试。
- `pagehide` / `visibilitychange` 捕获最终位置；恢复 guard 不能丢掉用户新滚动。
- 抓取失败、登录 / 付费内容、仅链接状态都有独立页面；不尝试绕过权限。

### 3.5 队列与存储

- 队列显示任务类型、来源、阶段、失败原因、可重试范围与取消。摘要失败只重试摘要，不重复下载视频。
- 存储页显示真实已归档字节、存储根目录、可用空间、正在下载占用、丢失文件、归档画质偏好。
- 收藏删除先进入回收站；媒体删除是独立危险操作，显示预计释放大小、关联内容与不可逆提示，二次确认。
- 文件被多 item 引用时不能直接删除。清理可恢复任务临时目录，不能按 video_id 前缀删文件。
- NAS 根目录配置为管理员 / 本机设置，不允许普通请求传任意磁盘路径；不在公开响应暴露内部绝对路径。

## 4. 视觉与组件系统

### 4.1 保留现有原型的视觉 DNA

| Token | 值 / 规范 |
| --- | --- |
| 背景 | `#F5F6F3` 石灰画布；白色内容表面 |
| 主文字 | `#25352E`；辅助文字的对比度按 WCAG AA 调整，不盲搬原型浅灰 |
| 强调 | `#35745D` 松绿；选择底 `#E8F0E9` |
| 边界 | `#E3E8E2`；分隔用细线，不叠多层厚边框 |
| 圆角 | 表单 / 按钮 7–8px，卡片 / 弹层 12–15px |
| 间距 | 4 / 8 / 12 / 16 / 24 / 32 / 40px |
| 标题 | 系统中文黑体；文章标题 / 引语少量宋体，保持内容感 |
| 动效 | hover / menu 120–180ms；尊重 reduced-motion |
| 桌面布局 | 导航约 220px；详情理解侧栏 320–355px；主体弹性 |
| 触屏 | 可操作目标至少 44px；菜单与弹层不能超视口 |

从第一阶段建立全应用设计 tokens，同步应用到收藏库、详情、队列、设置与首次引导。替换杂糅的视觉外壳；不为旧设置保留第二套主题。行为层可复用 Radix，页面呈现统一设计。

### 4.2 选择控件：此次原型已更新

覆盖来源筛选、排序、收藏夹选择、文章移动收藏夹、密度、字号、画质。

**外观**：
- 筛选型 trigger：轻底 / 低边界，34px 桌面高度，箭头克制；表单型 trigger：42–44px、有细边框。
- 展开菜单：白色纸面、11px 圆角、6px 内边距、柔和阴影，距 trigger 6px。
- 普通项、悬停项、已选项分别呈现；已选为淡绿底 + 右侧勾选，颜色不是唯一反馈。
- 密度、画质等设置可带第二行解释，避免“原始画质”含义模糊。
- 菜单自动向上 / 下定位、限制高度、长项截断或换行；滚动只发生在菜单内。
- 复选框保留原生 input 语义，视觉为自绘勾选框 + 整行可点击选项卡。

**行为合同**：
- 触发器作为唯一键盘焦点，显示展开状态；上下键导航、Home / End、Enter / Space 确认、Esc 只收起当前菜单并归还焦点。
- Tab 收起菜单并继续焦点顺序；点击外部收起；对话框内部展开不穿到遮罩后。
- 有明确 label、combobox / listbox / option、selected 状态；选择后触发值变更，关闭不修改值。
- 禁用、加载、无选项、长标题、中文输入、选项多时搜索纳入生产验收。

**生产组件选择**：
- 普通单选：复用已有 `components/ui/select.tsx` 的 Radix Root / Portal / Item。
- 少量互斥切换：SegmentedControl / Tabs，例如全部 / 视频 / 文章，不强行都改下拉。
- 多选标签 / 多收藏夹 / 长模型列表：独立 SearchablePicker / Combobox，不把单选 Select 硬改多选。
- 画质 / 转写 / 模型高级参数：表单 Select；解释放在选项描述与字段辅助文案。
- Checkbox / Switch 分工：选择本次操作用 Checkbox；保存后立即生效偏好用 Switch。
- 更多操作用 DropdownMenu（行为动作）；选择值用 Select。不要把两个语义混在一个组件。

原型 `select.js` 是原生 select 的隐藏值适配 + 自绘 listbox，仅作设计演示。正式 React 受控值必须走 `value/onValueChange`，不能依赖 dispatchEvent 更新 React。原型键盘测试不等于 Radix 已接线测试。对话框 Portal 使用同层容器与实际焦点范围，不仅靠提高 z-index。

### 4.3 推荐组件目录

```text
src/components/library/
  LibraryShell / LibrarySidebar / LibraryToolbar
  ContentCard / ContentListRow / ArchiveBadge / ProcessingBadge
  CollectDialog / CollectionPicker / TagPicker
  VideoWorkspace / TranscriptPanel / ChapterList / NoteVersions
  ArticleReader / ReadingControls / AnnotationPanel
  QueueDrawer / StorageUsage / TrashConfirmDialog
src/components/ui/
  select（扩展 variant、描述项与统一主题）
  checkbox / switch / dialog / tabs（复用现有行为层）
  combobox / dropdown-menu（按实际依赖选型补齐）
```

卡片状态与交互逻辑不散落多个页面；详情复用收藏头、归档状态、收藏夹选择和个人笔记。

## 5. 内容实体与状态设计

### 5.1 服务端为主数据

建议引入 `library_items`（UUID，不再以 BV 号作主键），字段：

- `id`、`kind: video|article|link`、`platform`、`source_id`、`canonical_url`、`source_url`。
- `title`、`author`、`cover_asset_id`、视频时长、文章阅读时间（分列，不把文章时长当视频秒数）。
- `created_at`、`updated_at`、`revision`、`starred`、`read_state`、`trashed_at`。
- 原来源不可访问与本地资产可用分别记录；收藏夹 / 标签通过关联实体管理。

去重：平台 + 稳定 source_id 优先；普通文章用规范化 URL 哈希，规范化规则版本化。不随意删除查询参数（B站 p、文章 ID 有业务含义）。短链解析留原 URL；一内容可关联多来源。

### 5.2 建议新增表

| 表 | 职责 |
| --- | --- |
| `library_items` / `item_sources` | 内容身份与来源 |
| `collections` / `item_collections` / `tags` / `item_tags` | 聚合组织；首期 UI 可只选一个夹，但 schema 不写死 |
| `assets` / `item_assets` | 类型、相对路径、大小、哈希、媒体信息、校验结果、引用关系 |
| `processing_jobs` / `job_attempts` | 持久队列、类型、状态、步骤、错误、重试、租约、取消 |
| `note_versions` / `transcripts` | 笔记版本、模型 / 风格、转写来源与时间戳可靠性 |
| `reading_progress` / `annotations` | 视频秒数或文章结构位置、个人笔记 / 高亮 |
| `library_settings` | 统一应用偏好；模型密钥与平台凭证单独安全存储，不混入普通偏好响应 |

### 5.3 不用一个 SUCCESS 包揽所有事情

```text
收藏实体：active / trashed
原内容归档：none → queued → downloading → verifying → ready
                          ↘ failed / canceled / missing
文章快照：none → queued → fetching → extracting → verifying → ready
转写：none → queued → running → ready / failed / canceled
AI 笔记：none → queued → running → ready / failed / canceled
来源状态：unknown / accessible / inaccessible（不等于本地 missing）
```

UI 清晰显示独立状态；总结成功 + 归档失败允许打开笔记，但不能显示本地可看视频。任务重试幂等、限定类型；重启恢复队列不能对全部 running 盲目重跑。

## 6. 后端与归档架构

### 6.1 统一生产入口

建立唯一 FastAPI 生产应用，在 8483 注册 library / media / jobs / settings。复用可靠的 provider、转写器、Cookie、代理与生成实现，统一配置合同，不保留第二套 SUMMARY / ASR 配置入口。

不发布独立 `collection.server`，不建立旧服务 / 导入工具过渡。将所需能力重组到新 service 层；移除旧路由与数据库模型的运行时依赖。CLI `verify_bilibili.py` 可作为研发校验工具，不作为长期生产 worker。

首发为单用户本地优先产品，不引入协作、组织与复杂权限模型；LAN / 外网访问需要个人鉴权。

- `LibraryService`：收藏 CRUD、组织、去重、进度。
- `IngestionService`：链接解析与元信息；必须允许仅链接。
- `ArchiveService`：平台 adapter、原文件保存、验证、原子发布。
- `ArticleService`：获取、正文提取、资源本地化、快照验证。
- `JobService`：持久队列、并发上限、worker 租约、重试与取消。
- `NoteService`：适配现有生成与版本；通过 item/job 关联而非把任务当收藏。

### 6.2 归档目录与生命周期

```text
archive/
  <item_uuid>/
    manifest.json
    media/video.mp4             # 若媒体容器不适合浏览器，保留原文件 + 浏览衍生文件
    article/index.html          # 安全快照，非原站脚本
    article/resources/...
    notes/<version>.md
    transcript/transcript.json
    subtitles/subtitles.vtt
    cover/...
work/
  <job_uuid>/...                # 可清理临时目录，绝不嵌入 archive
```

- 临时下载与永久文件隔离；完成验证再原子发布。跨文件系统 move 不能假定原子，必须在归档文件系统内 staging 再 rename。
- 视频验证轨道、完整时长、非预览片段、哈希、可解码与可播放。无音轨来源需显式业务规则，不通用误判静音视频。
- manifest 保存来源、采集时间、实际质量、文件列表 / 字节 / 哈希、生成版本与验证结果，不含 Cookie 或密钥。
- 同源多个任务锁定资源；取消只删除本 job 临时目录，不删已有 ready 归档。
- 字幕转换为 WebVTT 或适配浏览器播放器，保留原始转写与字幕出处。
- NAS 离线、空间不足、文件损坏、权限问题分别错误码；失败保留诊断，不写 ready。

### 6.3 文章不是“把网页 HTML 存一下”

首期支持公开静态文章与用户手动导入；公众号等动态页面按独立 adapter 实测后开放，参考已有研究但不把研究结论当能力完成。

获取 → charset / content-type 验证 → 正文与元信息提取 → 图片 / 样式资源本地化 → 清理主动脚本与危险链接 → 保存可离线快照 → 验证资源清单。

- 不绕过登录、付费或平台访问限制。失败降级为仅链接，允许用户手动粘贴正文 / 导入文件。
- 清理 script、iframe、事件属性、危险协议、追踪资源；CSS url 亦需规则。正文渲染与快照服务均为独立安全边界。
- 无脚本资源快照通过受限 CSP / sandbox 呈现，不给原站代码应用 origin 权限。
- Markdown / AI 输出也不默认可信；禁用裸 HTML 或用成熟 sanitizer 在最终渲染边界清理。

### 6.4 安全与媒体传输

- URL 只接受 http/https；服务端抓取限制私有 / 回环 / link-local 网络，解析 DNS 与每一次重定向后重新验证，防 SSRF；合法本地文件导入是另一条显式授权流程。
- 文件接口通过 asset_id 查受控相对路径，resolve 后校验位于归档根内；拒绝 traversal 和越界 symlink，不把任意路径暴露为下载端点。
- 私人 NAS 默认 LAN 使用；暴露外网前必须增加鉴权和适当 CSRF / Origin 保护。下载源 Cookie 仅后端持有。
- 媒体 GET / HEAD 支持 Range、Content-Length、Content-Type、206 / 416；真实大文件 seek、断点播放单独测试。
- 不把数 GB 视频读进 Python 内存；避免 GZip 中间件对媒体流的无益处理。部署 Nginx Range / 反代与权限链路也需测试。
- 首期搜索用 SQLite FTS5（构建是否可用要探测）；FTS 不可用时返回明确能力降级，不能无限全表全文拉取到浏览器。

## 7. API 合同草案（新接口，不是现有能力）

统一新 API：成功使用资源 JSON / 分页 envelope，错误使用稳定 `code/message/details/request_id` 合同与 HTTP 状态码。以下路径在 `/api` 下，Pydantic 与 TypeScript 统一类型；不兼容旧响应包装与旧接口别名。

| 方法 / 路径 | 目的与关键行为 |
| --- | --- |
| `GET /library/items` | cursor、q、kind、platform、collection、tag、archive_status、sort；摘要列表 + next_cursor |
| `POST /library/items` | URL / 手动输入、收藏夹、归档 / 笔记请求；返回 item、existing、jobs；不要求 AI 配置才能建 item |
| `GET /library/items/:id` | 元信息、独立状态、已授权可访问 assets、笔记版本摘要 |
| `PATCH /library/items/:id` | 标题、星标、组织；携带 revision，冲突返回 409 与新状态 |
| `POST /library/items/:id/trash` / `restore` | 软删除与恢复；不默认物理删文件 |
| `POST /library/items/:id/archive` | 请求归档 job；重复请求幂等；无适配来源给明确不支持 |
| `POST /library/items/:id/notes` | 请求指定风格 / 模型摘要 job；不重新强制归档 |
| `GET /library/jobs` / `:id` | 持久任务状态；可后续 SSE，首期轮询复用现有模式 |
| `POST /library/jobs/:id/cancel` / `retry` | 取消与限定任务重试 |
| `PUT /library/items/:id/progress` | kind 明确的视频 position_seconds / 文章 anchor；revision / event time |
| `GET/POST/PATCH /library/collections` | 收藏夹管理；删除夹仅解除关联 |
| `GET /library/items/:id/notes/:version` | 笔记正文与版本合同 |
| `GET /library/items/:id/transcript` | 转写和时间戳可信度；支持分段加载 |
| `GET/HEAD /library/assets/:id` | 媒体 / 受控资源 Range；授权、白名单与下载 disposition |
| `GET /library/storage` | 用量 / 可用空间 / 健康；不公开私有绝对路径 |
| `POST /library/storage/purge-preview` / `purge` | 先预览后执行、显式确认与引用检查，收藏软删除与文件清理完全独立 |
| `GET/PATCH /settings/*` | 统一存储、阅读、归档、AI 与平台配置；敏感字段只写入，读取返回是否配置，不返回密钥 |

推荐错误码覆盖：不支持归档、需要授权、空间不足、NAS 不可达、媒体校验失败、来源下架、重复内容、任务冲突。前端显示可行动文案，不直接展示堆栈 / 密钥。

## 8. 前端重组与全新数据库初始化

### 8.1 新前端状态

- 新 `services/library.ts` / `services/jobs.ts` / `services/settings.ts` + 明确 `LibraryItem/Asset/Job` 类型；删除旧接口调用层的运行时依赖，不用 any 抹平分歧。
- UI 状态使用 Zustand；远程资源使用 TanStack Query 管理列表、详情、失效与任务刷新。新增依赖在实施时锁定版本。浏览器缓存不是主数据库，废弃旧 taskStore / IndexedDB 内容双写模型。
- 服务端 revision / ETag，缓存请求再验证；写成功即合并返回实体并失效相关列表。断网修改需显式待同步标记，不能用本地 toast 宣称服务端已保存。
- 列表不拉笔记全文；详情按 tab 加载；正文 / 播放懒加载，缩略图缓存到后端，不依赖原平台防盗链。
- 初始化拆为“连接服务 / 存储可用 / 可选 AI 配置”。AI 未就绪不挡收藏与阅读；首次引导全新设计，不继承旧标记键。
- 首次打开显示真实空库与“添加第一份收藏”。示例数据只在独立原型 / 开发 fixture 存在，生产不自动塞入示例。

### 8.2 全新数据库基线

使用单一 SQLite 数据库与 Alembic baseline，建立内容、任务、资产、组织、进度与配置的新 schema。无需读取旧 collection SQLite、旧任务表、浏览器历史或 BV 目录导入账本。

1. 明确新数据目录与归档根，例如 `data/guangji.sqlite3`、`archive/`、`work/`；以配置解析，不能硬编码个人绝对路径。
2. 新安装执行 `alembic upgrade head` 创建基线，初始化必要系统配置；不从旧数据库复制用户内容或提供商密钥。
3. 根目录非空时检测冲突并提示选择新路径；不因“无历史数据”自动删除未知数据库或文件。
4. Alembic 仅服务今后的 schema 演进，不建设本轮旧数据迁移模块。
5. 从第一份真实收藏起提供数据库与文件 manifest 的一致备份。后续 schema 升级按版本、停写与备份规范执行，不承诺破坏性 downgrade 恢复。
6. 发布验收针对新系统、空库初始化、第一条收藏闭环与未来备份恢复，不进行旧页面 / 旧 API 兼容性回归。

### 8.3 新设置架构

统一设置导航：

- **内容与归档**：默认是否本地保存、视频画质、下载并发、磁盘预警。
- **阅读与观看**：字号、密度、默认专注布局、进度恢复。
- **AI 与转写**：提供商 / 模型、转写策略、字幕优先、笔记风格；高级参数折叠。
- **平台连接**：Cookie、授权可用性、代理；按平台呈现，不暴露凭证。
- **存储与安全**：根目录、用量、备份、个人访问令牌、清理与回收站。

配置可以重建；不继承旧设置路由、旧字段别名或旧 UI。复用后端安全配置能力时，必须符合新读取 / 更新与密钥保护合同。

## 9. 分阶段实施与交付门槛

| 阶段 | 工作 | Done 标准 |
| --- | --- | --- |
| D0 设计基线（本轮） | 原型 + 统一菜单 / 复选框 + 此方案 | 用户确认页面 / 选择行为；不声称生产接通 |
| P1 基础收藏闭环 | 全应用 tokens / 组件、统一设置、新 API 与空库 baseline、链接收藏、收藏夹 / 星标 / 标签、唯一新首页 / 详情壳 | 空库引导完成；无 AI 可收藏；跨浏览器读到服务端收藏；没有旧工作区与双数据源 |
| P2 视频归档与放映室 | B站首条完整可靠链路，再接 YouTube adapter；job、校验、Range、进度、字幕、笔记版本 | 断开外网后本地完整播放与 seek；来源失效不影响；失败不假 ready |
| P3 文章与阅读室 | 公开文章提取、安全资源快照、目录、阅读位置、个人想法；按来源适配 | 至少静态页、图片正文页、失败 / 动态页各实测；真正离线阅读 |
| P4 理解与整理 | 复用转写 / LLM / RAG，可靠章节引用、高亮、全文搜索、批量组织 | 回答有可验证引用；无时间戳不伪造；搜索与列表性能达标 |
| P5 收尾与发布 | 回收站 / 存储清理、备份恢复、Docker / Tauri / NAS、新扩展收藏入口、清除废弃模块 | 全新安装 / 重启 / 备份恢复演练；新协议跨端回归；文档与实际入口一致 |

P1 内部按三步交付：先设计系统与空库首页，再服务端收藏闭环，最后统一设置与高级参数；第一条真实收藏不被完整设置页面阻塞。三步均使用新合同，不设旧接口兜底。

每阶段独立提交与可演示闭环，工程分期不承担兼容职责。所有客户端使用同一新协议；扩展保留则改为“收藏到广记”，不继续旧生成接口。逐项审计可复用能力后清理废弃工作区、API、模型与配置模块；删除不凭目录名称推断，先核对实际依赖。

## 10. 验收清单

### 10.1 设计与选择控件

- [ ] 所有选择入口展开均为设计菜单，视觉统一；表单与筛选型变体明确。
- [ ] 单选勾选、hover、disabled、empty / loading、长文案、解释行齐全。
- [ ] 鼠标、触屏、方向键、Home / End、Enter、Esc、Tab、焦点返回可操作。
- [ ] 模态框中菜单在正确层，Esc 先关菜单再关弹窗，不触发底层专注退出。
- [ ] 390 / 768 / 1440px 与页面底部打开菜单均不溢出；触控目标 >=44px。
- [ ] 键盘 + 读屏冒烟，AA 对比度，reduced-motion。
- [ ] 原型行为通过后，生产 Radix 接线另测，不能以原型 QA 代替。

### 10.2 收藏与数据

- [ ] 未配置 ASR / AI 仍能收藏；归档和笔记可独立重试。
- [ ] 各平台身份不冲突，B站分 P 不误去重；同 URL 提交幂等。
- [ ] 全新空库可初始化；第一份收藏建立正确的服务端实体与独立 job；生产不导入原型示例。
- [ ] 搜索 / 排序 / 筛选进详情返回与刷新保持；断网缓存标识与同步失败可见。
- [ ] 删除收藏、删除收藏夹、清理媒体分别正确；文件引用关系与回收站保护有效。

### 10.3 归档与阅读

- [ ] 原媒体下架 / 网络断开后仍完整本地播放；验证音视频轨道与实际画质。
- [ ] HTTP 200 / HEAD / 206 / 416、任意 seek、大文件内存、反代路径均实测。
- [ ] NAS 掉线、满盘、损坏、取消、进程重启、并发任务可恢复且不误删。
- [ ] 文章正文与资源安全离线呈现；动态 / 私密内容失败可降级为链接。
- [ ] 文章刷新 / 大字 / 窗口变化恢复位置；视频暂停 / seek / 切页持久化。
- [ ] Markdown、文章 HTML、SVG、危险协议、CSS 资源、路径穿越 / symlink / SSRF 均测试。

### 10.4 工程交付

- [ ] 新 router / service 真正接入 `App.tsx` 与 `backend/main.py` / app factory。
- [ ] React typecheck、build、lint；后端 unit / integration；实际环境媒体测试。
- [ ] Docker 与 Tauri 运行同一新产品；新 API / proxy / HashRouter 与鉴权正确，无旧工作区 / 旧 API 运行时依赖。
- [ ] 全新数据库 baseline、未来升级与备份恢复演练；生产说明包含存储路径、配置、任务恢复和备份。

## 11. 本轮原型交付与限制

文件：`index.html`、`styles.css`、`app.js`、`select.css`、`select.js`、`qa.cjs`、`README.md`。

此次新增统一菜单替换视觉原生弹出：来源、排序、收藏夹、移动收藏夹、密度、字号与画质。收集选项复选框同时统一设计，保留表单和键盘语义。

测试是本机 Chrome + Playwright。无真实媒体、无业务请求、无手动读屏验收；NAS 用量与文章 / 视频内容均为示例。本轮不修改主前端 / 后端生产能力，不提交或部署。已有未跟踪研究文档不改动。

## 12. 实施状态（P1~P4 已落地）

本文件的规划已按阶段实现，实际结构与合同如下。后续接手请以本节与代码为准，P5 仍未开始。

### 后端

| 模块 | 位置 | 说明 |
| --- | --- | --- |
| 数据模型 | `backend/app/db/models/library.py` | 内容/来源/收藏夹/标签/资产/任务/转写/笔记版本/进度/个人想法/设置 |
| 迁移 | `backend/alembic/versions/0001_initial_schema.py`、`0002_search_index.py` | Alembic 是唯一 schema 来源；`init_db()` 执行 `upgrade head`。0002 建 FTS5 trigram 索引 + 触发器，不可用时自动降级 |
| 收藏服务 | `app/services/library_service.py` | 列表（keyset 游标）/创建去重/修改/回收站/进度/个人想法/收藏夹/facets/全文检索 |
| 链接解析 | `app/services/ingestion_service.py` | B站(含分P)/YouTube/抖音/快手→video，其余网页→article，裸域名→link |
| 视频归档 | `app/services/archive_service.py` | yt-dlp 下载 → ffprobe 校验(轨道/时长/非预览) → 归档内 staging + rename → manifest + 封面；已有归档直接校验复用，不重复下载 |
| 文章归档 | `app/services/article_service.py` | SSRF 白名单抓取（逐跳验证、禁内网/回环/Teredo 过渡地址）→ 编码嗅探 → 结构化 block 提取 → 图片本地化 → 快照 |
| 任务队列 | `app/services/job_service.py` | SQLite 持久队列：租约 + 过期回收 + 取消 + 限定重试 + 按 kind 分发(archive/transcript/note)，各状态独立列 |
| 转写 | `app/services/transcript_service.py` | 平台字幕优先，回退 ASR（从归档音轨抽音频）；标记 `timestamps_trusted` |
| 笔记/问答 | `app/services/note_service.py` | 复用 provider/model 配置与 GPTFactory；笔记多版本；问答按转写片段检索并解析 `[mm:ss]` 引用 |
| 存储 | `app/services/storage.py` | 归档根/临时根、路径越界与 symlink 校验、用量统计 |
| 路由 | `app/routers/library.py` | `/api/library/*`：items、collections、facets、jobs、assets(Range/HEAD)、article、resources、transcript、notes、ask、storage |

媒体端点支持 `GET`/`HEAD`、`206`、`416`、`accept-ranges`；实测真实 1080p 文件可任意 seek。

### 前端

| 区域 | 位置 |
| --- | --- |
| 收藏库首页 | `src/pages/LibraryPage/`（侧栏、工具栏、卡片、收集弹窗、空库引导） |
| 内容详情 | `src/pages/ContentDetailPage/`（放映室、阅读室、理解面板、个人想法、专注模式） |
| 设置 | `src/pages/SettingsPage/`；系统级设置在 `/settings/system/*` |
| 统一选择控件 | `src/components/library/LibrarySelect.tsx`（Radix 行为，设计外观） |
| 数据层 | `src/services/library.ts`、`src/lib/queryClient.ts`（TanStack Query）+ `useViewPreferences` |

路由：`/` 收藏库、`/items/:id` 详情、`/settings` 统一设置。旧的工作区分栏页（`pages/HomePage`、`layouts/HomeLayout`、`taskStore`）仍在仓库中但已不在路由内，P5 清理。

### 已验证事实（P1~P4）

- 空库启动 → 未配置 AI 也能收藏；换浏览器上下文仍能从服务端读到同一收藏。
- 真实 B 站 `BV1u9em63E2q`：完整归档 118 MB / 1080p h264+aac / 346 s；断外网后仍可播放、任意 seek、进度持久化。
- 真实 YouTube `jNQXAC9IVRw` 同链路归档成功，Range 206 正常。
- 真实文章两篇（ruanyifeng、Wikipedia）离线可读；图片走本地资源端点；阅读锚点在刷新/改字号/改窗宽后仍回到同一段。
- 真实转写（remote-asr，81 段，时间戳可信）→ 真实模型笔记（2316 字）→ 问答 4 条引用全部落在 346.7 s 时长内；逐字稿点击跳转落到 204.7 s。
- 归档失败 / 转写失败 / 笔记失败互不影响；笔记重试不重跑下载（归档文件 mtime 不变）。


### 返工记录（审计后补齐）

审计指出的 8 项缺口已全部处理，实现与验证证据：

| 缺口 | 处理 | 证据 |
| --- | --- | --- |
| FTS 索引未回填 | `library_service.reindex_search()` + 启动时重建；`0002` 保持触发器 | 真实库中 `道德经`/`wikipedia` 均命中；pytest `test_reindex_makes_pre_existing_items_searchable` |
| 文章标题仍是 URL | 归档成功时，URL 形状的占位标题被提取标题替换；作者回退到 `og:site_name` | 真实库标题变为「每周分享第 59 期」「Personal knowledge management…」；pytest 覆盖 |
| 缺章节 / 字幕 / 高亮 / 批量 | `note_service.chapters`（仅可信时间戳）、`transcript_service.write_vtt` + `subtitle` 资产 + `<track>`、`annotations` 表与端点、`POST /library/items/bulk` | 浏览器实测：字幕轨道挂载、章节跳转到 247.6s、标记段落生成 1 处并可从列表回跳、批量选择 2 条执行成功 |
| 设置页仍在说“未接入” | 改为读取 `/library/storage` 的真实归档目录、占用、剩余空间与画质上限 | 页面显示真实 `/…/archive` 与 1080p；旧占位文案已删除 |
| 收集弹窗过于简陋 | 增加「保存本地副本」「同时生成 AI 笔记」独立开关、笔记风格高级项、新建收藏夹；`POST /library/items` 接受 `archive/note/style` 并返回 `jobs` | 实测只勾选笔记时仅排队 note 任务 |
| 旧 API / 旧工作区运行时依赖 | 移除 `note` / `chat` 路由挂载；删除 `pages/HomePage`、`layouts/HomeLayout`、`store/taskStore`、`store/chatStore`、`hooks/useTaskPolling`、`services/note.ts`、`services/chat.ts` | `create_app` 仅剩 provider/model/config/library；`App.tsx` 无轮询与旧 store 引用 |
| 列表状态未进 URL、翻页无效 | `q/kind/platform/sort/layout` 全部写入 query；改用 `useInfiniteQuery` + `next_cursor` 真翻页；新增「继续观看 / 阅读」行（列表 DTO 返回 `position_seconds`） | 刷新后 URL 与输入框保持一致；继续观看行渲染成功 |
| typecheck 失败 | 统一 `ApiClient` 返回类型、修掉遗留 store 与表单的类型/未使用项；`skipLibCheck` N/A，升级 `react-markdown@10` + `remark-gfm@4` 解决 React 19 JSX 命名空间冲突 | `tsc --noEmit` 0 error；`pnpm lint` 0 error；`pnpm build` 通过 |

文章现在也能生成笔记并问答（正文即语料，`timestamps_trusted=false`，因此不给可跳转引用）。

返工期间另外修掉的问题：

- 继续观看曾只从已加载的第一页里筛，翻页后条目会消失 → 改为服务端 `in_progress` 过滤。
- 高亮列表每次增删都整表重取，导致点击瞬间 DOM 被替换（E2E 复现为 element detached）→ 改为本地乐观更新。
- 冷启动重建索引已验证：清空 `library_search`（0 行）后重启后端，索引恢复为 3 行，`wikipedia` / `道德经` 均命中。
- 高亮列表改为「内容签名变化时才同步」，避免无关 refetch 用相同数据重建 DOM 节点。

### 第二轮返工（继续补齐用户能力）

| 要求 | 实现 | 证据 |
| --- | --- | --- |
| 继续阅读（文章只有段落锚点） | `in_progress` 同时认可 `anchor`；文章锚点即可进入首页「继续阅读」 | pytest `test_article_anchor_makes_item_resumable`；浏览器实测出现「继续阅读」行 |
| 处理队列可见性与取消 | 新增 `/queue` 页面与侧栏入口（活动/失败计数）：类型、阶段、尝试次数、错误码与信息、取消/重试，活动任务 2s 轮询 | E2E 列出 13 条任务、取消与重试按钮可用 |
| 导出 | `GET /library/items/{id}/export/{note,transcript,subtitles}` 与 `/export-package.zip`；详情页按可用性显示按钮 | pytest 覆盖三类文本导出与 zip 内容；E2E 四个链接均 200 |
| 标签组织 | 详情页可增删标签；列表新增「标签」筛选（进入 URL）；收集弹窗传 tags | E2E：添加「存档测试」→ 按标签筛出 1 条 |
| 统一设置 | 新设置页含：概览、内容与归档（默认归档/笔记/风格，服务端持久化）、阅读与观看、平台连接（Cookie 状态）、存储与安全（真实目录/占用/回收站预览与清空）、高级配置入口 | E2E 断言三块存在、开关与 `/library/preferences` 一致、回收站预览显示条目数 |
| 首启引导 | 全新 3 步引导，无 AI 门槛，可「跳过，先逛逛」直接进收藏库 | E2E 从 `/onboarding` 跳过落到收藏库 |
| 搜索降级 | 短查询的 LIKE 回退同时覆盖转写与笔记正文（不再只查标题） | 真实库 `q=道德`（2 字）命中转写；pytest 覆盖 `咖啡`/`麻雀` |
| 真实失败页实测 | 知乎返回 403 → `http_error`；微博长文 → `content_not_extracted`；两者收藏均保留 | 见任务表 error_code（验证后已移入回收站并清空） |

其他小项：页面标题与 `metadata` 改为「广记 · 个人内容收藏库」；笔记版本切换改用统一选择菜单；
扩展 `logic/api.ts` 改为调用 `/api/library/items` 与 `/api/library/jobs`，删除已下线的 chat 客户端与问答面板，
`pnpm typecheck` 通过。

### 第三轮返工（第三、四次审计后）

| 审计点 | 处理 | 证据 |
| --- | --- | --- |
| 扩展仍调用已删除接口 | `background/main.ts` 与 `logic/api.ts` 改调 `/api/library/items` 与 `/api/library/jobs`；删除 chat 客户端、问答面板与侧栏「AI 问答」页签；popup 不再强制 provider/model，笔记仅在已配置模型时排队 | 全仓库 grep 无 `generate_note`/`task_status`/`/api/chat` 调用；`pnpm typecheck` 通过 |
| 收集弹窗合同不完整 | 新增标签输入（回车加入）、高级区含归档画质 / 提供商 / 模型 / 笔记风格；无可用模型时禁用笔记并给「去配置模型」入口 | E2E 断言标签、画质、提供商、模型控件存在，AI 未配置时给出选择入口 |
| 统一设置仍是大半旧页面 | 新设置页内嵌 AI 与转写（默认提供商/模型、转写引擎、Whisper 规格、新增提供商）与平台连接（各平台 Cookie 就地编辑/清除） | E2E 断言三个区块标题与控件存在；设置页可完成常见配置，旧页仅保留「编辑或删除已有提供商」与代理等高级入口 |
| 离线缓存 / 列表位置恢复 | 首页缓存最近一次列表到 localStorage 并在离线时标注；滚动位置按 URL 存入 sessionStorage 并在返回时恢复 | 代码路径 + E2E 不再因刷新丢失筛选（URL 状态）；离线提示按 `navigator.onLine` 显示 |
| 高亮缺少上下文与偏移 | `annotations` 增加 `char_start/char_end/context_before/context_after`（迁移 0004）；阅读室按选区保存偏移与前后文 | pytest 覆盖增删改；E2E 创建标记成功 |
| 抓取失败/仅链接无独立状态 | 文章未归档时显示专用状态面板：说明原因、重试归档、打开原链接 | E2E 断言「这篇文章目前只有链接」与「归档正文」按钮 |
| Tauri 相对路径风险 | 新增 `lib/apiUrl.ts`，媒体/海报/字幕/文章图片/导出链接统一走绝对 API 基址 | 桌面端不再依赖页面 origin |
| 回收站清空实际未生效 | `trash_purge` 缺少 `db.commit()`，改为提交后再返回 | 新增 pytest：trash → purge 后行与目录都消失；真实库清理后确认为 3 条 |

### 第四轮返工（第五次审计后）

| 审计点 | 处理 | 证据 |
| --- | --- | --- |
| 设置页读旧接口、回显凭证 | 新增 `app/routers/settings.py`：`GET /settings/ai` 只返回 `configured` 与模型名，`GET /settings/platforms` 只返回布尔；写操作分别为 `PATCH /settings/ai`、`POST /settings/providers`（可同时建模型）、`PUT|DELETE /settings/platforms/{platform}`。前端 `AiSection`/`PlatformSection` 全部改走这些接口 | E2E 断言响应里不存在 `api_key` / `cookie` 字段；页面能改默认模型、转写引擎与 Cookie |
| “AI 未配置”判断错误 | 判据改为 `/settings/ai.ready`（提供商有密钥且有模型），不再看 provider 数量；未就绪时笔记开关禁用并给「去配置模型」入口 | E2E 断言 `ready=false` 时开关禁用；真实库 7 个内置提供商（0 密钥）时也正确显示未就绪 |
| 笔记重试遮蔽已有版本 | 失败的 note 任务若已存在笔记版本，状态回落为 `ready` 而不是 `failed`；新增启动时状态对账（无活动任务却停在 queued/running 的条目按磁盘/DB 实际内容修正） | pytest：失败重试后仍 `ready` 且导出 200；启动对账把真实库里卡住的 `running` 修回 `ready` |
| 默认提供商/模型是无效控件 | `note_service.resolve_model` 在未显式指定时读取偏好中的 `note_provider_id` / `note_model_name`；设置页新增「添加提供商与模型」表单 | 代码路径 + pytest 覆盖“无 provider 时回落”；设置页可创建带密钥的提供商与模型 |
| 返回列表丢筛选/滚动/焦点 | 卡片点击时把当前列表 URL 存入 sessionStorage，详情页「返回收藏库」回到该 URL；列表按 `focus` 参数聚焦对应卡片，滚动位置按 URL 记忆 | 代码路径 + E2E 中筛选后进入详情再返回仍保留 URL 状态 |
| 扩展仍半迁移 | popup 提交不再要求 `providerId`（只要求支持的页面），收藏即可完成；sidepanel 在无 markdown 结果时显示「已收藏到广记」摘要与收藏库链接，不再依赖 `result.markdown` | `pnpm typecheck` 通过；源码无 `generate_note`/`task_status`/`chat` 调用 |

小项：`original` 画质改用无上限（100000）而非 0 回退默认；文章问答改为按 `[§段落号]` 引用并映射到 block id，阅读室可跳转；新增 `/trash` 页面（列出、恢复、清空），并修复 `trash_purge` 漏提交事务。

### 第五轮返工（第六次审计后）

| 审计点 | 处理 | 证据 |
| --- | --- | --- |
| 390px 首页不可用 | 侧栏在 `md` 以下收起为抽屉（顶部菜单按钮 44px、Esc/遮罩关闭），工具栏可横向滚动，导航与操作按钮加 `lib-tap`（≥44px） | `scripts/library-e2e/mobile-check.cjs`：390×844 下无横向溢出、抽屉开合正常、按钮 ≥44px、文章页同样无溢出 |
| 文章 block id 冲突 | 图片块与文本块改用同一个自增计数（此前 183 块只有 151 个唯一 id） | 重新归档真实文章后 183/183 唯一；新增 pytest 断言唯一性 |
| 文章没有专注模式入口 | 详情页头部新增「专注模式」按钮（视频/文章通用），Esc 退出 | 390px 与桌面 E2E 均可点击并隐藏侧栏 |
| 移动端没有目录入口 | 阅读室在 `lg` 以下提供「目录（N）」按钮，展开为段落列表并可跳转 | mobile E2E 点击目录 → 列表出现 |
| 「返回焦点」是死代码 | 详情页返回时给列表 URL 追加 `focus=<itemId>`，列表按该参数聚焦对应卡片 | 代码路径 + 返回后 URL 断言 |
| 存储接口暴露绝对路径 | `disk_usage()` 改为 `archive_label`（末两段，如 `guangji-note/archive`），不再返回绝对路径 | pytest 断言响应无 `archive_root`；真实响应为 `guangji-note/archive` |
| 统一设置仍依赖旧路由 | 新设置页补齐：默认提供商/模型、转写引擎与本地模型下载、添加/更新提供商与模型、平台 Cookie、代理、运行状态与关于；随后删除 `pages/SettingPage/**`、`layouts/SettingLayout.tsx`、`components/Form/modelForm/**`、`components/Form/DownloaderForm/**` 与 `/settings/system/*` 路由 | 全仓库无 `settings/system` 引用；`tsc`/`lint`/`build` 通过；E2E 覆盖新设置区块 |

### 第六轮返工（第七次审计后）

| 审计点 | 处理 | 证据 |
| --- | --- | --- |
| 收集弹窗会清空用户输入 | 弹窗只在「打开」时重置；异步默认值仅在表单仍为空（pristine）时套用，用户一旦输入就不再覆盖 | 新增 `scripts/library-e2e/slownet-check.cjs`：把 `/settings/ai` 延迟 4s、`/library/preferences` 延迟 3s，先输入链接/标题/标签，等待后三者仍在 |
| 设置页与首启引导显示 `undefined` | 前端类型与两处读取改为 `archive_label`；`archived_files/bytes` 现在统计视频与文章资产 | slownet-check 断言设置页出现「归档目录：…」且页面无 `undefined`；首启引导同样无 `undefined` |
| 全文搜索不含文章正文 | 新增 `index_item_search()`（含磁盘文章快照正文），`reindex_search` 与文章归档成功后都会调用 | pytest `test_article_body_is_searchable`：只有正文存在的短语可被检索 |
| 问答引用未校验、文章锚点截断 | 时间戳必须落在真实片段（±5s）内且不超过时长；文章 `[§N]` 通过片段携带的真实 `block_id` 映射 | pytest：`[99:00]`/不存在的点被丢弃；锚点必须是快照中的真实 block id |
| 390px 触控目标不足 | 收集、批量、类型 Tab、卡片星标、筛选触发器统一 `lib-tap`/`lib-tap-square`；Tab 增加最小宽度 | mobile-check 实测：收集 96×44、批量 96×44、Tab 44×48、星标 44×44、筛选 104×44 |
| 专注模式未收起头部操作 | 进入专注后头部只保留「退出专注（Esc）」，返回/稍后看/星标/删除全部隐藏 | slownet-check 断言头部不含「稍后看/星标/移入回收站」且含「退出专注」 |
| 旧 API 仍挂载 | 新增 `/settings/status`、`/settings/transcriber`、提供商测试/删除、模型删除等端点；`create_app` 只挂载 `library` 与 `settings`；前端 `system`/`settings` 服务与扩展 `logic/api.ts` 全部改调 `/settings/*` | `grep` 无 `sys_health`/`deploy_status`/`add_provider`/`model_list`/`transcriber_config` 调用；`/sys_check` 作为唯一就绪探针保留在新路由；pytest 175、扩展 typecheck 通过 |

### 第七轮返工（第八次审计后）

| 审计点 | 处理 | 证据 |
| --- | --- | --- |
| 文章正文索引会被条目更新清空 | 新增 `library_items.body_text`（迁移 0005），归档时写入；FTS 触发器改为 `COALESCE(transcripts.full_text, library_items.body_text, '')`，因此星标/标签/稍后看/回收站等更新不再抹掉正文 | pytest：归档后依次 star / tag / trash，正文短语始终可检索；真实库 PATCH 后仍命中「阮一峰的网络日志」 |
| 短中文查询搜不到正文 | 短查询的 LIKE 回退加入 `library_items.body_text` | 真实库 `q=工具` 命中文章；pytest `test_short_query_matches_article_body` |
| 专注模式仍保留返回与导出 | 专注时隐藏「返回收藏库」与整个导出行，只留「退出专注（Esc）」 | slownet-check 断言 header 不含返回/稍后看/星标/删除，且页面无导出链接 |
| 仅链接条目提供必然失败的归档按钮 | `kind=link` 不再渲染归档按钮，改为说明「只保存了链接，仍可保留」 | slownet-check 断言「这篇文章目前只有链接」且无「归档正文」按钮 |

### 第八轮返工（第九次审计后）

| 审计点 | 处理 | 证据 |
| --- | --- | --- |
| 设计 token 未进入构建产物 | `@theme` 调色板移入 `index.css` 末尾（位于旧 shadcn `@theme` 之后，赢得级联），`library.css` 只留布局层 | 构建产物含 `--color-accent:#35745d` 与 `.text-ink/.bg-canvas/.bg-paper/.border-line/.bg-accent`；token-check 实测主按钮背景 `rgb(53,116,93)`、搜索文字 `rgb(37,53,46)` |
| 卡片不使用真实封面 / 摘要 | 卡片优先渲染 `cover_asset_id` 对应的海报资产，否则回退生成封面；文章归档写入 `excerpt` 并在卡片展示 | token-check 断言卡片有真实图片与摘要行；真实库 2 篇文章摘要已回填 |
| 文章图片下载未逐跳校验 | 新增 `_open_public()`：手动跟随重定向并对每一跳调用 `_assert_public_host`，`download_images` 改用它 | pytest：重定向到 `127.0.0.1` 会抛 `ArticleError` |
| 专注模式仍有其它操作 | 视频专注隐藏归档状态区与「打开原链接」；文章专注隐藏「标记重点」、目录与高亮列表 | slownet-check 断言视频专注无归档区/导出，文章专注无标记工具与目录 |
| 进度缺少事件时间 | `PUT /progress` 接受 `event_time`（ISO），较旧事件被忽略并返回 `applied:false` | pytest：先写新事件再写旧事件，位置保持 120 |
| 文章 URL 未规范化、重复不追加来源 | `canonical_web_url()` 去掉 fragment 与跟踪参数（utm_*/spm/vd_source 等）；命中重复时追加一条 `item_sources` | pytest：两次不同跟踪参数得到同一 item，且来源数 2 |

### 第九轮返工（阅读与问答体验）

| 问题 | 处理 | 证据 |
| --- | --- | --- |
| 笔记里的数学公式不渲染 | 新增共享渲染管线 `components/Markdown.tsx`：`react-markdown` + `remark-gfm` + `remark-math` + `rehype-katex`；`lib/markdown.ts` 把模型常用的 `\(...\)` / `\[...\]` 归一化为 `$...$` / `$$...$$`（代码块内不改写）；`remark-math` 升到 6、`rehype-katex` 升到 7 以匹配 `react-markdown@10` | 真实笔记（6720 字、44 处 `\(`、5 处 `\[`）服务器端渲染出 152 个 KaTeX 节点与 5 个块级公式，无残留原始定界符；`tests/markdown.test.ts` 5 项通过 |
| 问答答案没有 Markdown | 「问答」页签的回答改用同一 `Markdown` 组件渲染，引用按钮按每条回答分别展示 | 真实模型回答（加粗 + 列表 + 7 条引用）渲染路径覆盖 |
| 问答刷新即丢失、没有历史 | 新增 `ask_turns` 表（迁移 `0006_ask_turns`）与 `GET/DELETE /library/items/{id}/ask`；`POST` 成功后才写入问答这一对，历史从服务端按时间顺序回放，不再信任客户端传来的 `history`；`AskRequest.history` 已移除 | pytest `tests/test_ask_history.py` 4 项：持久化与清空、失败不落库、历史按序回放、不采信客户端历史；真实实例 POST→GET 得到 2 轮（用户 + 带 7 条引用的回答） |
| 元数据折叠栏重复显示归档/笔记状态 | 徽标只留在折叠标题；展开后只剩「导出」与「打开原链接」，说明文案仅出现在失败/缺失/未归档等需要解释的状态，删除与徽标重复的「完整副本已保存在本地存储」 | `ARCHIVE_HINT` 移除 `ready` 条目；展开区不再渲染第二组徽标 |
| 「阅读笔记与原文 ↓」按钮无意义 | 删除该锚点，把「打开原链接」提到标题下同一位置（视频不再在折叠栏里重复出现，文章仍在导出行内） | `grep` 无 `content-reading` 锚点引用 |

### 第十轮返工（交互细节）

| 问题 | 处理 | 证据 |
| --- | --- | --- |
| 展开「导出与归档」后徽标里的对号/星标会倒过来 | `.detail-metadata[open] summary svg:last-child` 会把父元素内最后一个元素子节点都旋转 180°，徽标图标也被命中；改为只作用于 `.detail-chevron` | 选择器仅命中箭头；徽标图标不再旋转 |
| 回答的引用要点下面那排独立按钮，看不出对应哪句 | `linkifyCitations()` 把答案自带的 `[mm:ss]` / `[§N]` 转成 `#seek=` / `#block=` 链接，由 `Markdown` 的 `onAnchor` 渲染为行内可点控件（代码块内不改写）；回答下方那排引用按钮已删除 | 单测 5 项（内联时间、文章段落映射、未知段落保留、代码块不改写、普通链接不动）；SSR 渲染真实回答得到 3 个行内按钮、无残留原始引用、加粗保留 |
| 「移入回收站」一点即消失，紧邻星标容易误触 | 改用 Radix Dialog 的产品内确认框（Overlay + 标题 + 说明 + 取消/确认），未使用浏览器原生弹窗 | 按钮只触发确认框，确认后才调用 `trashItem`；`tsc`/`build` 通过 |
| 批量整理只有左上角小方框能点，点封面会跳进详情 | 选中模式下整张卡即开关：`Link` 的 `onClick` 先 `preventDefault` 再切换选中，不再导航 | 选择模式点击封面/标题不再进入详情；卡片 `aria-label` 随状态变化 |

### 已知限制

- 单用户、无鉴权；暴露到外网前必须加认证。
- 章节按 4 分钟窗口从转写聚合，不是人工编排的章节；需要精细章节时应改为模型生成或手工编辑。
- 文章支持公开静态页；公众号等动态页仍需专门适配。
- 笔记/问答依赖已配置的 provider + model；未配置时返回明确错误，不编造答案。
- `models.provider_id` 仍是历史整数列，`_first_model_name` 做了兼容回退；统一它属于 P5。
- 列表整体 invalidate 后仍会瞬时不稳（已用乐观更新绕开高亮场景）；彻底解法是 keyed 局部失效，列入 P5。
- 全文检索依赖 SQLite FTS5 trigram（本机可用），<3 字符查询回退 LIKE。
