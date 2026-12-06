FROM node:22-bookworm-slim

# 国内构建机加速：Debian 源切阿里云
RUN set -eux; \
    if [ -f /etc/apt/sources.list.d/debian.sources ]; then \
      sed -i 's|deb.debian.org|mirrors.aliyun.com|g; s|security.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources; \
    fi; \
    if [ -f /etc/apt/sources.list ]; then \
      sed -i 's|deb.debian.org|mirrors.aliyun.com|g; s|security.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list; \
    fi

# 生产镜像（R5-1）：数据库使用外部托管 PostgreSQL（Neon/RDS），镜像不包含本地 PG。
# curl 用于构建期模型下载与运行期向量服务健康检查；ca-certificates 显式安装（--no-install-recommends 不带 CA 包）
RUN apt-get update \
  && apt-get install -y --no-install-recommends curl ca-certificates \
  && update-ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --registry=https://registry.npmmirror.com
COPY server/ .

# 前端为本地预构建产物（避免构建机跑 vite）
COPY web/dist /app/web/dist

# ---------- 本地向量化服务（bge-small-zh-v1.5 ONNX 量化，512 维） ----------
WORKDIR /app/embed
# 依赖按锁文件安装：transformers 的两个间接依赖有高危公告（tar、sharp），由 package.json 的 overrides 钉到已修复版本
COPY embed/package.json embed/package-lock.json ./
# 构建机无法访问 CUDA 下载源：跳过 onnxruntime-node 的 CUDA EP 安装（CPU 推理足够）
RUN ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm ci --omit=dev --registry=https://registry.npmmirror.com --onnxruntime-node-install-cuda=skip
COPY embed/server.mjs ./
RUN mkdir -p /app/embed/model/bge-small-zh-v1.5/onnx \
  && cd /app/embed/model/bge-small-zh-v1.5 \
  && dl() { curl -fsSL --retry 3 "$1" -o "$2" || curl -fsSLk --retry 3 "$1" -o "$2"; } \
  && for f in config.json tokenizer.json tokenizer_config.json special_tokens_map.json; do \
       dl "https://hf-mirror.com/Xenova/bge-small-zh-v1.5/resolve/main/$f" "$f"; \
     done \
  && dl "https://hf-mirror.com/Xenova/bge-small-zh-v1.5/resolve/main/onnx/model_quantized.onnx" onnx/model_quantized.onnx \
  && ls -lh . onnx

COPY server/docker/entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh

# 注意：不要在此处设置 PG_HOST/PG_PORT/PG_USER/PG_PASSWORD 默认值——
# 镜像 ENV 会遮蔽 CI 注入的 server/.env（dotenv 不覆盖已存在变量），导致外部 PG 配置失效。
# 相关默认值由 entrypoint.sh 在载入 .env 之后兜底。
ENV NODE_ENV=production \
    PORT=7860 \
    HOST=0.0.0.0 \
    WEB_DIST=/app/web/dist \
    EMBEDDING_BASE_URL=http://127.0.0.1:11435/v1 \
    EMBEDDING_MODEL=bge-small-zh-v1.5 \
    EMBEDDING_TIMEOUT_MS=20000

EXPOSE 7860

# 非 root 运行（G7/R5-1）：运行时不写文件——日志走 stdout、上传走内存存储，
# 向量服务日志写 /tmp（全局可写）。本机演示用镜像见 Dockerfile.standalone（含本地 PG，自举需要 root）。
USER node

ENTRYPOINT ["/app/entrypoint.sh"]
