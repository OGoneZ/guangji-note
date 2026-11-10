# 部署与存储

广记提供源码开发、单镜像和 Docker Compose 部署方式。桌面打包见 [发布手册](../RELEASING.md)，浏览器扩展见 [扩展说明](../guangji_extension/README.md)。远程访问与私有数据管理请同时阅读 [安全与隐私](../SECURITY.md)。

## 单镜像部署

[根目录 README](../README.md#docker) 提供可直接运行的命令。容器内已包含 FFmpeg，端口 80 提供 Web 与 API。建议在实际部署中使用明确的镜像版本；升级前备份数据与配置，并复用原有卷。

| 内容 | 容器路径 | 示例卷 |
| --- | --- | --- |
| 数据库、归档、任务临时文件 | `/app/backend/data` | `guangji-data` |
| 平台及转写配置 | `/app/backend/config` | `guangji-config` |
| 静态截图等资源 | `/app/backend/static` | `guangji-static` |
| 本地转写模型缓存 | `/app/backend/models` | `guangji-models` |

命令显式设置 `LIBRARY_ARCHIVE_DIR=/app/backend/data/archive` 和 `LIBRARY_WORK_DIR=/app/backend/data/work`，使新收藏库归档与临时处理文件落在持久化卷内。不要把整个 `/app/backend` 挂成命名卷，否则首次镜像中的代码也可能留在卷里，覆盖后续升级的代码。

## 从源码使用 Compose

在仓库根目录运行：

```sh
cp .env.example .env
```

按环境编辑 `.env`。当前 Compose 将仓库的 `backend/` 绑定到容器 `/app`；将新收藏库数据位置明确设置到这个挂载范围内：

```dotenv
LIBRARY_ARCHIVE_DIR=/app/data/archive
LIBRARY_WORK_DIR=/app/data/work
```

然后启动：

```sh
docker compose up --build -d
```

浏览器访问 `.env` 中 `APP_PORT` 指定的端口，示例默认 `http://localhost:3015`。数据库默认在宿主机 `backend/guangji.db`，配置、静态资源以及上面指定的 `backend/data/` 保存在宿主机。若改用了 `DATABASE_URL` 或其他路径，应相应配置持久化与备份。

Compose 绑定了源码目录，适合自行构建与开发部署。分发或升级单镜像时使用上一节的数据卷方案，不混用两种目录布局。

## GPU 转写

仅本地转写引擎需要本机 GPU；远程 ASR 在对应服务端运行。GPU 容器需要可用的 NVIDIA 驱动与 NVIDIA Container Toolkit。

仓库的 [GPU Compose](../docker-compose.gpu.yml) 使用 [GPU Dockerfile](../backend/Dockerfile.gpu) 并声明 GPU 设备。CPU 与 GPU 编排使用相同容器名称，切换前停止现有编排：

```sh
docker compose down
docker compose -f docker-compose.gpu.yml up --build -d
```

沿用同一份 `.env` 和持久化目录。启动后在“设置与存储 → AI 与转写”选择需要的本地引擎和模型，并通过日志确认实际设备。模型体积与内存要求不同，应根据设备选择，不把更大的模型视为默认必选项。

## 源码环境

本地开发需安装 FFmpeg 并确保 `ffmpeg`、`ffprobe` 在 PATH 中，或按 `.env.example` 设置路径。后端从 `backend/` 启动，前端从 `guangji_frontend/` 启动，命令见 [开发说明](../CLAUDE.md)。

Web 的 AI 凭据在设置页录入。独立命令行验证工具使用的 `SUMMARY_*` 配置不会写入 Web 的供应商数据库。平台 Cookie、密钥和本地配置都不应提交到 Git。

## 排查

**构建时无法访问镜像源。** Dockerfile 提供 `BASE_REGISTRY`，部分构建还提供 `APT_MIRROR`、`PIP_INDEX`。使用自己信任且可访问的镜像源；不要把某个公共镜像地址的长期可用性当成前提。

**容器重启或健康检查失败。** 使用 `docker compose logs backend` 查看后端启动阶段与实际错误；单镜像使用 `docker logs guangji`。核对转写方式、FFmpeg、目录权限及可用内存。Linux 容器不能使用仅针对 Apple Silicon 的本地引擎。

**改了环境变量未生效。** `VITE_*` 是前端构建时配置，修改后需重新构建前端。后端运行时变量修改后重新创建相应容器；只刷新网页不会更新进程环境。

**Web 空白或代理报错。** 先检查后端健康状态和日志，再核对 Web/API 地址及代理配置。扩展分别配置后端地址和收藏库地址。

**归档目录不可用。** 核对 `LIBRARY_ARCHIVE_DIR`、宿主机挂载、写入权限与剩余空间。不要通过删除数据库或归档目录来处理普通连接问题。
