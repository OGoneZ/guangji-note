# GPU 说话人分离

`service.py` 用 ASR 主机的 Python 环境运行，需要 CUDA PyTorch、FunASR 1.3.1、scikit-learn、FastAPI、Uvicorn、FFmpeg 和官方 CAM++ 权重。配置 `CAMPPLUS_WEIGHTS` 指向本地 `campplus_cn_common.bin`，以单 worker 启动 `uvicorn service:app --host 127.0.0.1 --port 19998`。权重可从 [FunASR 模型仓库](https://huggingface.co/funasr/campplus/tree/main) 下载。

将 `asr_router.py` 放入 ASR 服务的 API 包，并通过 `app.include_router` 注册其中的 `router`。该路由沿用现有 ASR 的访问控制，将请求转给本机 GPU 服务。广记设置 `REMOTE_ASR_DIARIZATION=true` 和 `REMOTE_ASR_TIMESTAMPS=true` 后，会用现有 ASR 地址的 `/v1/audio/diarizations` 分析整段音频。接口限制为 128 MiB、1 小时，支持可选的 `num_speakers`（1 至 12）。

广记以整个文件为范围分配标签，再用时间重叠与逐字稿对齐。没有足够明确的单一归属时，该句留空。服务繁忙、不可达或缺少可信时间戳时仍保存原转写。旧笔记保留原版本，可以在逐字稿中重新分析并生成新笔记。

自动分离使用能量门限与 CAM++ 音色聚类。背景音乐、音色接近、很短的发言及重叠语音可能影响人数和归属。有明确人数时可以手动指定。该服务提供单一时间线标签。

## Nemotron 3 自动模式

在独立的 CUDA PyTorch 环境中安装 Transformers 5.22.1，放入 [NVIDIA 模型仓库](https://huggingface.co/nvidia/Nemotron-3-Diarization/tree/main)的 `config.json`、`processor_config.json` 和 `model.safetensors`。将 `NEMOTRON_MODEL_DIR` 指向该目录，把 `service.py` 与 `nemotron.py` 放在同一目录，用一个 Uvicorn worker 监听 `127.0.0.1:19997`。FFmpeg 负责解码，Nemotron 环境可省去 torchaudio。在 leju 上使用了隔离环境，复用现有 CUDA PyTorch 并排除了与其 CUDA 版本不匹配的 torchaudio。NumPy 沿用与现有 Numba 兼容的版本。

ASR 进程设置 `NEMOTRON_DIARIZATION_URL=http://127.0.0.1:19997/v1/audio/diarizations` 后，自动模式使用 Nemotron 3。请求指定发言人数或主服务暂时不可用时使用原 CAM++ 服务。自动模式使用 0.5 的活动概率阈值，重叠处取活动分数最高的说话人，以兼容广记的逐句对齐。音频按整个文件送入模型处理，模型内部保留跨片说话人缓存。

### leju 实测

使用 [AISHELL-4](https://huggingface.co/datasets/AISHELL/AISHELL-4) 三个普通话会议录音的前 120 秒，单声道 16 kHz，同一份 PCM 分别送入两个模型。DER 使用官方 RTTM、10 ms 帧、零容差、计入重叠，每段用最优匹配对齐匿名标签。

| 录音 | CAM++ | Nemotron 3 单人时间线 | Nemotron 3 多人时间线 |
| --- | ---: | ---: | ---: |
| L_R004S03C01 | 20.70% | 8.06% | 5.80% |
| M_R003S02C01 | 39.54% | 3.37% | 3.37% |
| M_R003S04C01 | 25.55% | 4.22% | 3.76% |

多人时间线用于对照评估，广记当前消费单人时间线。另测了 9 分钟真实访谈、单人、跨分钟双人交替、三人、合成抢话和静音。两个模型在合成三人样本的自动模式均合并了两位发言者。真实访谈没有人工时间标注，其结果用于确认全流程和速度。
