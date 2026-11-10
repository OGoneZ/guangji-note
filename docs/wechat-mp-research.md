# 微信公众号图文：社区实践、实测结论与接入方案

> 历史调研记录：接口、平台行为和统计仅反映 2026-11-01 的样本。当前应用结构见 [开发说明](../CLAUDE.md)。

> 调研 + 原型验证时间：2026-11-01。原型在临时目录运行，未纳入仓库。
> 样本：**98 条真实文章 URL**，其中 64 条从 GitHub 上聚合公众号链接的仓库随机抽取，
> 31 条来自 `wechat-article-exporter` 自带的**带标签**测试集（普通图文 / 图片分享 / 文本分享 /
> 文章分享 / 内容违规 / 作者已删除），另有 3 条指定样文。

---

## 0. 一句话结论

公众号图文可以做成「正文优先的一等内容类型」，**但真正的难点不在总结，在于页面状态识别和正文保真**：
约 **11%** 的链接是已删除/违规/注销；约 **45%** 的「短内容」页面在服务端 HTML 里**根本没有正文 DOM**
（但正文就在 `meta description` 与内联 JS 变量里，可离线解析，见 §4）。
这两类如果按「提取到空内容」处理，就会静默产出空笔记——这是比排版还原严重得多的问题。

---

## 1. 仓库现状（与图文相关的部分）

以下路径以调研时的广记仓库根目录为基准，部分旧接口现已移除。

| 事实 | 位置 | 影响 |
| --- | --- | --- |
| `Downloader` 抽象只有 `download()` / `download_subtitles()` 两个钩子 | `backend/app/downloaders/base.py` | 图文不是「无声音频」 |
| `skip_download=True` 时**仍然**调 `downloader.download()` 取元信息 | `services/note.py:399-421` | article downloader 必须实现 `download()`，不能 `pass` |
| 已有 `prefetched_transcript` 通道（扩展在浏览器抓 B 站字幕直传） | `routers/note.py:56,195,232` | 是口子，但**不建议**给文章复用，见 §7 |
| `resolve_transcript()` 对平台字幕**无条件**写 `timestamps_available: True` | `services/transcript_policy.py:52-56` | 图文需要 `False` |
| `timestamps_available is False` 时自动剥掉 `link`/`screenshot` format | `services/note.py:206-211` | 图文复用这个降级即可 |
| `image_proxy` **硬编码** `Referer: https://www.bilibili.com/` | `routers/note.py:305-310` | 公众号图会**静默返回 2KB 占位图**，见 §5 |
| `vector_store._chunk_markdown` 按 H2/H3 切块 | `services/vector_store.py` | 文章天然适配；`_chunk_transcript` 不适配 |

---

## 2. 社区路线地图（含存活状态）

### 2.1 单篇 URL 直抓 —— ✅ 主线

`mp.weixin.qq.com/s/xxxx` 是长期链接，未登录可读。

- **`jackwener/wechat-article-to-markdown`**：Python，Camoufox + BeautifulSoup + markdownify。
  代码块处理是它最有价值的部分：`.code-snippet__fix` → 删 `.code-snippet__line-index`
  （行号列里是 CSS `counter(line)`）→ 读 `pre[data-lang]` → 逐行拼 → 占位符 → Markdown 化后还原。
- **教训**：它用无头浏览器（Camoufox）做反检测。实测**普通 UA 直接 requests 就能拿到全文**，
  无头浏览器成本高一个数量级。它用浏览器兜的短内容，其实解析内联 JS/meta 就能拿到（见 §4）。

### 2.2 浏览器扩展 / content script —— ✅ 推荐并行

扩展在已登录浏览器里取 DOM，绕过全部风控，图片已加载。社区对应物是大量 userscript
（易微信、WxArticleSaver、wechatsync）。**直接抄成熟 userscript 的 DOM 规则**，别手搓。
广记已有 MV3 扩展（`guangji_extension`），边际成本最低。

### 2.3 RSS / 微信读书 —— ⚠️ 活着，但方向不同

`cooderl/wewe-rss`（微信读书接口）、`wechat2rss`（付费）。这是目前唯一还能「订阅整号」的路线，
代价是读书账号 token、封号风险、更新延迟。对「贴链接 → 按需总结」的场景价值不大；
若未来做订阅，**对接外部 RSS 服务**，不要在 downloader 层自研。

### 2.4 公众号后台跨号搜索 —— ❌ 已死（2026-07 关闭）

