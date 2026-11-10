# 使用自部署 ASR 验证 B站视频笔记

流程复用 广记 的 `BilibiliDownloader` 与 `UniversalGPT`，优先获取平台字幕；没有可用字幕时，通过 `RemoteASRTranscriber` 调用自部署的 HTTP ASR。网页和 CLI 使用相同的字幕优先策略。

本文前半部分配置独立验证 CLI；Web 收藏库的提供商、任务与存储配置见 [开发说明](../CLAUDE.md)。CLI 的验证输出不等同于收藏库数据库中的内容。

## 安装与配置

在仓库根目录运行（需要系统已安装 FFmpeg）：

```bash
uv venv --python 3.11 .venv
uv pip install --python .venv/bin/python -r backend/requirements-remote.txt
```

根目录 `.env` 中填写以下配置。不要提交凭据：

```dotenv
TRANSCRIBER_TYPE=remote-asr
ASR_FIRST=false
REMOTE_ASR_URL=https://asr.example.com/v1/audio/transcriptions
REMOTE_ASR_TIMEOUT=1800
REMOTE_ASR_TIMESTAMPS=true
REMOTE_ASR_LANGUAGE=
REMOTE_ASR_TRUST_ENV=false
SUMMARY_BASE_URL=https://api.example.com/v1
SUMMARY_API_KEY=<在本地填写>
SUMMARY_MODEL=<服务商提供的模型名称>
SUMMARY_TRUST_ENV=false
```

`TRUST_ENV=false` 表示直连，不使用系统代理。其他环境可按网络情况调整。

## 执行

```bash
.venv/bin/python backend/verify_bilibili.py 'https://www.bilibili.com/video/BV<视频号>'
```

`BV<视频号>` 换成你要处理的视频。结果保存在 `backend/note_results/<BV号>/`：音轨、元数据、ASR 原始响应、
结构化转写、全文、Markdown 总结及验证指标。默认复用字幕缓存；已有 ASR 缓存时仍先检查平台字幕，字幕不可用才复用 ASR。
加 `--refresh` 会刷新字幕或兜底转写；仅验证 ASR 时显式加 `--asr-only`。
采用平台字幕时，不需要下载音轨或调用 ASR；完整视频归档仍独立执行。

脚本使用自己的轻量依赖文件，不会安装或运行本地 Whisper。
网页应用仍需按 [项目 README](../README.md) 安装完整依赖；设置页可以选择“自部署 ASR（远程）”。
网页应用的总结模型仍通过原有供应商设置配置，CLI 的 `SUMMARY_*` 不自动写入其数据库。

## 时间戳

服务支持 multipart 表单 `timestamps=true`，返回 `text`、`language` 和
`segments: [{start: 秒, end: 秒, text: 文字}]`。广记 默认配置开启时间戳，
如果服务明确返回 `timestamps_available=false` 和 `timestamp_error.code=alignment_failed`，
保留识别全文并禁用精确跳转；没有明确标记却缺少请求的时间戳时仍报错。命令行会保存
`transcript.timestamped.txt` 并在总结中生成可回看的 B站时间链接。

服务继续使用 Mano-ASR 的原始识别，另用 Qwen3-ForcedAligner 对齐音频。
当前模型默认关闭数字归一化，广记 也显式传 `normalize_numbers=false`。
Mano 未提供语言标记时由离线 Lingua 检测，必要时可用 `REMOTE_ASR_LANGUAGE=Chinese`
指定。不同语言的对齐质量和额外分词依赖需要分别验证。

旧服务或关闭时间戳时，适配器仍可用整段文件边界表示文本，并标记
`timestamps_available=false`；不会推算分句时间戳。需要更新旧缓存时加 `--refresh`。

转写全文按原样保留。数字、同音词和专名可能有识别错误，总结不会替代原音核查。

## 本地视频归档

命令行流程默认在总结完成后保存完整音视频，配置项如下：

```dotenv
ARCHIVE_VIDEO=true
VIDEO_ARCHIVE_MAX_HEIGHT=1080
VIDEO_ARCHIVE_DIR=
```

默认保存到仓库根目录 `archive/<BV号>/`。该目录已被 Git 忽略；也可把
`VIDEO_ARCHIVE_DIR` 指向外置硬盘的绝对路径。

归档包括：完整音画 MP4、来源及 SHA-256 校验清单、原始转写、带时间戳转写、
SRT 字幕、总结笔记和离线播放页 `index.html`。双击播放页即可播放本地视频，
点击转写时间可跳转；播放页不依赖 CDN 或原平台。原平台下线后仍可离线回看。

默认选择可获取的 1080p 及以下最高 H.264/MP4 视频，另下载音轨后合并，
不进行有损重编码。权限或源清晰度不足时可降到更低分辨率，实际分辨率记录在
`manifest.json`；不会把低清视频放大后声称是 1080p。

归档前会检查音视频轨道和完整时长，避免把静音截图素材或试看片段误当完整视频。
已有视频会复用并检查哈希；检测到损坏时保留文件并报错。

归档完成后可核对 `manifest.json` 中的分辨率、时长与各文件 SHA-256，
确认拿到的是完整音画的成片而非试看片段。

上述 `VIDEO_ARCHIVE_*` 配置和离线播放页属于独立命令行链路（`verify_bilibili.py`）。
当前 Web 与 Tauri 收藏库已有独立的归档任务，使用 `LIBRARY_ARCHIVE_DIR` 等收藏库配置；
两种入口的存储布局和结果文件不同，不能直接混用。

## 长音频、进度与断点恢复

收藏库的远程 ASR 默认把长音频切成 **60 秒**、单声道 16kHz/64kbps MP3 分段；整条音频不再以大 WAV 一次上传。可通过 `REMOTE_ASR_CHUNK_SECONDS`（默认 60）和 `REMOTE_ASR_MAX_UPLOAD_BYTES`（默认 8 MiB）调整。服务端可能同时限制单次大小和时长；某次验证服务的 `/v1/audio/transcriptions/temp` 上限为 600 秒，实际限值以所接入服务为准。

分段结果会合并为完整逐字稿，时间戳加回各段在原视频中的偏移。只有服务实际提供可靠对齐结果时才启用精确跳转。明确的 HTTP 413 会缩小分段。临时转写接口遇到连接中断或 HTTP 502/503 时，最多重试当前分段三次，间隔为 3、8、15 秒。读取响应超时仍直接报错。

收藏库将成功分段按输入音频和请求配置的指纹保存在条目目录 `transcript_parts/`，重试可复用成功结果。中途失败不会发布不完整逐字稿或生成基于缺失内容的笔记。更改来源、语言、时间戳选项或服务地址后不会误用旧结果。

已经排队的笔记会在转写恢复后继续生成。如果笔记已因该次转写失败而停止，手动重试该转写任务时会一并恢复对应的笔记任务。

详情页直接展示归档、转写与笔记的阶段、用时、错误和重试入口；有可测量进度时显示下载字节数或已识别音频秒数，尚无百分比的操作显示等待状态。
