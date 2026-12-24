#!/bin/sh
# Runs one of the run's servers under launchd (see start_server in up.sh): records its pid, which is also its process
# group, then becomes the server with only the run's env, in the directory it starts from.
# Usage: serve.sh <name> <dir> <command...>
set -eu
. "$(dirname "$0")/lib.sh"
name=$1
dir=$2
shift 2
echo $$ >"$RUN_DIR/$name.pid"
cd "$dir"
clean "$@"
