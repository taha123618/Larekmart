#!/usr/bin/env bash
# Installs Larekmart's versioned git hooks from .githooks/.
# Usage: pnpm hooks:install   (or: bash scripts/setup-git-hooks.sh)
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$script_dir/.." && pwd)"
cd "$root"

hooks_dir=".githooks"
if [ ! -d "$hooks_dir" ]; then
  echo "[setup-git-hooks] Missing $hooks_dir directory." >&2
  exit 1
fi

chmod +x "$hooks_dir"/*
git config core.hooksPath "$hooks_dir"

echo "[setup-git-hooks] Git hooks enabled (core.hooksPath=$hooks_dir)."
echo "[setup-git-hooks] Active hooks:"
for hook in "$hooks_dir"/*; do
  [ -f "$hook" ] && echo "  - $(basename "$hook")"
done
echo "[setup-git-hooks] Bypass in an emergency with: git commit --no-verify"
