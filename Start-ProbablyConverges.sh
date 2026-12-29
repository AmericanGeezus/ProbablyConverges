#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

fail() { echo "$*" >&2; exit 1; }
port=8766
browser=(--open-browser)
install_only=false
with_ccx=false
while (($#)); do
    case "$1" in
        --port)
            port=${2:-}
            [[ $port =~ ^[1-9][0-9]{0,4}$ ]] && ((port <= 65535)) || fail "Expected a port from 1 to 65535."
            shift ;;
        --no-browser) browser=() ;;
        --install-only) install_only=true ;;
        --with-calculix) with_ccx=true ;;
        -h|--help)
            echo "Usage: bash Start-ProbablyConverges.sh [--port PORT] [--no-browser] [--install-only] [--with-calculix]"
            echo "--with-calculix installs calculix-ccx via apt if no solver is configured."
            exit 0 ;;
        *) fail "Unknown option $1. Use --help for usage." ;;
    esac
    shift
done

python=${PYTHON:-python3}
"$python" -c 'import sys; sys.exit(sys.version_info < (3, 12))' ||
    fail "Install Python 3.12+ or set PYTHON to its executable."

url="http://127.0.0.1:$port"
if ! $install_only; then
    # Avoid changing dependencies under a live server.
    state=$("$python" - "$url" <<'PY'
import json, sys, urllib.request
client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
try:
    with client.open(sys.argv[1] + "/api/lifecycle", timeout=3) as response:
        app = json.load(response)
    if app.get("application") == "ProbablyConverges" and app.get("state") == "running":
        print("running")
except urllib.error.URLError as error:
    if isinstance(error.reason, ConnectionRefusedError):
        print("free")
except (ValueError, AttributeError, OSError):
    pass
PY
    )
    if [[ $state == running ]]; then
        echo "ProbablyConverges is already running at $url"
        if $with_ccx; then fail "Stop the server before installing CalculiX."; fi
        if ((${#browser[@]})); then "$python" -m webbrowser -t "$url"; fi
        exit 0
    fi
    [[ $state == free ]] || fail "Cannot use $url. Check the running service or specify another --port."
fi

if [[ ! -x .venv/bin/python ]]; then
    [[ ! -e .venv/Scripts/python.exe ]] || fail "This checkout has a Windows .venv. Use a separate Linux checkout."
    "$python" -m venv .venv || fail "Could not create .venv. On Debian/Ubuntu install python3-venv."
fi
python=.venv/bin/python
"$python" -c 'import sys; sys.exit(sys.version_info < (3, 12))' ||
    fail "Recreate .venv with Python 3.12+."
if ! cmp -s requirements.txt .venv/installed-requirements.txt; then
    "$python" -m pip install -r requirements.txt
    cp requirements.txt .venv/installed-requirements.txt
fi
"$python" -c 'import gmsh, skfem, fastapi, reportlab, uvicorn' ||
    fail "Check the import error above. For missing libGLU.so.1 install libglu1-mesa on Debian/Ubuntu."

if [[ ! -f node_modules/three/build/three.module.js ]] ||
   ! cmp -s package-lock.json node_modules/.pc-installed-lock.json; then
    command -v npm >/dev/null && node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 22 ? 1 : 0)' ||
        fail "Install Node.js 22+ and npm."
    npm ci
    cp package-lock.json node_modules/.pc-installed-lock.json
fi

solver=$("$python" -c 'from pc.calculix import executable; print(executable() or "")')
if [[ -n ${PC_CCX:-} && ! -x $solver ]]; then fail "Check PC_CCX ($PC_CCX)."; fi
if $with_ccx && [[ -z $solver ]]; then
    command -v apt-get >/dev/null || fail "Install ccx with your package manager or set PC_CCX."
    elevate=()
    if ((EUID != 0)); then elevate=(sudo); fi
    "${elevate[@]}" apt-get install calculix-ccx
    solver=$(command -v ccx) || fail "ccx was not found after installation."
fi
if [[ -n $solver ]]; then
    echo "CalculiX: $solver"
else
    echo "Using scikit-fem. For optional CalculiX use --with-calculix on Debian/Ubuntu."
fi
if $install_only; then exit 0; fi
echo "ProbablyConverges: $url"
exec "$python" -m pc.serve --port "$port" "${browser[@]}"
