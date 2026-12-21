#!/usr/bin/env bash
# Sobe o coletor do Hubsoft (Python/Playwright) e o ISP (Next.js) no Linux Mint.
#
#   ./iniciar_sistema.sh            # coletor + ISP em produção (next build/start)
#   ./iniciar_sistema.sh --dev      # coletor + ISP em modo desenvolvimento
#   ./iniciar_sistema.sh --so-isp   # só o ISP (o coletor roda em outra máquina)
#   ./iniciar_sistema.sh --so-coletor
#
# Variáveis opcionais:
#   PORT=3000                 porta do ISP
#   HUBSOFT_JSON_PATH=...     JSON do coletor (padrão: raspagem_de_dados/ordens_servico_hubsoft.json)
#   PULAR_BUILD=1             não roda `npm run build` (usa o .next existente)
#
# Credenciais: o ISP lê .env do projeto (DATABASE_URL, NEXTAUTH_SECRET,
# NEXTAUTH_URL); o coletor lê raspagem_de_dados/.env (HUBSOFT_USER/HUBSOFT_PASS)
# ou reaproveita a sessão salva em raspagem_de_dados/sessao_hubsoft.
# Banco local: se o DATABASE_URL apontar para localhost:54329 e existir
# ~/.local/isp-logistica/banco, o script sobe o PostgreSQL embutido de lá
# (dados em ~/.local/isp-logistica/banco/data). Node: usa o do sistema/nvm ou
# o de ~/.local/isp-logistica/node.
# Logs: logs/banco.log, logs/coletor.log e logs/isp.log. Ctrl+C encerra tudo.

set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PASTA_COLETOR="$RAIZ/raspagem_de_dados"
VENV="$PASTA_COLETOR/.venv"
LOGS="$RAIZ/logs"
PORT="${PORT:-3000}"
LOCAL_ISP="$HOME/.local/isp-logistica"

MODO="prod"
SUBIR_COLETOR=1
SUBIR_ISP=1
for arg in "$@"; do
  case "$arg" in
    --dev) MODO="dev" ;;
    --so-isp) SUBIR_COLETOR=0 ;;
    --so-coletor) SUBIR_ISP=0 ;;
    -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
    *) echo "Opção desconhecida: $arg (use --help)"; exit 2 ;;
  esac
done

info() { printf '\033[1;34m[iniciar]\033[0m %s\n' "$*"; }
erro() { printf '\033[1;31m[iniciar]\033[0m %s\n' "$*" >&2; }

mkdir -p "$LOGS"
export HUBSOFT_JSON_PATH="${HUBSOFT_JSON_PATH:-$PASTA_COLETOR/ordens_servico_hubsoft.json}"

# ---------- Node ----------
preparar_node() {
  if ! command -v node >/dev/null 2>&1 && [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]; then
    # shellcheck disable=SC1091
    . "${NVM_DIR:-$HOME/.nvm}/nvm.sh"
    nvm use --silent default >/dev/null 2>&1 || nvm use --silent node >/dev/null 2>&1 || true
  fi
  if ! command -v node >/dev/null 2>&1 && [ -x "$LOCAL_ISP/node/bin/node" ]; then
    export PATH="$LOCAL_ISP/node/bin:$PATH"
  fi
  if ! command -v node >/dev/null 2>&1; then
    erro "Node.js não encontrado. Instale o Node 22 (ex.: nvm install 22) e rode de novo."
    exit 1
  fi
  local maior
  maior="$(node -p 'process.versions.node.split(".")[0]')"
  if [ "$maior" -lt 22 ]; then
    erro "Node $(node -v) é antigo: o sincronizador precisa do Node 22.3 ou mais novo."
    exit 1
  fi
  if [ ! -f "$RAIZ/.env" ] && [ -z "${DATABASE_URL:-}" ]; then
    erro "Falta o .env do ISP (DATABASE_URL, NEXTAUTH_SECRET, NEXTAUTH_URL)."
    exit 1
  fi
  if [ -f "$RAIZ/.env" ]; then
    set -a
    # shellcheck disable=SC1091
    . "$RAIZ/.env"
    set +a
  fi
  cd "$RAIZ"
  if [ ! -d node_modules ]; then
    info "Instalando dependências do ISP (npm ci)…"
    npm ci
  fi
  if [ "$MODO" = "prod" ] && [ "${PULAR_BUILD:-0}" != "1" ]; then
    info "Compilando o ISP (npm run build)…"
    npm run build
  fi
}

