#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ -z "${SAMANTHA_CODING_AGENT_DIR:-}" ]]; then
	SAMANTHA_CODING_AGENT_DIR="$SCRIPT_DIR/.samantha"
	export SAMANTHA_CODING_AGENT_DIR
fi

mkdir -p "$SAMANTHA_CODING_AGENT_DIR"

export PI_SKIP_VERSION_CHECK=1

exec "$SCRIPT_DIR/pi-test.sh" \
	--no-skills \
	--skill "$SAMANTHA_CODING_AGENT_DIR/skills" \
	--no-extensions \
	--extension "$SAMANTHA_CODING_AGENT_DIR" \
	-e builtin:llama.cpp \
	-e builtin:codemode \
	-e builtin:tool-search \
	-e builtin:mcp \
	"$@"
