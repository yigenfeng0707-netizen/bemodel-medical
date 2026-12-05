#!/bin/bash
# BeModel 容器入口：初始化 PostgreSQL → 建库 → 建表 → 启动后端
# 支持两种模式：
#   1) 本地自装 PG（PG_HOST=127.0.0.1，默认）——容器内数据，部署重建即重置
#   2) 外部托管 PG（PG_HOST 指向 Neon/RDS 等）——数据跨部署持久化
set -e

# ---------- 载入 CI 注入的运行时配置（/app/server/.env）----------
# 只补充当前未设置的变量，不覆盖容器真实环境变量（平台 Secrets / docker compose 优先级更高）。
# 必须在下面的 PG_* 默认值之前载入，否则 .env 里的 PG_HOST 会被默认值遮蔽导致误走本地自举。
if [ -f /app/server/.env ]; then
  # 只记录配置项的名字（不记录值）：用于确认每一项最终来自容器环境变量（平台 Secrets）还是 .env 文件
  FROM_FILE="" PRESET=""
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|\#*) continue ;; esac
    key=${line%%=*}
    val=${line#*=}
    key=$(printf '%s' "$key" | tr -d '[:space:]')
    case "$key" in ''|*[!A-Za-z0-9_]*) continue ;; esac
    val=${val%\"}; val=${val#\"}; val=${val%\'}; val=${val#\'}
    if [ -z "${!key:-}" ]; then export "$key=$val"; FROM_FILE="$FROM_FILE $key"; else PRESET="$PRESET $key"; fi
  done < /app/server/.env
  echo "[BeModel] 已载入 server/.env 运行时配置"
  echo "[BeModel] 配置来源 | 来自 .env 文件 →$FROM_FILE"
  echo "[BeModel] 配置来源 | 已由容器环境变量提供（.env 同名项被忽略）→$PRESET"
fi

PG_USER=${PG_USER:-bemodel}
PG_PASSWORD=${PG_PASSWORD:-bemodel}
PG_HOST=${PG_HOST:-127.0.0.1}
PG_PORT=${PG_PORT:-5432}
PG_PLATFORM_DB=${PG_PLATFORM_DB:-bemodel_platform}
PG_DATA=${PG_DATA:-/var/lib/postgresql/data}
PG_ADMIN_DB=${PG_ADMIN_DB:-postgres}

# 判定是否使用外部托管 PostgreSQL
EXTERNAL_PG=0
case "$PG_HOST" in
  127.0.0.1|localhost|"") EXTERNAL_PG=0 ;;
  *) EXTERNAL_PG=1 ;;
esac

