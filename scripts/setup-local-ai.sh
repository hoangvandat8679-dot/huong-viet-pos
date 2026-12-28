#!/usr/bin/env bash
set -euo pipefail

# Hương Việt POS — Local AI Translation Daemon Setup & Lifecycle Manager
# Model:  tencent/Hy-MT2-1.8B-GGUF (Hy-MT2-1.8B-Q4_K_M.gguf, ~1,081 MB, Apache-2.0)
# Server: llama.cpp llama-server (MIT, OpenAI-compatible loopback API)
# Runtime Guarantee: 100% local loopback (127.0.0.1), ZERO external cloud translation calls.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

AI_DIR="${HV_LOCAL_AI_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/huong-viet-local-ai}"
MODEL_FILE="${HV_LOCAL_AI_MODEL_FILE:-Hy-MT2-1.8B-Q4_K_M.gguf}"
MODEL_URL="${HV_LOCAL_AI_MODEL_URL:-https://huggingface.co/tencent/Hy-MT2-1.8B-GGUF/resolve/main/${MODEL_FILE}}"
LLAMA_REPO_URL="${HV_LLAMA_CPP_REPO:-https://github.com/ggml-org/llama.cpp.git}"

HOST="${HV_LOCAL_AI_HOST:-127.0.0.1}"
PORT="${HV_LOCAL_AI_PORT:-8090}"
CTX_SIZE="${HV_LOCAL_AI_CTX:-2048}"
PARALLEL="${HV_LOCAL_AI_PARALLEL:-2}"
NGL="${HV_LOCAL_AI_NGL:-0}"

MODEL_DIR="$AI_DIR/models"
BIN_DIR="$AI_DIR/bin"
SRC_DIR="$AI_DIR/src/llama.cpp"
MODEL_PATH="$MODEL_DIR/$MODEL_FILE"
PID_FILE="$AI_DIR/llama-server.pid"
LOG_FILE="$AI_DIR/llama-server.log"

