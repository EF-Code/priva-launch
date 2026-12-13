#!/usr/bin/env bash
set -euo pipefail
# Vercel file deployments can omit Git submodules.
revision=20e131120cfa786c19014d1ff96b60016783e995
runtime=vendor/zk-tele-runtime
if [[ ! -e "$runtime/package.json" ]]; then
  git init -q "$runtime"
  git -C "$runtime" fetch --depth=1 https://github.com/EF-Code/zk-tele-auth.git "$revision"
  git -C "$runtime" checkout -q --detach "$revision"
fi
test "$(git -C "$runtime" rev-parse HEAD)" = "$revision"
npm --prefix "$runtime" ci --include=dev
