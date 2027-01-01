#!/usr/bin/env bash
set -euo pipefail

export BBSHOME="${BBSHOME:-/home/bbs}"
PORT="${PTTBBS_PORT:-3000}"
WEB_PORT="${PTTWEB_PORT:-8080}"
BOARDD_ADDR="${BOARDD_ADDR:-127.0.0.1:5150}"
PUSH_SECRET="${PTTWEB_PUSH_SECRET:-minptt-docker-test-push-secret}"
PROFILE="${PTTBBS_PROFILE:-classic}"

USER1="${PTT_TEST_USER1:-tester12char}"
PASS1="${PTT_TEST_PASS1:-ptt1234}"
USER2="${PTT_TEST_USER2:-testertwo}"
PASS2="${PTT_TEST_PASS2:-ptt5678}"

validate_port() {
  local val="$1"
  local label="$2"
  if ! [[ "$val" =~ ^[1-9][0-9]{0,4}$ ]] || [ "$val" -gt 65535 ]; then
    echo "[minptt-pttbbs-web] invalid $label: $val (expected 1..65535)" >&2
    exit 1
  fi
}

validate_port "$PORT" "PTTBBS_PORT"
validate_port "$WEB_PORT" "PTTWEB_PORT"
if [[ ! "$BBSHOME" =~ ^/[A-Za-z0-9._/-]+$ ]]; then
  echo "[minptt-pttbbs-web] invalid BBSHOME: $BBSHOME" >&2
  exit 1
fi
if [[ "$BOARDD_ADDR" =~ ^(127\.0\.0\.1|localhost|\[::1\]):([0-9]+)$ ]]; then
  validate_port "${BASH_REMATCH[2]}" "BOARDD_ADDR port"
else
  echo "[minptt-pttbbs-web] invalid BOARDD_ADDR: $BOARDD_ADDR (expected loopback host:port)" >&2
  exit 1
fi

cd "$BBSHOME"

validate_ident() {
  local val="$1"
  local label="$2"
  case "$val" in
    ''|*[!A-Za-z0-9]*)
      echo "[minptt-pttbbs-web] invalid $label: $val" >&2
      exit 1
      ;;
  esac
}

validate_pass() {
  local val="$1"
  local label="$2"
  if [ "${#val}" -lt 1 ] || [ "${#val}" -gt 7 ]; then
    echo "[minptt-pttbbs-web] $label must be 1..7 ASCII characters" >&2
    exit 1
  fi
  case "$val" in
    *[!A-Za-z0-9._-]*)
      echo "[minptt-pttbbs-web] invalid $label characters" >&2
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
    return 0
  fi

  local pid
  pid="$(printf '{"userid":"%s","email":"%s","nickname":"%s","realname":"MinPtt Tester","address":"Taipei, Taiwan","career":"QA","justify":"docker-seed","password_hash":"%s","over_18":1,"money":1000,"ip":"127.0.0.1"}\n' \
    "$userid" "$email" "$nickname" "$hash" \
    | "$BBSHOME/bin/person.ctl" -bbshome "$BBSHOME" create-user -)"
  "$BBSHOME/bin/person.ctl" -bbshome "$BBSHOME" accept-user "$userid"
  echo "[minptt-pttbbs-web] seeded user $userid (id=$pid)"
}

if [ ! -f "$BBSHOME/.minptt-seeded" ]; then
  echo "[minptt-pttbbs-web] initializing fresh BBS under $BBSHOME (profile=$PROFILE)..."
  if [ ! -f "$BBSHOME/.BRD" ]; then
    "$BBSHOME/bin/initbbs" -DoIt
  fi
  "$BBSHOME/bin/minptt_seed" --boards
  "$BBSHOME/bin/minptt_seed_web" --boards
  "$BBSHOME/bin/svc.ctl" -bbshome "$BBSHOME" stop-all || true
  pkill -x gem.svc 2>/dev/null || true
fi

echo "[minptt-pttbbs-web] initializing POSIX SHM and services..."
"$BBSHOME/bin/shmctl" init
"$BBSHOME/bin/svc.ctl" -bbshome "$BBSHOME" ping-all
"$BBSHOME/bin/minptt_seed_web" --hotboards

if [ ! -f "$BBSHOME/.minptt-seeded" ]; then
  if [ "$PROFILE" = "nest" ] && [ -x "$BBSHOME/bin/nest.ctl" ]; then
    "$BBSHOME/bin/nest.ctl" -socket "$BBSHOME/run/nest.svc.sock" import-boards
  fi
  seed_user "$USER1" "$PASS1" "Tester12" "tester12char@example.invalid"
  seed_user "$USER2" "$PASS2" "TesterTwo" "testertwo@example.invalid"

  # Seed one Over-18 article (Big5-encoded so boardd strings::b2u exercises real transcoding).
  OVER18_TITLE="$(printf '[測試] Over18 已通過測試' | iconv -f UTF-8 -t BIG5)"
  printf '作者: %s (Tester12) 看板: TestOver18\n標題: [測試] Over18 已通過測試\n時間: Fri Jan  1 12:00:00 2027\n\nOver18 驗證成功。\n\n--\n※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 127.0.0.1\n' "$USER1" \
    | iconv -f UTF-8 -t BIG5 \
    | "$BBSHOME/bin/post" TestOver18 "$OVER18_TITLE" "$USER1" -

  # Seed one welcome article in TestClassic for immediate board/search reads.
  CLASSIC_TITLE="$(printf '[公告] 置底公告對照' | iconv -f UTF-8 -t BIG5)"
  printf '作者: SYSOP () 看板: TestClassic\n標題: [公告] 置底公告對照\n時間: Fri Jan  1 12:00:00 2027\n\n歡迎使用本機 pttweb 測試站。\n\n--\n※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 127.0.0.1\n' \
    | iconv -f UTF-8 -t BIG5 \
    | "$BBSHOME/bin/post" TestClassic "$CLASSIC_TITLE" "SYSOP" -

  touch "$BBSHOME/.minptt-seeded"