`wechat-article/wechat-article-exporter`（4k+ star）**已于 2026-07-30 停维护**，
README 明写「微信上游核心接口已被官方关闭，无法通过修改代码绕过」。
同作者的 `zoro-build/wechat`（公号三刀）也关掉了「同步历史文章」，只留**按链接 + 合集**。

→ **不要为「批量订阅/抓整号」做设计**，生态位已不存在。

### 2.5 通用正文抽取器（trafilatura / readability）—— ❌ 对本域无效

它们解决的是「正文埋在导航/侧栏/广告里」。公众号正文在固定容器 `#js_content` 里，
不存在这个问题；相反，它们会剥掉我们费力保真的表格、代码与 `figure`。
本域的真实失败模式是「正文不在服务端 HTML 里」，通用抽取器跑同一份 DOM 一样抓不到。

### 2.6 关键对照：成熟项目**不做**标题重建

`wechat-article-exporter` 的 Markdown 导出实现（`shared/utils/markdown.ts`，26 行全文）：

```js
const service = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-', codeBlockStyle: 'fenced' });
service.remove(['style', 'script', 'noscript', 'link', 'meta', 'title']);
service.remove(node => (node.getAttribute?.('class') || '').includes('__bottom-bar__'));
```

即：**删噪声 + turndown，零结构推断**。它把「100% 还原排版」放在 HTML 导出上，Markdown 走保真优先。
这与我们的实测结论一致：公众号没有语义标题，排版信号（字号/加粗）在多数号里不可用，
结构推断交给 LLM 比写在正则里靠谱。

---

## 3. 结构分类学（实测三类，覆盖 100% 的有效长文）

| 类型 | 特征 | 代表 | 标题信号 |
| --- | --- | --- | --- |
| **语义标题型** | 有真 `<h1>`–`<h6>` | JavaGuide（mdnice）、鲸落（h1 当章节名）、阮一峰 | 直接采纳 |
| **排版推断型** | 无 h 标签，居中短段落当章节 | 机器之心、天融信、奇安网情局 | `text-align:center` + 短 |
| **编号型** | 无 h 标签，靠 `1.` / `1.1` / `一、` 起头 | 希泽Sec、北京路劲 | 正则 + 短 |
| **无标题型** | 纯段落流 | 绿盟、蓝星、经纬信安 | 无，交给 LLM |

样本分布（60 篇可用长文）：语义 30 / 排版或编号 20 / 无 10。

### 3.1 实测否掉了「字号」这条捷径

| 文章 | 正文字号 | 标题字号 | 结论 |
| --- | --- | --- | --- |
| 绿盟科技 | 16px | 16px | 字号无法区分 |
| 蓝星安全 | 17px | 17px | 字号无法区分 |
| 机器之心 | 15px | 15–16px | 勉强 |
| 智能汽车设计 | 16px | 17px（部分 51px banner） | 部分可用 |

`font-weight: bold` 也不行：「点击上方关注我」「免责声明：…」同样是整段加粗。
**所以标题推断只保留三种高置信信号：语义标签 / 编号 / 居中。**

### 3.2 隐藏副本：删还是留

微信会把同一段内容渲染两份，一份 `visibility:hidden; opacity:0`。但隐藏层也可能是
**动画初始态 / 唯一副本**。实测踩过：

- 一刀切删隐藏节点 → `005_TonyBai` 丢了一整段正文（那段的可见副本不存在）。
- 一刀切留 → 正文里每段出现两次。

可行判据：**按 40 字切片计算隐藏文本与可见文本的重合率，≥50% 视为副本删除，否则保留并摘掉隐藏样式**。
修完后 `005` 恢复，且 A 篇不再重复。

---

## 4. 短内容：`#js_content` 根本不存在的 45%

用 `wechat-article-exporter` 自带的**带标签样本**做外部验证集，最终结果 **31/31 全部正确**：

| 期望标签 | n | 判定 |
| --- | --- | --- |
| 普通图文 | 4 | ok / article ✓ |
| author（含作者信息） | 1 | ok / article ✓ |
| 文章分享 | 4 | ok ✓ |
| **图片分享** | 5 | ok / article·short·image-only ✓ |
| **文本分享** | 9 | ok / short ✓ |
| 作者已删除 | 5 | deleted ✓ |
| 内容违规 | 2 | violation ✓ |
| 该内容暂时无法查看 | 1 | empty_page ✓ |

### 4.1 它们没有正文 DOM

图片分享 / 文本分享的页面约 2.2MB，全是 JS/CSS，**没有 `#js_content`**；
还有一种变体是「给一个空的 `#js_content` + 图在 `picture_page_info_list` 里」（节日海报类，实测 3 篇）。

