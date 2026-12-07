#!/usr/bin/env bash
set -euo pipefail

# InstallSamantha.sh
#
# Global, uninstallable Linux installer for a Samantha source checkout.
#
# Install global:
#   - npm install --ignore-scripts
#   - npm run build
#   - create $SAMANTHA_INSTALL_ROOT/bin/Samantha shim calling this checkout
#   - add that bin directory to USER PATH for login shells
#
# Uninstall:
#   - remove the shim and PATH entry
#   - remove empty installer directories
#
# It does NOT publish to npm, does NOT copy or delete .samantha,
# does NOT delete credentials, sessions, profiles, or SAMANTHA_CODING_AGENT_DIR.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$SCRIPT_DIR"

if [[ -n "${SAMANTHA_INSTALL_ROOT:-}" ]]; then
	INSTALL_ROOT="$SAMANTHA_INSTALL_ROOT"
else
	INSTALL_ROOT="${XDG_DATA_HOME:-$HOME/.local/share}/Samantha"
fi

BIN_DIR="${SAMANTHA_GLOBAL_BIN_DIR:-$INSTALL_ROOT/bin}"
SHIM="$BIN_DIR/Samantha"

if [[ -n "${SAMANTHA_PROFILE:-}" ]]; then
	PROFILE="$SAMANTHA_PROFILE"
else
	PROFILE="$HOME/.profile"
fi

pause() {
	read -r -p "Press Enter to continue..." _ || true
}

add_path_to_profile() {
	if [[ ":${PATH}:" == *":$BIN_DIR:"* ]]; then
		echo "\"$BIN_DIR\" already in PATH."
		return
	fi

	local quoted_bin_dir
	printf -v quoted_bin_dir '%q' "$BIN_DIR"
	local path_line="export PATH=$quoted_bin_dir:\$PATH"

	if [[ -f "$PROFILE" ]] && grep -Fqx "$path_line" "$PROFILE"; then
		echo "\"$BIN_DIR\" already in PATH in $PROFILE."
		return
	fi

	mkdir -p "$(dirname "$PROFILE")"
	touch "$PROFILE"
	printf '\n%s\n' "$path_line" >> "$PROFILE"
	echo "Added \"$BIN_DIR\" to PATH in $PROFILE."
}

remove_path_from_profile() {
	if [[ ! -f "$PROFILE" ]]; then
		return
	fi

	local quoted_bin_dir
	printf -v quoted_bin_dir '%q' "$BIN_DIR"
	local path_line="export PATH=$quoted_bin_dir:\$PATH"

	local tmp
	tmp="$(mktemp)"
	if grep -Fvx "$path_line" "$PROFILE" > "$tmp"; then
		:
	fi
	mv "$tmp" "$PROFILE"
}

install_global() {
	echo
	echo "Installing dependencies without lifecycle scripts..."
	npm install --ignore-scripts --prefix "$REPO_DIR"

	echo
	echo "Building Samantha..."
	npm run build --prefix "$REPO_DIR"

	mkdir -p "$BIN_DIR"

	{
		printf '%s\n' '#!/usr/bin/env bash' 'set -euo pipefail'
		printf 'exec %q "$@"\n' "$SCRIPT_DIR/Samantha.sh"
	} > "$SHIM"
	chmod +x "$SHIM"
	chmod +x "$SCRIPT_DIR/Samantha.sh"

	add_path_to_profile

	echo
	echo "Installed global \`Samantha\`."
	echo "Open a NEW terminal and run: Samantha"
	echo "Config is portable: checkout .samantha or SAMANTHA_CODING_AGENT_DIR."
	echo "Uninstall later with this script, option 2."
}

uninstall_global() {
	echo
	echo "Removing global shim..."
	rm -f "$SHIM"
	remove_path_from_profile

	echo "Removing PATH entry..."

	rmdir "$BIN_DIR" 2>/dev/null || true
	rmdir "$INSTALL_ROOT" 2>/dev/null || true

	echo
	echo "Uninstalled global \`Samantha\`."
	echo "Did NOT delete source, .samantha, credentials, sessions, profiles, or SAMANTHA_CODING_AGENT_DIR."
}

menu() {
	while true; do
		clear || true
		echo "============================================"
		echo " Samantha global Linux installer"
		echo "============================================"
		echo
		echo " Source checkout: $SCRIPT_DIR"
		echo " Global shim:     $SHIM"
		echo " Config:          checkout .samantha, or SAMANTHA_CODING_AGENT_DIR"
		echo
		echo " 1) Install global"
		echo " 2) Uninstall / remove"
		echo " 3) Cancel"
		echo
		local choice=""
		read -r -p "Choose 1, 2, or 3: " choice || true
		case "$choice" in
			1)
				install_global
				pause
				exit 0
				;;
			2)
				uninstall_global
				pause
				exit 0
				;;
			3)
				echo "Canceled."
				exit 0
				;;
			*) ;;
		esac
	done
}

menu
