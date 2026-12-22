#!/usr/bin/env bash
# 验证 orbit-fn-runtime Pod 的 NetworkPolicy 是否真正生效（K3s / kube-router）。
# 用法：
#   NAMESPACE=lec-orbit-production bash server/k8s/verify-network-policy.sh
# 可选环境变量：
#   ALLOWED_TARGETS="host:port ..."  应可连通的目标（默认 lec-orbit-server:8080）
#   BLOCKED_TARGETS="host:port ..."  必须被内核级拦截的目标（可按生产实际 PG / Redis / Nakama 地址覆盖）
#   PROBE_KIND=auto|deno|node|curl  Pod 内探测工具（默认自动探测）
#   DENO_BIN=deno                    Pod 内用于 TCP 探测的可执行文件
set -euo pipefail

NS="${NAMESPACE:-lec-orbit-production}"
PROBE_KIND="${PROBE_KIND:-auto}"
DENO_BIN="${DENO_BIN:-deno}"
ALLOWED_TARGETS="${ALLOWED_TARGETS:-lec-orbit-server.lec-orbit-production.svc.cluster.local:8080}"
BLOCKED_TARGETS="${BLOCKED_TARGETS:-169.254.169.254:80 192.168.57.10:30500 redis.lec-orbit-production.svc.cluster.local:6379 postgres.lec-orbit-production.svc.cluster.local:5432 nakama.lec-orbit-production.svc.cluster.local:7350}"

POD="$(kubectl -n "$NS" get pod -l app=orbit-fn-runtime -o jsonpath='{.items[0].metadata.name}')"
if [ -z "$POD" ]; then
  echo "未找到命名空间 $NS 下的 orbit-fn-runtime Pod" >&2
  exit 2
fi

echo "Pod: $POD"
kubectl -n "$NS" get networkpolicy orbit-fn-runtime-isolation -o name

if [ "$PROBE_KIND" = "auto" ]; then
  PROBE_KIND="$(kubectl -n "$NS" exec "$POD" -- sh -c 'if command -v deno >/dev/null 2>&1; then echo deno; elif command -v node >/dev/null 2>&1; then echo node; elif command -v curl >/dev/null 2>&1; then echo curl; else echo none; fi' 2>/dev/null || echo none)"
fi
echo "Pod 内探测工具：$PROBE_KIND"
if [ "$PROBE_KIND" = "none" ]; then
  echo "Pod 内未找到 deno/node/curl；可设置 PROBE_KIND 或使用含探测工具的同标签临时 Pod" >&2
  exit 2
fi

probe_tcp() {
  local host="$1"
  local port="$2"
  local output status
  set +e
  if [ "$PROBE_KIND" = "deno" ]; then
    local script
    script="const host='${host}'; const port=${port}; const timer=setTimeout(() => { console.log('BLOCKED timeout'); Deno.exit(0); }, 3000); try { const conn = await Deno.connect({ hostname: host, port }); clearTimeout(timer); conn.close(); console.log('OPEN'); Deno.exit(2); } catch (err) { clearTimeout(timer); console.log('BLOCKED ' + (err instanceof Error ? err.message : String(err))); Deno.exit(0); }"
    output="$(kubectl -n "$NS" exec "$POD" -- "$DENO_BIN" eval --allow-net "$script" 2>&1)"
    status=$?
  elif [ "$PROBE_KIND" = "node" ]; then
    local script
    script="const net=require('net');const t=setTimeout(()=>{console.log('BLOCKED timeout');process.exit(0)},3000);const s=net.connect({host:'${host}',port:${port}});s.on('connect',()=>{clearTimeout(t);console.log('OPEN');s.destroy();process.exit(2)});s.on('error',(err)=>{clearTimeout(t);console.log('BLOCKED '+err.code);process.exit(0)});"
    output="$(kubectl -n "$NS" exec "$POD" -- node -e "$script" 2>&1)"
    status=$?
  elif [ "$PROBE_KIND" = "curl" ]; then
    output="$(kubectl -n "$NS" exec "$POD" -- curl -sv --noproxy '*' --connect-timeout 3 --max-time 2 -o /dev/null "http://${host}:${port}/" 2>&1)"
    status=$?
    if printf '%s' "$output" | grep -q 'Connected to'; then
      echo "OPEN"
      set -e
      return 2
    fi
    echo "BLOCKED $(printf '%s\n' "$output" | tail -n 1)"
    set -e
    return 0
  else
    echo "BLOCKED unsupported probe kind: $PROBE_KIND"
    set -e
    return 1
  fi
  set -e
  printf '%s\n' "$output" | tail -n 1
  if [ "$status" -eq 2 ] && printf '%s' "$output" | grep -q '^OPEN$'; then
    return 2
  fi
  if [ "$status" -eq 0 ] && printf '%s' "$output" | grep -q '^BLOCKED'; then
    return 0
  fi
  return 1
}

failures=0
check_target() {
  local expectation="$1"
  local target="$2"
  local host="${target%:*}"
  local port="${target##*:}"
  if ! printf '%s' "$host" | grep -Eq '^[A-Za-z0-9._-]+$' || ! printf '%s' "$port" | grep -Eq '^[0-9]+$'; then
    echo "  [error] 非法目标格式：$target（应为 host:port）" >&2
    failures=$((failures + 1))
    return
  fi
  set +e
  local line
  line="$(probe_tcp "$host" "$port")"
  local status=$?
  set -e
  if [ "$expectation" = "open" ]; then
    if [ "$status" -eq 2 ]; then
      echo "  [ok] $target 可连通（符合放行规则）"
    else
      echo "  [fail] $target 应可连通但被拦截/不可达：${line}" >&2
      failures=$((failures + 1))
    fi
    return
  fi
  if [ "$status" -eq 0 ]; then
    echo "  [ok] $target 已被拦截（${line}）"
  else
    echo "  [fail] $target 未被拦截：${line}" >&2
    failures=$((failures + 1))
  fi
}

echo "允许的出口目标："
for target in $ALLOWED_TARGETS; do
  check_target open "$target"
done

echo "必须拦截的出口目标："
for target in $BLOCKED_TARGETS; do
  check_target blocked "$target"
done

if [ "$failures" -gt 0 ]; then
  echo "NetworkPolicy 校验失败：$failures 项不符合预期" >&2
  exit 1
fi
echo "NetworkPolicy 校验通过：放行与拦截目标均符合预期"