### 4.2 但正文就在 HTML 里，不需要无头浏览器

| 要什么 | 从哪取 |
| --- | --- |
| 标题 | `<meta property="og:title">` 或 `window.msg_title = window.title = '...'` |
| 正文 | **`<meta name="description">`** —— `\x0a` 是换行，`\x26quot;` 等还要再 html.unescape |
| 发布时间 | `d.ct_str = '2025-11-05 18:30'` |
| 公众号名 | `d.nick_name = '36氪'`（不在 `window.nickname`） |
| 图片 | `picture_page_info_list[].cdn_url`，**每张都带 `is_qr_code` 标记** |
| 文本分享的正文 | 就是 title 本身（公众号把整段话塞进 title 字段，desc 为空） |

`is_qr_code` 这条特别值：不必再靠「文末孤立图片」去猜二维码，第一性判据是现成的。

社区两个方案（公号三刀、wechat-article-to-markdown）都上无头浏览器来兜这类页面——**绕远了**。

### 4.3 实测覆盖

- 14 条短内容全部提取成功：文本分享 9 条（13–642 字正文，0 图）、图片分享 5 条（84–1518 字正文，1–9 图）
- 3 条节日海报（只有图没有字）→ `image-only`，2/5/2 张图
- 36氪那条 `picture_page_info_list` 有 13 个 `cdn_url`，按 `is_qr_code` 过滤掉 4 张 → 9 张真实配图
- LLM 侧：图片分享产出正常结构化笔记（452 字 → 4 个小节）；文本分享按 `kind=short` 走「概括 + 要点」，不硬凑章节

### 4.4 仍不支持的

- 「该内容暂时无法查看」「文章分享纯卡片页」——真的没有内容，返回 `empty_page`
- 渲染后的短内容页 DOM（`img_swiper_content`）与静态页不同，扩展通道要另写选择器，尚未验证

---

## 5. 图片：HTTP 200 的占位图

实测 `mmbiz.qpic.cn`（同一张图，四个请求头）：

| 请求头 | 结果 |
| --- | --- |
| 无 Referer | `200 image/png` 435,899 B —— 原图 |
| `Referer: https://mp.weixin.qq.com/` | `200 image/png` 435,899 B —— 原图 |
| `Referer: https://www.bilibili.com/` | **`200 image/jpeg` 2,090 B —— 占位图** |
| `Referer: https://example.com/` | **`200 image/jpeg` 2,090 B —— 占位图** |

规律不是「防盗链失效」，而是**「第三方 Referer → 换占位图；无 Referer / 同站 → 原图」**。

**仓库有一个现成的坑**：`image_proxy` 硬编码 bilibili Referer，公众号图走它会静默拿到 2KB 占位图，
**状态码 200、不报错、不告警**。修法：按 host 选 Referer（`mmbiz.qpic.cn` → 不传），
并且**下载后按 content-type + 字节数校验，不要信状态码**。

另一个实测细节：**URL 里的 `wx_fmt=png` 不可信**——同一批图片 16 张里 15 张实际是 WebP
（取决于 `Accept`），扩展名必须从响应的 `Content-Type` 取。

---

## 6. 保真指标（硬指标，可回归）

基准：以「可见 DOM 的叶子文本块」为分母，检查每一块是否出现在输出里。

```
样本 60 篇可用长文（不含错误页）
完全无损：55/60
总缺失：8 块 / 5391 块 = 0.15%
输出中的结构垃圾（counter(line) 残留 / js_content / 占位符残留）：0
```

剩余 8 块全部是发布方推广与免责声明（`点个在看`、`长按二维码加星球`、`转载请联系授权`、
`投稿或寻求报道`），属有意剥离。**需要给剥离规则记 provenance**：语料偏安全/技术号，
法律、财经号的正文里可能合法出现「免责声明」段落，无日志无法排查回归。

页面级状态实测分布（64 条随机链接）：

| 状态 | n | 说明 |
| --- | --- | --- |
| ok | 57 | |
| deleted / violation / account_closed | 7 | **11%**，原本全部会被静默吞掉 |

---

## 7. 与总结侧的边界（实测到的两个坑）

### 7.1 字数统计必须排除图片 URL

第一版按「笔记总字符数 / 原文总字符数」判长度，得到「非技术-36氪 1.76 倍、严重超长」。
真实原因是 `mmbiz.qpic.cn` 的图片 URL 单条约 150 字符，19 张图 = 2850 字，全是 markup。
按**纯正文**重算：36氪 0.36、阮一峰周刊 0.31、哪吒 0.63、丁爸 0.84 —— 全部正常。
→ 任何长度指标都要先剥掉 `![](...)`。