print_help() {
  cat <<EOF
Hương Việt POS — Local AI Translation Agent Manager

Usage:
  $(basename "$0") [install|setup|start|stop|status|help]

Subcommands:
  install, setup   Build/locate llama-server and download Hy-MT2-1.8B-Q4_K_M.gguf (~1.08 GB)
  start            Start llama-server strictly bound to loopback (127.0.0.1:${PORT})
  stop             Stop the running local llama-server daemon
  status           Show daemon PID and check /health endpoint on loopback
  help, --help     Show this help message

Environment Variables:
  HV_LOCAL_AI_DIR      Storage directory (default: \${XDG_DATA_HOME:-\$HOME/.local/share}/huong-viet-local-ai)
  HV_LOCAL_AI_HOST     Loopback bind host (allowed: 127.0.0.1, ::1, localhost; default: 127.0.0.1)
  HV_LOCAL_AI_PORT     Loopback bind port (1024-65535; default: 8090)
  HV_LOCAL_AI_URL      Server URL consumed by POS backend (default: http://127.0.0.1:8090)
  HV_LOCAL_AI_MODEL    Model identifier sent in API requests (default: tencent/Hy-MT2-1.8B-GGUF)
  HV_LOCAL_AI_CTX      Context window size (default: 2048)
  HV_LOCAL_AI_THREADS  CPU threads (default: auto-detected nproc)
  HV_LOCAL_AI_PARALLEL Parallel slots (default: 2)
  HV_LOCAL_AI_NGL      GPU offload layers (default: 0 for CPU-only)

Licenses & Privacy:
  - Model:  tencent/Hy-MT2-1.8B-GGUF (Apache-2.0 License)
  - Engine: ggml-org/llama.cpp llama-server (MIT License)
  - Runtime translation runs 100% locally on loopback with zero external cloud calls.
EOF
}

warn_if_inside_repo() {
  local resolved_ai
  resolved_ai="$(mkdir -p "$AI_DIR" && cd "$AI_DIR" && pwd)"
  case "$resolved_ai" in
    "$REPO_ROOT"|"$REPO_ROOT"/*)
      echo "[WARN] HV_LOCAL_AI_DIR ($resolved_ai) is inside the git repository ($REPO_ROOT) and is NOT gitignored." >&2
      echo "[WARN] Prefer leaving HV_LOCAL_AI_DIR at the default outside-repo path to keep git status clean." >&2
      ;;
  esac
}

validate_loopback_host_and_port() {
  case "$HOST" in
    127.0.0.1|localhost|::1)
      ;;
    *)
      echo "[ERROR] Refusing to bind llama-server to non-loopback host '$HOST'." >&2
      echo "[ERROR] Only strictly local loopback hosts (127.0.0.1, ::1, localhost) are permitted." >&2
      exit 1
      ;;
  esac

  if ! [[ "$PORT" =~ ^[1-9][0-9]{0,4}$ ]] || (( 10#$PORT < 1024 || 10#$PORT > 65535 )); then
    echo "[ERROR] Invalid HV_LOCAL_AI_PORT '$PORT'. Must be an integer between 1024 and 65535." >&2
    exit 1
  fi
}

format_health_url() {
  if [[ "$HOST" == "::1" ]]; then
    echo "http://[::1]:${PORT}/health"
  else
    echo "http://${HOST}:${PORT}/health"
  fi
}

detect_threads() {
  if [[ -n "${HV_LOCAL_AI_THREADS:-}" ]]; then
    echo "$HV_LOCAL_AI_THREADS"
  elif command -v nproc >/dev/null 2>&1; then
    nproc
  elif command -v sysctl >/dev/null 2>&1; then
    sysctl -n hw.ncpu 2>/dev/null || echo 4
  else
    echo 4
  fi
}

find_llama_server() {
  if [[ -x "$BIN_DIR/llama-server" ]]; then
    echo "$BIN_DIR/llama-server"
    return 0
  fi
  if command -v llama-server >/dev/null 2>&1; then
    command -v llama-server
    return 0
  fi
  return 1
}

install_llama_server() {
  if existing="$(find_llama_server)"; then
    echo "[OK] Found llama-server: $existing"
    return 0
  fi

  for tool in git cmake; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      echo "[ERROR] Required build tool '$tool' not found. Please install git, cmake, and a C++ compiler (g++/clang++)." >&2
      exit 1
    fi
  done

  mkdir -p "$(dirname "$SRC_DIR")" "$BIN_DIR"
  if [[ ! -d "$SRC_DIR/.git" ]]; then
    echo "[INFO] Cloning llama.cpp (MIT) into $SRC_DIR ..."
    git clone --depth 1 "$LLAMA_REPO_URL" "$SRC_DIR"
  else
    echo "[INFO] Updating existing llama.cpp checkout in $SRC_DIR ..."
    git -C "$SRC_DIR" pull --ff-only || true
  fi

  local jobs
  jobs="$(detect_threads)"
  echo "[INFO] Building llama-server with cmake (-j${jobs}) ..."
  cmake -S "$SRC_DIR" -B "$SRC_DIR/build" -DBUILD_SHARED_LIBS=OFF -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF
  cmake --build "$SRC_DIR/build" --target llama-server -j "$jobs"

  local built_bin=""
  if [[ -x "$SRC_DIR/build/bin/llama-server" ]]; then
    built_bin="$SRC_DIR/build/bin/llama-server"
  elif [[ -x "$SRC_DIR/build/llama-server" ]]; then
    built_bin="$SRC_DIR/build/llama-server"
  fi

  if [[ -z "$built_bin" ]]; then
    echo "[ERROR] Build completed but llama-server binary was not found under $SRC_DIR/build." >&2
    exit 1
  fi

  cp "$built_bin" "$BIN_DIR/llama-server"
  chmod +x "$BIN_DIR/llama-server"
  echo "[OK] Installed llama-server to $BIN_DIR/llama-server"
}

download_model() {
  mkdir -p "$MODEL_DIR"
  if [[ -s "$MODEL_PATH" ]]; then
    echo "[OK] Model already present: $MODEL_PATH"
    return 0
  fi

  if ! command -v curl >/dev/null 2>&1; then
    echo "[ERROR] 'curl' is required to download the GGUF model." >&2
    exit 1
  fi

  local part_file="${MODEL_PATH}.part"
  echo "[INFO] Downloading ${MODEL_FILE} (Apache-2.0) from Hugging Face..."
  echo "[INFO] URL: ${MODEL_URL}"
  curl -fL --retry 3 --continue-at - -o "$part_file" "$MODEL_URL"
  mv -f "$part_file" "$MODEL_PATH"
  echo "[OK] Model saved atomically to $MODEL_PATH"
}

cmd_install() {
  warn_if_inside_repo
  install_llama_server
  download_model
  echo ""
  echo "[DONE] Local AI translation components installed under: $AI_DIR"
  echo "       Run '$(basename "$0") start' to launch the loopback translation daemon."
}

cmd_start() {
  validate_loopback_host_and_port
  warn_if_inside_repo
  mkdir -p "$AI_DIR"

  if [[ -f "$PID_FILE" ]]; then
    local old_pid
    old_pid="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [[ -n "$old_pid" ]] && kill -0 "$old_pid" 2>/dev/null; then
      echo "[OK] llama-server is already running (PID $old_pid) on ${HOST}:${PORT}"
      return 0
    fi
    rm -f "$PID_FILE"
  fi

  local bin_path
  if ! bin_path="$(find_llama_server)"; then
    echo "[ERROR] llama-server not found. Run '$(basename "$0") install' first." >&2
    exit 1
  fi

  if [[ ! -s "$MODEL_PATH" ]]; then
    echo "[ERROR] Model file not found at $MODEL_PATH. Run '$(basename "$0") install' first." >&2
    exit 1
  fi

  local threads
  threads="$(detect_threads)"

  echo "[INFO] Starting llama-server on loopback ${HOST}:${PORT} (threads=${threads}, ctx=${CTX_SIZE}) ..."
  nohup "$bin_path" \
    --model "$MODEL_PATH" \
    --host "$HOST" \
    --port "$PORT" \
    --ctx-size "$CTX_SIZE" \
    --threads "$threads" \
    --parallel "$PARALLEL" \
    --n-gpu-layers "$NGL" \
    --no-webui \
    >>"$LOG_FILE" 2>&1 &

  local new_pid=$!
  echo "$new_pid" > "$PID_FILE"

  local health_url
  health_url="$(format_health_url)"
  echo "[INFO] Waiting for health check at ${health_url} ..."

  local attempts=0
  while (( attempts < 30 )); do
    if ! kill -0 "$new_pid" 2>/dev/null; then
      echo "[ERROR] llama-server exited prematurely. Check log: $LOG_FILE" >&2
      rm -f "$PID_FILE"
      exit 1
    fi
    if command -v curl >/dev/null 2>&1 && curl -sf --max-time 2 "$health_url" >/dev/null 2>&1; then
      echo "[OK] Local AI translation daemon ready (PID $new_pid) -> ${health_url}"
      return 0
    fi
    attempts=$((attempts + 1))
    sleep 1
  done

  echo "[WARN] Daemon started (PID $new_pid) but /health did not respond within 30s yet. Check log: $LOG_FILE" >&2
}

cmd_stop() {
  if [[ ! -f "$PID_FILE" ]]; then
    echo "[INFO] No PID file found at $PID_FILE (daemon not running)."
    return 0
  fi

  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [[ -z "$pid" ]] || ! kill -0 "$pid" 2>/dev/null; then
    echo "[INFO] Stale PID file removed (process $pid not running)."
    rm -f "$PID_FILE"
    return 0
  fi

  echo "[INFO] Stopping llama-server (PID $pid) ..."
  kill "$pid" 2>/dev/null || true
  local waited=0
  while kill -0 "$pid" 2>/dev/null && (( waited < 10 )); do
    sleep 0.5
    waited=$((waited + 1))
  done
  if kill -0 "$pid" 2>/dev/null; then
    kill -9 "$pid" 2>/dev/null || true
  fi
  rm -f "$PID_FILE"
  echo "[OK] llama-server stopped."
}

cmd_status() {
  validate_loopback_host_and_port
  local health_url
  health_url="$(format_health_url)"

  local running=0
  local pid=""
  if [[ -f "$PID_FILE" ]]; then
    pid="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      running=1
    fi
  fi

  echo "AI Directory : $AI_DIR"
  echo "Model Path   : $MODEL_PATH ($( [[ -s "$MODEL_PATH" ]] && echo "present" || echo "missing" ))"
  echo "Endpoint     : $health_url"

  if (( running == 1 )); then
    echo "Process      : running (PID $pid)"
  else
    echo "Process      : stopped"
  fi

  if command -v curl >/dev/null 2>&1 && curl -sf --max-time 2 "$health_url" >/dev/null 2>&1; then
    echo "Health Check : OK (reachable)"
    return 0
  else
    echo "Health Check : offline (POS will automatically use Tier 1 pack + Tier 3 local culinary lexicon)"
    return 0
  fi
}

main() {
  local cmd="${1:-install}"
  case "$cmd" in
    install|--install|setup|download)
      cmd_install
      ;;
    start)
      cmd_start
      ;;
    stop)
      cmd_stop
      ;;
    status)
      cmd_status
      ;;
    help|--help|-h)
      print_help
      ;;
    *)
      echo "[ERROR] Unknown subcommand: $cmd" >&2
      print_help >&2
      exit 1
      ;;
  esac
}

main "$@"