# 注意：不要 export PGSSLMODE/PGPASSWORD 到全局——node-postgres 会读取 PGSSLMODE 并尝试 SSL，
# 而本地自装 PG 不支持 SSL，会导致应用启动失败。仅在 psql 探测时局部传入；
# 应用侧 SSL 由 config.js 的 PG_SSL 控制（PG_SSL=true 才启用，外部托管 PG 时设置）。
psql_check() { PGPASSWORD="$PG_PASSWORD" PGSSLMODE=prefer psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$1" -c 'SELECT 1' >/dev/null 2>&1; }

if [ "$EXTERNAL_PG" = "1" ]; then
  # ---------- 外部托管 PG：跳过本地自举，等待连通 ----------
  echo "[BeModel] 使用外部 PostgreSQL：$PG_HOST:$PG_PORT（跳过容器内 PG 自举）"
  READY=0
  for i in $(seq 1 30); do
    if psql_check "$PG_ADMIN_DB" || psql_check postgres; then READY=1; break; fi
    sleep 2
  done
  if [ "$READY" != "1" ]; then
    echo "[BeModel] 错误：无法连接外部 PostgreSQL $PG_HOST:$PG_PORT（检查 PG_* / PG_SSL / 网络）" >&2
    exit 1
  fi
  echo "[BeModel] 外部 PostgreSQL 已就绪"
else
  # ---------- 本地自装 PG ----------
  # 自动探测 PostgreSQL 二进制目录（兼容不同 PG 主版本）
  if [ -n "${PG_BIN:-}" ]; then
    : # 使用显式指定的路径
  else
    PG_BIN=$(dirname "$(find /usr/lib/postgresql -name pg_ctl -type f 2>/dev/null | head -1)")
    PG_BIN=${PG_BIN:-/usr/lib/postgresql/15/bin}
  fi

  # PG 数据目录为空时初始化并启动；否则直接启动
  if [ ! -s "$PG_DATA/PG_VERSION" ]; then
    echo "[BeModel] 初始化 PostgreSQL 数据目录：$PG_DATA"
    mkdir -p "$PG_DATA"
    chown -R postgres:postgres "$PG_DATA"
    su postgres -c "$PG_BIN/initdb -D $PG_DATA -U $PG_USER --auth-local=trust --auth-host=scram-sha-256"
    echo "host all all 127.0.0.1/32 trust" >> "$PG_DATA/pg_hba.conf"
    echo "local all all trust" >> "$PG_DATA/pg_hba.conf"
  fi

  su postgres -c "$PG_BIN/pg_ctl -D $PG_DATA -o '-c listen_addresses=127.0.0.1 -p $PG_PORT' -l /tmp/pg.log -w start"

  # 设置超级用户密码（走本地 socket trust）
  su postgres -c "$PG_BIN/psql -U $PG_USER -d postgres -c \"ALTER USER $PG_USER WITH PASSWORD '$PG_PASSWORD';\"" || echo "[BeModel] 警告：设置 PG 密码失败（应用可能无法连接）"

  for i in $(seq 1 30); do
    if su postgres -c "$PG_BIN/pg_isready -h 127.0.0.1 -p $PG_PORT -U $PG_USER" >/dev/null 2>&1; then
      echo "[BeModel] PostgreSQL 已就绪"
      break
    fi
    sleep 1
  done
fi

# ---------- 应用密钥 ----------
# 优先使用环境变量（外部 PG / 平台 Secrets 场景）；
# 本地模式缺失时生成并持久化到 PG 数据卷（随卷存续）；外部模式缺失则拒绝启动（容器内卷会丢）。
for KEY_NAME in JWT_SECRET APP_SECRET_KEY; do
  if [ -n "${!KEY_NAME:-}" ]; then
    echo "[BeModel] 使用环境变量提供的 $KEY_NAME"
    continue
  fi
  if [ "$EXTERNAL_PG" = "1" ]; then
    echo "[BeModel] 错误：外部 PG 模式需通过环境变量提供 $KEY_NAME（不能依赖容器内数据卷）" >&2
    exit 1
  fi
  SECRET_DIR="$PG_DATA/app-secrets"
  mkdir -p "$SECRET_DIR"
  chown -R postgres:postgres "$SECRET_DIR" 2>/dev/null || true
  chmod 777 "$SECRET_DIR" 2>/dev/null || true
  FILE="$SECRET_DIR/$KEY_NAME"
  if [ ! -s "$FILE" ]; then
    head -c 32 /dev/urandom | base64 | tr -d '=+/' | head -c 40 > "$FILE"
    echo "[BeModel] 已生成 $KEY_NAME（持久化于 $FILE）"
  fi
  export "$KEY_NAME=$(cat "$FILE")"
done

# ---------- 建库由后端 ensureDatabases 处理（平台库 + 各业务库） ----------

# ---------- 本地向量化服务（OpenAI 兼容 /v1/embeddings） ----------
if [ -f /app/embed/server.mjs ]; then
  echo "[BeModel] 启动本地向量服务（bge-small-zh-v1.5）…"
  (cd /app/embed && nohup node server.mjs > /tmp/embed.log 2>&1 &)
  for i in $(seq 1 60); do
    if curl -sf http://127.0.0.1:11435/health >/dev/null 2>&1; then
      echo "[BeModel] 向量服务已就绪"
      break
    fi
    sleep 1
  done
  export EMBEDDING_BASE_URL=${EMBEDDING_BASE_URL:-http://127.0.0.1:11435/v1}
  export EMBEDDING_MODEL=${EMBEDDING_MODEL:-bge-small-zh-v1.5}
  export EMBEDDING_TIMEOUT_MS=${EMBEDDING_TIMEOUT_MS:-20000}
fi

# ---------- 启动后端 ----------
echo "[BeModel] 启动后端服务…"
cd /app/server
exec node src/index.js