### 7.2 长度预算应由 style 决定，不能写死在 prompt

试过在 prompt 里写「≤ 原文 60%」，实测**不生效**：A 篇 14862 → 14821 字，修复轮次也压不下去。
原因不是模型不听话，而是**这个预算本身没依据**——技术长文的「详细笔记」本来就该接近原文长度
（广记现有 `style=detailed` 的语义就是「尽可能多记录」）。
→ 长度应该是 `style` 的函数（`minimal` 压缩、`detailed` 近似原文），并且用生成后的
**确定性闸门**兜底（超预算再压一轮），而不是指望 prompt。

### 7.3 图片默认全留

试过「装饰图可删」，结果把播客周刊的 15 张单集封面全删了。改为
**默认全留，只有能明确判定为表情包/二维码/名片时才删**：删错图比留多余图代价大。

### 7.4 prompt 要按结构分叉

| 输入 | 指令 |
| --- | --- |
| `heading_source=semantic` | 照抄标题与措辞，每节「一句话结论 + 支撑要点」 |
| `heading_source=heuristic` | 推断的标题明显不是章节名时（图注、引导语）重新归并 |
| `heading_source=none` | 自己归纳 3–8 个 `##`，**归纳依据是话题转折，顺序必须与原文一致** |
| 只有 1–2 个标题的文章 | 结构不够用，需再归纳 3–6 节，不要顺着原文逐段写 |
| `kind=short` / `image-only` | 不硬凑章节，输出「概括 + 要点 + 原文信息集中在图片中」 |

硬约束：禁止任何时间轴标记（`Content-mm:ss` / `[mm:ss]`）、禁止重复标题与元信息、
禁止逐句照搬原文的口语段落（软文尤其）、文末推广/二维码/加群一律不写。

> 注意「禁止时间戳」不能做成「禁止出现 `\d+:\d+`」的断言：实测 `51:45` 是参议院
> 51 票赞成 45 票反对，是真实数据。断言只查时间轴标记形态。

---

## 8. 接入广记的落点

### 8.1 形态

`content_kind: 'video' | 'article'`，一个枚举字段，只在三处真正分叉：prompt 模板选择、
chat 工具描述、segment 处理。**不建议复用 `prefetched_transcript`**：文章是块级 markdown 文档，
segment 是时间切片，复用会在语义（时间戳话术、按时间引用）和数据形状（表格/代码缩进被切坏）上都埋债。

### 8.2 落地清单

1. `models/`：`ArticleResult`（title/account/author/published_at/url/markdown/blocks/images/heading_source/kind/stripped）
2. `validators/video_url_validator.py` + `utils/url_parser.py`：`mp.weixin.qq.com/s/` 识别；`video_id` 取 `sn` 或短链 token
3. `downloaders/wechat_article_downloader.py`：`download()` 返回元信息 + `download_subtitles()` 返回文段
4. `services/transcript_policy.py`：`timestamps_available` 改由 downloader 声明，不再硬编码 `True`
5. `gpt/prompt.py`：`ARTICLE_BASE_PROMPT`，按 `heading_source` / `kind` / `style` 分叉
6. `routers/note.py` 的 `image_proxy`：per-host Referer + content-type/字节数校验
7. `services/chat_tools.py`：article 不给「时间区间」参数，改按小节标题检索
8. `guangji_extension/src/logic/wechat-article.ts`：content script 取 `#js_content` + `data-src`
9. 状态机对外：`deleted` / `violation` / `account_closed` / `empty_page` / `short_content` /
   `risk_control` / `extraction_low_yield` 都要有明确文案，**不要统一成「生成失败」**

### 8.3 明确不做

- ❌ 批量订阅 / 抓整号历史（接口已死）
- ❌ 自研 RSS / 微信读书 token
- ✅ 短内容（图片分享/文本分享）：走 `meta description` + `picture_page_info_list`，已实测覆盖 14/14
- ❌ 渲染型短内容页（`img_swiper_content`）的扩展通道选择器——尚未验证，先别当兜底宣传
- ❌ 引入 trafilatura/readability 兜底（本域无效，还会剥掉表格与代码）

---

## 9. 剩余风险

