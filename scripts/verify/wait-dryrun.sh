#!/usr/bin/env bash
# deploy.yml wait 步干跑：从工作流抽出 wait 步脚本原文，在 PATH 前面放 curl / sleep 桩脚本，
# 回放「重建中 → 旧实例 → 新实例」与「新实例一直不在线」两种序列，不用真实部署就能验证等待逻辑。
# 改完 deploy.yml 的 wait 步后先跑一遍再推送。
# 用法：bash scripts/verify/wait-dryrun.sh   （需要 python3 + pyyaml；产物写入被 gitignore 的 .tmp-verify/）
set -u
cd "$(dirname "$0")/../.." || exit 1
T=.tmp-verify/wait-dryrun
rm -rf "$T"; mkdir -p "$T/bin"
# Git Bash 里不一定有 python3 命令名：给个转发到 python 的垫片，脚本原文保持不动
command -v python3 >/dev/null 2>&1 || printf '#!/usr/bin/env bash\nexec python "$@"\n' > "$T/bin/python3"

python - <<'EOF'
import yaml
wf = yaml.safe_load(open('.github/workflows/deploy.yml', encoding='utf-8'))
step = [s for s in wf['jobs']['deploy']['steps'] if s.get('name') == 'Wait for build and verify live'][0]
body = step['run'].replace('${{ steps.owner.outputs.owner }}', 'o')
open('.tmp-verify/wait-dryrun/wait.sh', 'w', encoding='utf-8', newline='\n').write(body)
# 140 轮缩成 6 轮：验证「新实例一直不在线」的超时分支，不用等 70 分钟
open('.tmp-verify/wait-dryrun/wait-short.sh', 'w', encoding='utf-8', newline='\n').write(body.replace('seq 1 140', 'seq 1 6'))
print('已抽出 wait 步脚本：wait.sh（原样）/ wait-short.sh（仅把 140 轮缩成 6 轮，用于验证超时分支）')
EOF
[ -f "$T/wait.sh" ] || { echo "抽取失败（需要 python3 + pyyaml）"; exit 1; }

# 桩 curl：按 URL 返回回放序列；配置经环境变量 DRY_* 传入
cat > "$T/bin/curl" <<'EOF'
#!/usr/bin/env bash
url="${@: -1}"
n=$(cat "$DRY_I")
case "$url" in
  */status) n=$(( n + 1 )); echo "$n" > "$DRY_I"; echo "{\"Data\":{\"Status\":\"$([ "$n" -le 1 ] && echo CreatingBuildingImage || echo Running)\"}}"; exit 0;;
esac
case "$url" in
  *ms.show/) [ "$n" -ge "$DRY_ENTRY_FROM" ] && echo "<script src=\"/assets/$ENTRY\"></script>";;
  */api/health)
    prev=""
    for item in ${DRY_SEQ//,/ }; do prev=$item; [ "$n" -le "${item%%:*}" ] && break; done
    case "${prev#*:}" in
      html) echo "<html>404 Not Found</html>";;
      nobuild) echo '{"code":0,"msg":"ok","data":{"status":"up","llm":"configured"}}';;
      prev) echo "{\"code\":0,\"data\":{\"status\":\"up\",\"build\":\"$DRY_PREV\"}}";;
      cur) echo "{\"code\":0,\"data\":{\"status\":\"up\",\"build\":\"$GITHUB_SHA\"}}";;
    esac;;
esac
exit 0
EOF
cat > "$T/bin/sleep" <<'EOF'
#!/usr/bin/env bash
: # 干跑不等待
EOF
chmod +x "$T/bin/"* 2>/dev/null

export GITHUB_SHA=1111111111111111111111111111111111111111
export ENTRY=index-abc.js
export DRY_PREV=0000000000000000000000000000000000000000

# $1=标签 $2=脚本 $3=健康检查序列（轮次:返回值，按轮次取，超出取最后一项） $4=首页从第几轮起带入口脚本 $5=期望退出码
RESULT=0
run() {
  local label script seq entry_from want
  label="$1"; script="$2"; seq="$3"; entry_from="$4"; want="$5"
  local i="$T/i-$label"
  echo 0 > "$i"
  echo "--- $label ---"
  DRY_I="$i" DRY_SEQ="$seq" DRY_ENTRY_FROM="$entry_from" OWNER=o STUDIO=s PATH="$PWD/$T/bin:$PATH" \
    bash --noprofile --norc -eo pipefail "$script" > "$T/out-$label.log" 2>&1
  local code=$?
  echo "    => exit=$code（期望 $want） 轮次=$(cat "$i")"
  grep -v '^[[:space:]]*$' "$T/out-$label.log" | cut -c1-150 | head -8
  [ "$code" -eq "$want" ] || { echo "    !! 退出码不符合期望"; RESULT=1; }
}

# 回放序列：第 1 轮重建中（首页 404）；第 2 轮起旧实例在线（首页带入口脚本，health 无 build）；
# 第 3 轮 health 是上一次的 commit；第 4 轮起是本次 commit——正确行为是等到第 4 轮才成功
SEQ="1:html,2:nobuild,3:prev,4:cur"
run "重建→旧实例→新实例" "$T/wait.sh" "$SEQ" 2 0
# 新实例始终不来（health 一直是上一次的 commit）：必须走到超时并以失败退出
run "新实例一直不在线" "$T/wait-short.sh" "1:html,2:prev" 2 1
exit $RESULT
