# BASE_REGISTRY 默认走 docker.io；国内拉不到 docker.io 时可换 daocloud / 阿里云 / 自建镜像源：
#   docker-compose build --build-arg BASE_REGISTRY=docker.m.daocloud.io
# 或写到 docker-compose.yml 的 build.args / 环境变量里
ARG BASE_REGISTRY=docker.io
FROM ${BASE_REGISTRY}/library/python:3.11-slim

ARG APT_MIRROR=mirrors.tuna.tsinghua.edu.cn
ARG PIP_INDEX=https://pypi.tuna.tsinghua.edu.cn/simple

RUN rm -f /etc/apt/sources.list && \
    rm -rf /etc/apt/sources.list.d/* && \
    echo "deb https://${APT_MIRROR}/debian bookworm main contrib non-free non-free-firmware" > /etc/apt/sources.list && \
    echo "deb https://${APT_MIRROR}/debian bookworm-updates main contrib non-free non-free-firmware" >> /etc/apt/sources.list && \
    echo "deb https://${APT_MIRROR}/debian-security bookworm-security main contrib non-free non-free-firmware" >> /etc/apt/sources.list && \
    apt-get update && \
    apt-get install -y --no-install-recommends ffmpeg curl && \
    rm -rf /var/lib/apt/lists/*

ENV PATH="/usr/bin:${PATH}"
ENV HF_ENDPOINT=https://hf-mirror.com

WORKDIR /app

# uv 按 uv.lock 装依赖：这一层只随 pyproject.toml / uv.lock 变化。
# 国内拉不到 ghcr.io 时，可先 pull 再重新 tag，或换自建镜像源。
ENV UV_DEFAULT_INDEX=${PIP_INDEX} \
    UV_PYTHON=3.11 \
    UV_PROJECT_ENVIRONMENT=/app/.venv
COPY --from=ghcr.io/astral-sh/uv:0.10.6 /uv /uvx /bin/
COPY ./backend/pyproject.toml ./backend/uv.lock ./backend/.python-version /app/
RUN uv sync --frozen --no-dev

# 再复制应用代码（频繁变动不影响依赖层缓存）
COPY ./backend /app

# 运行时直接用 uv 建好的虚拟环境，不再依赖 uv 本身
ENV PATH="/app/.venv/bin:${PATH}"
CMD ["python", "main.py"]