| 风险 | 说明 |
| --- | --- |
| 语料域偏窄 | 98 条里绝大多数是安全/技术/财经号；生活、情感、医疗类排版风格未覆盖 |
| 风控率无外推力 | 本地住宅 IP 抽样 0/64，但对 Docker/VPS 出口没有任何推断力。上线前应从真实 egress 打一批，把验证页做成一等状态 |
| 占位图判定 | `mmbiz` 行为可能随图片年龄变化，旧图可能无论 Referer 都拿不到原图；按字节数+content-type 校验，别信状态码，也别把单次实测当稳定契约 |
| 剥离过度 | 「免责声明」在法律/医疗类正文里可能是实质内容；必须有 provenance 日志才能做回归 |
| 代码块 | `.code-snippet__fix` 仅在少数样本上验证（本批只有 2 篇带代码块样式） |
| 扩展通道未验证 | 渲染后的短内容页 DOM 与静态页不同，若把扩展当兜底，需先在真实渲染页上验证选择器 |

---

## 10. 参考

- `wechat-article/wechat-article-exporter` —— 已归档；`samples/` 是最好的带标签测试集，`shared/utils/markdown.ts` 是最诚实的实现
- `jackwener/wechat-article-to-markdown` —— 代码块反向工程的最佳参考
- `zoro-build/wechat`（公号三刀）—— 产品形态参考：多格式导出、EPUB 合并、元数据表、本地只读 API 给 Agent
- `cooderl/wewe-rss` —— 微信读书路线
- Readwise Reader / Cubox —— 「用户高亮喂养 AI 而非让 AI 猜重点」的产品化做法

---

## 11. 落地状态

本文的结论已落到 `feat/wechat-articles` 分支，与调研阶段的一处判断相反（短内容**不做**改为**做**），
其余保持不变。

| 结论 | 落点 |
| --- | --- |
| 页面状态识别（deleted / violation / account_closed / risk_control / expired / migrated / bad_request / empty_page / paid_preview） | `services/wechat_article.py:classify_page`，错误码进 `job.error_code`，页面状态写 `item.source_status` |
| 短内容（图片分享 / 文本分享）：`meta description` + `d.nick_name` + `picture_page_info_list`，按 `is_qr_code` 过滤 | `wechat_article._parse_short` / `_short_images` |
| 长文：`#js_content` 为根，隐藏副本按 40 字切片重合率 ≥50% 才删 | `wechat_article._prune_hidden` |
| 标题只认语义标签 / 编号 / 居中 | `wechat_article._heading_level`，结果写 `article.json:heading_source` |
| 图片：`mmbiz.qpic.cn` 不传 Referer，其余按需；扩展名从 `Content-Type` 取；不按状态码判定 | `services/article_service._image_headers` / `download_images` |
| 低产出显式失败，不静默产空笔记 | `extraction_low_yield`（`<80` 字且 0 图） |
| **付费/试读文章显式失败**：服务端只给前 N% 正文，带半截正文成功归档会产出一份「看起来完整」的残缺笔记 | `classify_page` 读 `is_pay_subscribe` / `preview_percent` → `paid_preview`。语料里 2 篇命中（13%、17%），此前被当成完整长文 |
| 剥离留 provenance | `article.stripped`（规则名 + 文本片段） |
| 不复用 transcript 通道，改 `content_kind` | `GPTSource.content_kind`（`video`/`article`），仅在 prompt 模板、段渲染、chat 引用三处分叉 |
| 笔记按 `heading_source` / `kind` / `style` 分叉，禁止时间轴标记 | `gpt/prompt.py:ARTICLE_BASE_PROMPT` + `prompt_builder.generate_article_prompt` |
| 长度是 style 的函数，不写死比例 | `ARTICLE_LENGTH_RULES`（minimal 1/4，detailed 不设上限） |

回归基线：

- `backend/tests/test_wechat_article.py`（36 项）：页面状态、短内容、隐藏副本、推广剥离、表格/媒体、
  采集去重、归档状态、笔记分支；其中视频 prompt 用**改动前的哈希**做 golden，确保视频路径逐字节不变。
- `backend/tests/fixtures/wechat/`：7 篇真实页面压缩件（2.2–3.5 MB → 45–97 KB），
  由 `scripts/wechat_make_fixture.py` 生成，生成前会校验压缩件抽取结果与原页完全一致。
- `scripts/wechat_fidelity.py`：97 篇语料的可见块覆盖率。当前 **75/80 完全无损，总缺失 6 块**（约 5300 块），
  缺失项全部是发布方推广与免责声明，且都记在 `article.stripped` 里；另 2 篇因付费试读显式失败。

仍未做：渲染型短内容页（`img_swiper_content`）的扩展通道选择器、旧 `routers/note.py::image_proxy` 的
per-host Referer（旧视频栈，单独处理）、批量订阅/整号抓取（上游接口已死）。
