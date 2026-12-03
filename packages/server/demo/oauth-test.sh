#!/usr/bin/env bash
# spec 12 的门禁 test:oauth：起本机真 Casdoor（compose.demo.yaml 的 casdoor、casdoor-db），跑 vitest 的 oauth 组。
# 不论成败（含 Ctrl-C），trap 都删掉本轮的容器、卷、网络和仓库外演示目录；删不干净就让门禁失败。
# 业务库和 test:pg 一样用 TEST_DATABASE_URL（本机先跑 scripts/pg-test-up.sh）。Casdoor 固定发布在
# 127.0.0.1:18081（iss 写死在 app.conf），所以同一台机器上同时只能跑一份。
set -euo pipefail
cd "$(dirname "$0")/../../.."
demo=packages/server/demo
dir=""

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n "$dir" ]] && ! node "$demo/casdoor.mjs" down "$dir"; then
    echo "test:oauth: cleanup failed; remove the compose project named in the line above by hand, then rerun casdoor.mjs down on the kept directory." >&2
    status=1
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

out=$(node "$demo/setup.mjs")
dir=${out#Demo files: }
if [[ "$out" != "Demo files: $dir" || ! -d "$dir" ]]; then
  dir=""
  echo "test:oauth: demo setup failed." >&2
  exit 1
fi
# 生成和启动的输出（只有路径和阶段）留在演示目录里，验收 16 的用例扫它有没有带出密钥。
if ! node "$demo/casdoor.mjs" setup "$dir" >"$dir/casdoor-setup.out" 2>&1 ||
  ! node "$demo/casdoor.mjs" up "$dir" >>"$dir/casdoor-setup.out" 2>&1; then
  cat "$dir/casdoor-setup.out" >&2
  exit 1
fi
DEMO_RUN_DIR="$dir" vitest run --project oauth --reporter=default --reporter=json \
  --outputFile.json=reports/vitest-oauth.json
