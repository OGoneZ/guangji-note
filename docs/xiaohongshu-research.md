# 小红书图文和视频接入调研

> 历史调研记录：外部平台结果只反映当时样本与环境，不代表当前成功率或稳定性承诺。当前实现与回归以仓库代码和测试为准。

调研日期为 2026-11-04。范围是从分享文案或单篇链接收藏笔记，保存可离线使用的素材，并复用广记的 AI 分析。

## 实测

| 输入与环境 | 观察结果 |
| --- | --- |
| 四条公开来源的 App 短链，桌面 UA，无会话 | 首跳都指向小红书首页，最终落到登录页。最终响应均为 HTTP 200。 |
| 一篇公开论文引用的网页长链，分别保留和移除访问参数，桌面 UA，无会话 | 两次都落到 HTTP 200 的错误页。错误页也带页面初始状态，无法用脚本是否存在判断成功。 |
| 其中一条短链和两个裸笔记 ID，移动 UA，无会话 | 短链落到首页，两个 ID 的 `explore` 和 `discovery/item` 路径均落到安全错误页。 |
| 仓库环境中的 yt-dlp，使用其小红书提取器自带的两条视频样例 | 两条均返回 `No video formats found`。 |

样本来自[网信办公告](https://www.cac.gov.cn/2025-05/22/c_1749536203490537.htm)、[创作活动说明](https://zhuanlan.zhihu.com/p/780503524)、[公开分享](https://www.facebook.com/ALBERGUE1601/posts/1280266550774649/)、[下载工具文章](https://dcyzq.com/post/3044.html)、[论文](https://ajosr.org/wp-content/uploads/journal/published_paper/volume-3/issue-4/ajsr2025_cmikhcla.pdf)和[yt-dlp 的提取器样例](https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/xiaohongshu.py)。这组样本用于验证失败形态。样本较少且链接有一定时效，本次未使用登录会话，尚未取得图文或视频的端到端成功样本。

## 获取方式

| 方式 | 在广记中的用途 |
| --- | --- |
| 后端读取笔记页 HTML | 用户粘贴链接时先尝试。保留分享访问参数，从桌面或移动端页面内嵌状态提取对应 ID 的笔记。社区实现中可见桌面 `note.noteDetailMap[id].note` 和移动端 `noteData.data.noteData` 两种结构。需校验笔记 ID、类型和素材。 |
| 广记扩展从已打开的笔记页采集 | 匿名请求受限时，从用户可正常阅读的页面提取结构化正文、媒体候选和必要的元数据，交给本地后端。若 CDN 请求也依赖浏览器上下文，需验证扩展拉取并上传文件的路径。此链路仍待实测。 |
| yt-dlp | 当前依赖已有小红书视频提取器。可验证解析后的长链是否能直接复用现有下载流程。图文分流和页面受限识别仍由平台适配层负责。 |
| 官方 API、签名接口、第三方服务 | 官方账户开放文档将 `read_notes` 列为规划中，分享 SDK 面向向小红书发布。社区签名接口额外依赖签名和会话维护。第三方服务会接触分享链接和访问参数，适合单独评估。 |

参考实现包括 [XHS-Downloader 的页面状态解析](https://github.com/JoeanAmier/XHS-Downloader/blob/master/source/expansion/converter.py)及[视频提取](https://github.com/JoeanAmier/XHS-Downloader/blob/master/source/application/video.py)、[Obsidian Xiaohongshu Importer](https://github.com/bnchiang96/xiaohongshu-importer/blob/main/main.ts)和 [MediaCrawler](https://github.com/NanmiCoder/MediaCrawler/blob/main/media_platform/xhs/client.py)。广记使用 MIT 许可，XHS-Downloader 使用 GPL-3.0，可参考字段和行为独立实现。官方能力见[授权范围](https://openaccount.xiaohongshu.com/docs/scope)和[分享平台](https://agora.xiaohongshu.com/)。

## 接入点

1. **识别和去重。** 在 `ingestion_service.parse_link` 识别 `xhslink.com`、`/explore/<id>`、`/discovery/item/<id>`。长链以平台和笔记 ID 去重，短链先保存，后台解析出 ID 后补齐身份，并检查是否已有长链收藏。将去重用的 canonical URL 与抓取用的原始分享链接分开，后者保留 `xsec_token`、`xsec_source` 等原始查询参数。当前归档任务优先取主来源，同一笔记后来补进的新分享链接也应能用于重试。
2. **先分类，再调度。** 统一适配器输出笔记 ID、类型、标题、正文、作者、发布时间和有序媒体候选。小红书图文和视频可共用 URL 形态，归档任务需在分流前确定类型。检查 `job_service._note_dependencies`，它会按条目类型安排归档或转写，待识别期间必须等分类完成，避免提前跑错任务。
3. **图文。** 将正文和按顺序排列的 `imageList` 转成文章块，通过 `article_service.publish_article` 保存快照与本地图片。覆盖短正文、纯图片和部分图片下载失败的情况，尤其要拒绝正文为空且图片全部下载失败的结果。现有 `note_service._article_segments` 跳过图片。若要分析图片内的菜谱、步骤或截图，需要增加本地图像 OCR 或视觉模型输入，并保留图片序号作为引用。
4. **视频。** 从视频状态读取 `masterUrl` 和 `backupUrls`，验证所选流有可用画面和音轨，走 `archive_service.validate_media`、`publish` 和本地播放器。保留笔记说明和封面。建议小红书转写优先等待视频归档，再复用 `transcript_service` 从本地视频提取音轨，减少第二次请求上游。无对白笔记可用说明或关键帧生成分析，并标明内容来源。
5. **失败与重试。** 校验最终页面和目标笔记状态，分别提示登录或访问受限、笔记不可用、结构未知、媒体下载失败。保留收藏和重试入口。对重定向及 CDN 下载限制公网与允许域名，访问参数避免进入日志、导出和 AI 输入。

首轮验证应拿新鲜的图文和视频分享样本，对每种内容分别覆盖 App 短链、完整网页分享链和浏览器采集，另外覆盖纯图、无对白、失效链接和同一笔记短长链重复提交。验收时断网检查图文及视频仍可阅读或播放，再确认正文、图片证据或时间戳能进入对应的分析链路。

## 社区方案复测

同日补测找到了可在本机运行的方案。使用 [ucmao/media-parser 固定版本](https://github.com/ucmao/media-parser/tree/f668da6d3c19847b0b415aaae96cda3fe97390bb)（MIT）的短链解析与小红书提取器，再用独立脚本把返回的媒体 URL 下载到本地。无需账号、手动提供的 Cookie 或 API Key。原型和下载文件保存在临时工作目录，没有接入广记的任务队列。

对 16 个公开样本短码使用 `xhslink.cn` 和 iPhone Safari UA 探测，5 条返回可用笔记状态，其余 11 条落到安全错误页。这个计数只描述所选样本。随后用开源提取器重新从原分享短链下载下表五条笔记，其中四条使用 `.com`，一条使用 `.cn`。已验证的移动端分支是 `noteData.data.noteData`。对照请求中，部分同链接用桌面 UA，即使先访问 `/explore` 预热会话，也会落到登录页。

| 实测样本 | 归档结果 |
| --- | --- |
| [AxnRePgIokn](https://xhslink.cn/o/AxnRePgIokn) | 661 字符正文和 1 张 JPEG。用 macOS Vision 对本地 JPEG 做 OCR，读到了封面字。 |
| [9QenBZfkwDc](https://xhslink.com/o/9QenBZfkwDc) | 220 字符正文和 3 张 JPEG，全部 1920×1440。 |
| [9DquwI1iNLr](https://xhslink.com/o/9DquwI1iNLr) | 73 字符正文、15 张 JPEG 和 15 段对应的实况片段。笔记类型是 `normal`。 |
| [9Yh6F3Un6Yb](https://xhslink.com/o/9Yh6F3Un6Yb) | 149 字符正文、16 张 JPEG 和 16 段对应的实况片段。笔记类型是 `normal`。 |
| [8YH8wmbQcs2](https://xhslink.com/o/8YH8wmbQcs2) | 60 字符说明、1 张封面和 12.28 秒 MP4。原文件约 30.8 MB，ffprobe 识别出 HEVC 画面及 AAC 音轨。FFmpeg 生成了 H.264/AAC 播放副本。本地 whisper.cpp 写出了时间戳 SRT，但只识别出一个短片段。另从本地视频截取第 5 秒画面，核对了原文提到的红毯场景。 |

图文分析样例来自已归档正文和封面 OCR。作者用 Astra 的演示讨论生成模型与基于 3D 工具的渲染路线，并提出视频推理可能成为后续方向。视频分析样例来自原说明和第 5 秒画面。画面显示人物持透明伞挥手，说明标注了 VOGUE 红毯相关话题。样例分析由本次调研完成，尚未调用广记的笔记生成接口。

### 复现要点

- 从原分享链接扩展到完整 `/discovery/item/<id>` 地址。两种短链域名都要识别。保留查询参数并在原请求受限时尝试移动端 UA。
- 使用 `WebFetcher.fetch_redirect_url()` 和 `XiaohongshuParser()` 获取笔记，再调用 `get_image_list()`、`get_real_video_url()`、`get_description()`。媒体下载后检查文件格式和实际字节数。视频用 ffprobe 检查画面与音轨。此原型脚本见临时目录下的 `archive.py`。
- 按解析后的笔记 `type` 分流。实况图文也会包含 `masterUrl` 和 MP4，归档时需要保留与单张图片的对应关系。
- 优先选择可浏览器播放的 H.264/AAC 候选流，只有 HEVC 时可生成兼容副本。对于 /404 安全页，提示链接可能过期或访问受限。当前版本的 media-parser 会把部分此类失败归为已删除，接入时需要修正错误映射。

社区备选 [XHS-Downloader](https://github.com/JoeanAmier/XHS-Downloader) 可用于对照媒体字段，广记采用 MIT 许可，直接复用 MIT 的 media-parser 提取逻辑更合适。[xhs-extractor](https://github.com/asimovVong/xhs-extractor) 提供 Playwright 登录态持久化，可参考做用户主动采集的回退路径，本轮未登录验证。双短链域名和移动端长链的行为也有[社区复现记录](https://linkdigest.dev/blog/xiaohongshu-xsec-token)。

## 单次粘贴的批量实验

沿用上面的 media-parser 固定版本，使用 TinyFish 和网页搜索补充公开分享样本，来源包括社交帖子、文旅案例和品牌视频。以短链分享码去重，排除一个文档占位链接 `/o/example`。有效输入共 71 条，含 55 条新增样本和 16 条上轮样本。测试过程中无登录、无用户 Cookie、无第三方解析 API。样本来自公开搜索，比例仅描述本批。

| 阶段 | 实测 |
| --- | --- |
| 短链展开 | 71 条中 64 条指向单篇笔记，7 条指向个人主页。 |
| 读取笔记 | 64 条中 42 条拿到匹配 ID 的笔记详情，含 30 条视频、12 条图文。新增样本中有 48 条指向笔记，其中 37 条拿到详情。 |
| 页面策略对照 | 42 条成功样本均可用完整移动端分享地址读取，同地址桌面 UA 均转登录。其余 22 条中，20 条返回安全错误，2 条页面无匹配详情。改用 `/explore` 或 rednote.com 没有新增成功。 |
| 长链对照 | 抽取 8 条视频和 8 条图文，`/discovery/item` 的完整参数及仅保留 `xsec_token` 与 `xsec_source` 均为 16/16。改成 `/explore` 后，带完整参数的 16 条均先重定向，裸链 16 条均遇到安全错误。抽查 3 条重定向，有 2 条随后进入验证码页。 |
| 完整本地下载 | 另一次任务重新读取详情再下载，42 条中 22 条完成，含 8 条图文共 43 张图片、14 条通过 ffprobe 校验的视频。20 条在重新读取详情阶段即终止，未尝试下载。两条实况样本的配对 MP4 已在上轮完整验证，本次批量只重下静态图。 |
| 视频候选流 | 14 条完整视频中 5 条通过首选地址下载，均为 HEVC/AAC。9 条通过 H.264 主流恢复，其中 3 条首选地址返回的响应类型不符，6 条超过实验设置的 45 MiB 下载上限。 |
| 后续分析 | 对两条新下载的本地视频提取前 25 秒以内音轨并运行 whisper.cpp，分别生成 1 段和 6 段带时间戳的 SRT。此处验证本地转写链路，未评估转写准确率。 |

第一轮为测媒体可达性使用了小范围请求，只读文件头。部分视频后续用普通 GET 可下载，所以 Range 结果不计作完整归档。第二轮重复读取页面时，连此前成功的链接也可能返回重定向。小批对照看到验证码页，因此应记录挑战状态，并避免把详情读取和媒体下载设计成两次独立的上游取数。测试没有逐条记录那 20 次失败的最终跳转，不能把它们全部归因于验证码或频控。

粘贴输入探针覆盖了裸链接、中文分享文案、紧跟全角标点、HTTP 短链和前面带其他网站 URL 的文案。五种输入都选出预期的小红书短链并展开，但当时笔记页返回重定向，所以未计为端到端成功。个人主页在解析阶段可识别，两条相似域名或 userinfo 伪装样本在 URL 提取阶段被拒绝。

### 自动处理顺序

1. 一次粘贴接收短链、网页链接或整段分享文案。识别精确域名，保留访问参数，展开后用笔记 ID 合并重复收藏。主页面先按移动端分享地址请求，保存安全错误或验证码等状态。
2. 拿到匹配 ID 的笔记后，在同一个任务里选择并下载素材。图文依序保存图片，实况片段按图片配对。视频优先尝试兼容的 H.264/AAC，再尝试其他主流或备用 URL，校验实际文件后发布。多个待处理任务共享并发上限，避免因重复页面请求增加挑战。
3. 从本地素材开始 OCR、转写和笔记生成。普通进度可呈现为“正在读取”“正在归档”“正在分析”。用户需要处理时再给一个明确操作，例如重新复制分享链接，或在浏览器打开笔记后采集。对已明确的安全页和验证码停止自动重试。

原型和逐条日志保存在当次实验的临时目录，未随仓库发布。页面实验为 `experiment.py`、`experiment.log`、`extra.log`，长链对照为 `variants.log`，完整媒体结果为 `media-test.log` 和 `experiment-media/`。公开样本示例见[文旅视频 25XfDTvJI3D](https://xhslink.cn/o/25XfDTvJI3D)及[图文 62HUP6O2USG](https://xhslink.cn/o/62HUP6O2USG)。本轮仅更新调研文档，原型独立运行。