# ---------- Python ----------
preparar_python() {
  if ! command -v python3 >/dev/null 2>&1; then
    erro "python3 não encontrado (sudo apt install python3 python3-venv)."
    exit 1
  fi
  if [ ! -x "$VENV/bin/python" ]; then
    info "Criando o ambiente Python do coletor…"
    python3 -m venv "$VENV" || { erro "Instale o venv: sudo apt install python3-venv"; exit 1; }
  fi
  if ! "$VENV/bin/python" -c 'import playwright' >/dev/null 2>&1; then
    info "Instalando o Playwright no ambiente do coletor…"
    "$VENV/bin/pip" install --quiet --upgrade pip playwright
  fi
  # Baixa o Chromium do Playwright só se ainda não existir (idempotente).
  if ! ls "$HOME/.cache/ms-playwright"/chromium* >/dev/null 2>&1; then
    info "Baixando o Chromium do Playwright…"
    "$VENV/bin/python" -m playwright install chromium || \
      info "Não deu para baixar o Chromium; o coletor tentará o google-chrome/chromium do sistema."
  fi
}

porta_aberta() { (echo > "/dev/tcp/127.0.0.1/$1") >/dev/null 2>&1; }

# ---------- Banco local (PostgreSQL embutido) ----------
subir_banco() {
  case "${DATABASE_URL:-}" in
    *@localhost:54329/*|*@127.0.0.1:54329/*) ;;
    *) return 0 ;;  # banco remoto (ex.: Neon): nada a subir aqui
  esac
  if porta_aberta 54329; then
    info "Banco local já está no ar (porta 54329)."
    return 0
  fi
  if [ ! -f "$LOCAL_ISP/banco/start.mjs" ]; then
    erro "DATABASE_URL aponta para localhost:54329, mas não há banco em $LOCAL_ISP/banco."
    exit 1
  fi
  info "Subindo o banco local → $LOGS/banco.log"
  ( cd "$LOCAL_ISP/banco" && exec node start.mjs ) >>"$LOGS/banco.log" 2>&1 &
  PIDS+=("$!")
  for _ in $(seq 1 60); do
    porta_aberta 54329 && return 0
    sleep 1
  done
  erro "O banco local não respondeu em 60 s. Veja $LOGS/banco.log."
  exit 1
}

PIDS=()
encerrar() {
  trap - INT TERM EXIT
  if [ "${#PIDS[@]}" -gt 0 ]; then
    info "Encerrando (${PIDS[*]})…"
    kill "${PIDS[@]}" 2>/dev/null || true
    wait "${PIDS[@]}" 2>/dev/null || true
  fi
}
trap encerrar INT TERM EXIT

[ "$SUBIR_ISP" = 1 ] && preparar_node
[ "$SUBIR_ISP" = 1 ] && subir_banco
[ "$SUBIR_COLETOR" = 1 ] && preparar_python

if [ "$SUBIR_COLETOR" = 1 ]; then
  info "Subindo o coletor do Hubsoft (a cada 10 min) → $LOGS/coletor.log"
  ( cd "$PASTA_COLETOR" && exec "$VENV/bin/python" -u monitor_os_hubsoft.py < /dev/null ) \
    >>"$LOGS/coletor.log" 2>&1 &
  PIDS+=("$!")
fi

if [ "$SUBIR_ISP" = 1 ]; then
  cd "$RAIZ"
  if [ "$MODO" = "dev" ]; then
    info "Subindo o ISP em desenvolvimento na porta $PORT → $LOGS/isp.log"
    ./node_modules/.bin/next dev --webpack -p "$PORT" >>"$LOGS/isp.log" 2>&1 &
  else
    info "Subindo o ISP na porta $PORT → $LOGS/isp.log"
    ./node_modules/.bin/next start -p "$PORT" >>"$LOGS/isp.log" 2>&1 &
  fi
  PIDS+=("$!")
  info "ISP: http://localhost:$PORT  (JSON observado: $HUBSOFT_JSON_PATH)"
fi

info "Tudo no ar. Acompanhe com: tail -f $LOGS/*.log   (Ctrl+C encerra)"

# Se um dos dois cair, encerra o outro para não ficar meio sistema rodando.
set +e
wait -n "${PIDS[@]}"
STATUS=$?
erro "Um dos processos terminou (código $STATUS). Veja os logs em $LOGS."
exit "$STATUS"
