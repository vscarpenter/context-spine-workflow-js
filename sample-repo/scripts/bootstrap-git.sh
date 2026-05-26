#!/usr/bin/env bash
set -euo pipefail

if [ ! -f package-lock.json ]; then
  echo "package-lock.json not found. Running npm install first."
  npm install
fi

git init
# Keep this sample self-contained even if global Git identity is not configured.
git config user.email "sample@example.com"
git config user.name "Context Spine Sample"
git add .
if git diff --cached --quiet; then
  echo "No baseline changes to commit. Git repo is already initialized."
else
  git commit -m "Initial sample repo"
fi

echo "Sample repo baseline is ready."