fi

touch "$BBSHOME/log/usies"

case "$PUSH_SECRET" in
  ''|*[!A-Za-z0-9._-]*)
    echo "[minptt-pttbbs-web] invalid PTTWEB_PUSH_SECRET characters" >&2
    exit 1
    ;;
esac

cat > "$BBSHOME/etc/pttweb.json" <<EOF
{
  "Bind": ["tcp:0.0.0.0:${WEB_PORT}"],
  "BoarddAddress": "${BOARDD_ADDR}",
  "SearchAddress": "${BOARDD_ADDR}",
  "MandAddress": "127.0.0.1:5151",
  "MemcachedAddress": "none",
  "TemplateDirectory": "${BBSHOME}/pttweb-templates",
  "StaticPrefix": "/static",
  "SitePrefix": "https://www.ptt.cc",
  "EnableOver18Cookie": true,
  "EnablePushStream": true,
  "PushStreamSharedSecret": "${PUSH_SECRET}",
  "PushStreamSubscribeLocation": "/v1/longpoll",
  "CaptchaRedisConfig": {}
}
EOF

BOARDD_PID=""
PTTWEB_PID=""

shutdown() {
  trap - TERM INT
  echo "[minptt-pttbbs-web] shutting down..."
  [ -n "$PTTWEB_PID" ] && kill -TERM "$PTTWEB_PID" 2>/dev/null || true
  [ -n "$BOARDD_PID" ] && kill -TERM "$BOARDD_PID" 2>/dev/null || true
  pkill -TERM -x mbbsd 2>/dev/null || true
  [ -n "$PTTWEB_PID" ] && wait "$PTTWEB_PID" 2>/dev/null || true
  [ -n "$BOARDD_PID" ] && wait "$BOARDD_PID" 2>/dev/null || true
  "$BBSHOME/bin/svc.ctl" -bbshome "$BBSHOME" stop-all || true
  exit 0
}
trap shutdown TERM INT

"$BBSHOME/bin/mbbsd" -d -C -p "$PORT"
MINPTT_HOTBOARDS_FALLBACK=1 "$BBSHOME/bin/boardd" -D -l "$BOARDD_ADDR" &
BOARDD_PID=$!

for _ in $(seq 1 40); do
  if ! kill -0 "$BOARDD_PID" 2>/dev/null; then
    echo "[minptt-pttbbs-web] boardd failed to start" >&2
    exit 1
  fi
  if pgrep -x mbbsd >/dev/null 2>&1; then
    break
  fi
  sleep 0.25
done

if ! pgrep -x mbbsd >/dev/null 2>&1; then
  echo "[minptt-pttbbs-web] mbbsd failed to start" >&2
  exit 1
fi
if ! kill -0 "$BOARDD_PID" 2>/dev/null; then
  echo "[minptt-pttbbs-web] boardd failed to start" >&2
  exit 1
fi

"$BBSHOME/bin/pttweb" -conf "$BBSHOME/etc/pttweb.json" &
PTTWEB_PID=$!

pttweb_ready=0
for _ in $(seq 1 60); do
  if ! kill -0 "$PTTWEB_PID" 2>/dev/null; then
    echo "[minptt-pttbbs-web] pttweb failed to start" >&2
    exit 1
  fi
  if ! kill -0 "$BOARDD_PID" 2>/dev/null; then
    echo "[minptt-pttbbs-web] boardd exited during startup" >&2
    exit 1
  fi
  if curl -sf --max-time 2 "http://127.0.0.1:${WEB_PORT}/bbs/hotboards.html" >/dev/null 2>&1; then
    pttweb_ready=1
    break
  fi
  sleep 0.25
done

if [ "$pttweb_ready" -ne 1 ] || ! pgrep -x mbbsd >/dev/null 2>&1; then
  echo "[minptt-pttbbs-web] timed out waiting for pttweb HTTP / boardd gRPC / mbbsd readiness" >&2
  exit 1
fi

echo "[minptt-pttbbs-web] ready on tcp/$PORT + http/$WEB_PORT (profile=$PROFILE)"
while pgrep -x mbbsd >/dev/null 2>&1 && kill -0 "$BOARDD_PID" 2>/dev/null && kill -0 "$PTTWEB_PID" 2>/dev/null; do
  sleep 2 &
  wait $! || true
done

echo "[minptt-pttbbs-web] a core daemon exited unexpectedly" >&2
exit 1
