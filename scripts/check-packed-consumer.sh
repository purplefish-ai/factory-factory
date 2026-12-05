#!/usr/bin/env bash
# Both phases use the same package spec and consumer directory after setup-node switches PATH.
set -euo pipefail
root="$PWD"
archive=("$root"/npm-package/factory-factory-*.tgz)
[[ ${#archive[@]} == 1 && -f "${archive[0]}" ]]
# Install by registry spec, as `npx factory-factory@<version>` does: npm honours the
# package's npm-shrinkwrap.json only for registry installs (see packed-registry.mjs).
spec="factory-factory@$(node -p 'require("./package.json").version')"
consumer="$RUNNER_TEMP/factory-factory-consumer"
mkdir -p "$consumer"
cd "$consumer"
printf '%s' "$spec" > package-spec.txt
# Keep the native npm package spec and cache path identical across Git Bash and Node versions.
if [[ ${RUNNER_OS:-} == Windows ]]; then
  root=$(cygpath -am "$root")
  archive[0]=$(cygpath -am "${archive[0]}")
  consumer=$(cygpath -am "$consumer")
fi
node --version
npm --version
node "$root/scripts/packed-registry.mjs" "${archive[0]}" \
  npm exec --yes --cache "$consumer/npm-cache" --package "$spec" -- \
  node "$root/scripts/check-packed-serve.mjs" "$consumer/npm-cache" "$1"
node "$root/scripts/check-installed-graph.mjs" "$(cat installed-package.txt)"
node "$root/scripts/check-installed-native-runtime.mjs" "$(cat installed-package.txt)"
node "$root/scripts/check-installed-runtime-versions.mjs" "$(cat installed-package.txt)"
