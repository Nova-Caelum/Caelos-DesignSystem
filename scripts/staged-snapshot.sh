#!/bin/sh
# Runs a command in a copy of the staged files, so that unstaged work in the checkout cannot change the result.
# .commit-checks uses it: sh scripts/staged-snapshot.sh <command...>
set -eu
CAELOS_CATALOG_GIT_ROOT=$(pwd)
export CAELOS_CATALOG_GIT_ROOT NODE_PATH="$CAELOS_CATALOG_GIT_ROOT/node_modules"
snapshot=$(mktemp -d)
trap 'rm -rf "$snapshot"' EXIT
GIT_INDEX_FILE="${COMMIT_CHECKS_INDEX:-$(git rev-parse --path-format=absolute --git-path index)}" git checkout-index --all --prefix="$snapshot/"
# After a commit in a large fixture, git repacks in the background. It then writes new files into .git
# while the test deletes the folder, and the delete fails with ENOTEMPTY.
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=maintenance.auto GIT_CONFIG_VALUE_0=false
cd "$snapshot"
"$@"
