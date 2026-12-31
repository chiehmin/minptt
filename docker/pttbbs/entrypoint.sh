#!/usr/bin/env bash
set -euo pipefail

export BBSHOME="${BBSHOME:-/home/bbs}"
PORT="${PTTBBS_PORT:-3000}"
PROFILE="${PTTBBS_PROFILE:-classic}"

USER1="${PTT_TEST_USER1:-tester12char}"
PASS1="${PTT_TEST_PASS1:-ptt1234}"
USER2="${PTT_TEST_USER2:-testertwo}"
PASS2="${PTT_TEST_PASS2:-ptt5678}"

cd "$BBSHOME"

validate_ident() {
  local val="$1"
  local label="$2"
  case "$val" in
    ''|*[!A-Za-z0-9]*)
      echo "[minptt-pttbbs] invalid $label: $val" >&2
      exit 1
      ;;
  esac
}

validate_pass() {
  local val="$1"
  local label="$2"
  if [ "${#val}" -lt 1 ] || [ "${#val}" -gt 7 ]; then
    echo "[minptt-pttbbs] $label must be 1..7 ASCII characters" >&2
    exit 1
  fi
  case "$val" in
    *[!A-Za-z0-9._-]*)
      echo "[minptt-pttbbs] $label contains unsupported characters" >&2
      exit 1
      ;;
  esac
}

seed_user() {
  local userid="$1"
  local password="$2"
  local nickname="$3"
  local email="$4"

  validate_ident "$userid" "userid"
  validate_pass "$password" "password"

  local hash
  hash="$("$BBSHOME/bin/minptt_seed" --hash-pw "$password")"
  local first_char="${userid:0:1}"
  mkdir -p "$BBSHOME/home/$first_char/$userid"
  chmod 0700 "$BBSHOME/home/$first_char/$userid"

  if "$BBSHOME/bin/person.ctl" -bbshome "$BBSHOME" who "$userid" >/dev/null 2>&1; then
    echo "[minptt-pttbbs] user $userid already exists"
    return 0
  fi

  local pid
  pid="$(printf '{"userid":"%s","email":"%s","nickname":"%s","realname":"MinPtt Tester","address":"Taipei, Taiwan","career":"QA","justify":"docker-seed","password_hash":"%s","over_18":1,"money":1000,"ip":"127.0.0.1"}\n' \
    "$userid" "$email" "$nickname" "$hash" \
    | "$BBSHOME/bin/person.ctl" -bbshome "$BBSHOME" create-user -)"
  "$BBSHOME/bin/person.ctl" -bbshome "$BBSHOME" accept-user "$userid"
  echo "[minptt-pttbbs] seeded user $userid (id=$pid)"
}

if [ ! -f "$BBSHOME/.minptt-seeded" ]; then
  echo "[minptt-pttbbs] initializing fresh BBS under $BBSHOME (profile=$PROFILE)..."
  if [ ! -f "$BBSHOME/.BRD" ]; then
    "$BBSHOME/bin/initbbs" -DoIt
  fi
  "$BBSHOME/bin/minptt_seed" --boards
  # Stop gem.svc started by initbbs/minptt_seed so shmctl init launches all services in order.
  "$BBSHOME/bin/svc.ctl" -bbshome "$BBSHOME" stop-all || true
  pkill -x gem.svc 2>/dev/null || true
fi

echo "[minptt-pttbbs] initializing POSIX SHM and services..."
"$BBSHOME/bin/shmctl" init
"$BBSHOME/bin/svc.ctl" -bbshome "$BBSHOME" ping-all

if [ ! -f "$BBSHOME/.minptt-seeded" ]; then
  if [ "$PROFILE" = "nest" ] && [ -x "$BBSHOME/bin/nest.ctl" ]; then
    echo "[minptt-pttbbs] syncing seeded boards into nest.svc..."
    "$BBSHOME/bin/nest.ctl" -socket "$BBSHOME/run/nest.svc.sock" import-boards
  fi
  seed_user "$USER1" "$PASS1" "Tester12" "tester12char@example.invalid"
  seed_user "$USER2" "$PASS2" "TesterTwo" "testertwo@example.invalid"
  touch "$BBSHOME/.minptt-seeded"
fi

touch "$BBSHOME/log/usies"

shutdown() {
  echo "[minptt-pttbbs] shutting down..."
  pkill -TERM -x mbbsd 2>/dev/null || true
  "$BBSHOME/bin/svc.ctl" -bbshome "$BBSHOME" stop-all || true
  exit 0
}
trap shutdown TERM INT

# Start mbbsd in daemon mode without -F so it forks per TCP connection (allowing
# concurrent duplicate-login tests), and -C to skip host loadavg rejection in CI.
"$BBSHOME/bin/mbbsd" -d -C -p "$PORT"

for _ in $(seq 1 20); do
  if pgrep -x mbbsd >/dev/null 2>&1; then
    break
  fi
  sleep 0.25
done

if ! pgrep -x mbbsd >/dev/null 2>&1; then
  echo "[minptt-pttbbs] mbbsd failed to start" >&2
  exit 1
fi

echo "[minptt-pttbbs] ready on tcp/$PORT (profile=$PROFILE)"
while pgrep -x mbbsd >/dev/null 2>&1; do
  sleep 2 &
  wait $! || true
done

echo "[minptt-pttbbs] mbbsd exited unexpectedly" >&2
exit 1
