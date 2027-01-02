#!/usr/bin/env bash
# Triggers Dynamic Island preview alerts over the session D-Bus test bridge.
# Usage: test-island.sh [tws|tws-low|bt-off|mouse|charger|drive|audio|osd|timer|privacy|notif|shelf|faceid|faceid-fail|expand|dismiss|all]
set -euo pipefail

DEST="org.gnome.Shell"
PATH_OBJ="/org/gnome/shell/extensions/GlassSurfaces/Island"
IFACE="org.gnome.shell.extensions.GlassSurfaces.Island"

trigger() {
  local payload="$1"
  gdbus call --session --dest "$DEST" --object-path "$PATH_OBJ" \
    --method "$IFACE.Trigger" "$payload" >/dev/null
}

update_battery() {
  local key="$1"
  local pct="$2"
  gdbus call --session --dest "$DEST" --object-path "$PATH_OBJ" \
    --method "$IFACE.UpdateBattery" "$key" "$pct" >/dev/null
}

set_expanded() {
  local expanded="$1"
  gdbus call --session --dest "$DEST" --object-path "$PATH_OBJ" \
    --method "$IFACE.SetExpanded" "$expanded" >/dev/null
}

dismiss() {
  gdbus call --session --dest "$DEST" --object-path "$PATH_OBJ" \
    --method "$IFACE.Dismiss" >/dev/null
}

run_tws() {
  echo "→ TWS Connected (AirPods Pro), then live battery 85% after 700ms..."
  trigger '{"key":"bt:TEST:AA:BB:CC:DD:01","category":"bluetooth","state":"connected","title":"AirPods Pro","subtitle":"Bluetooth · Connected","iconName":"audio-headset-symbolic","actions":[{"id":"disconnect","label":"Disconnect","iconName":"bluetooth-disabled-symbolic"}]}'
  sleep 0.7
  update_battery "bt:TEST:AA:BB:CC:DD:01" 85
}

run_tws_low() {
  echo "→ TWS Low Battery (Sony WF-1000XM5, 14% red ring)..."
  trigger '{"key":"bt:TEST:AA:BB:CC:DD:02","category":"bluetooth","state":"connected","title":"Sony WF-1000XM5","subtitle":"Bluetooth · Connected","iconName":"audio-headset-symbolic","battery":14,"actions":[{"id":"disconnect","label":"Disconnect","iconName":"bluetooth-disabled-symbolic"}]}'
}

run_bt_off() {
  echo "→ Bluetooth Disconnected (AirPods Pro)..."
  trigger '{"key":"bt:TEST:AA:BB:CC:DD:01","category":"bluetooth","state":"disconnected","title":"AirPods Pro","subtitle":"Bluetooth · Disconnected","iconName":"audio-headset-symbolic","actions":[]}'
}

run_mouse() {
  echo "→ Wireless 2.4GHz Mouse (Logitech MX Master 3S, 72%)..."
  trigger '{"key":"upower:test-mouse","category":"power","state":"connected","title":"Logitech MX Master 3S","subtitle":"Wireless · Connected","iconName":"input-mouse-symbolic","battery":72,"actions":[]}'
}

run_charger() {
  echo "→ AC Charger Plugged (88%)..."
  trigger '{"key":"upower:test-ac","category":"power","state":"connected","title":"Charger","subtitle":"Power · Charging","iconName":"ac-adapter-symbolic","battery":88,"actions":[]}'
}

run_drive() {
  echo "→ External USB Drive Mounted (Samsung T7 SSD with Open/Eject)..."
  trigger '{"key":"drive:test-ssd","category":"drive","state":"connected","title":"Samsung T7 SSD","subtitle":"Storage · Mounted","iconName":"drive-removable-media-symbolic","actions":[{"id":"open","label":"Open","iconName":"folder-open-symbolic"},{"id":"eject","label":"Eject","iconName":"media-eject-symbolic"}]}'
}

run_audio() {
  echo "→ Wired Audio Output Switched (Headphones with Mute)..."
  trigger '{"key":"audio:test-hp","category":"audio","state":"connected","title":"Headphones","subtitle":"Audio Output","iconName":"audio-headphones-symbolic","durationMs":3000,"actions":[{"id":"mute","label":"Mute","iconName":"audio-volume-muted-symbolic"}]}'
}

run_osd() {
  echo "→ Volume OSD (72%)..."
  gdbus call --session --dest "$DEST" --object-path "$PATH_OBJ" \
    --method "$IFACE.TriggerOsd" "audio-volume-high-symbolic" "Volume" 0.72 1.0 >/dev/null
}

run_timer() {
  echo "→ Starting 25m Focus Timer..."
  gdbus call --session --dest "$DEST" --object-path "$PATH_OBJ" \
    --method "$IFACE.StartTimer" 1500 "Focus" >/dev/null
}

run_privacy() {
  echo "→ Enabling Privacy Dots (Camera + Mic)..."
  gdbus call --session --dest "$DEST" --object-path "$PATH_OBJ" \
    --method "$IFACE.SetPrivacy" true true false >/dev/null
}

run_notif() {
  echo "→ Incoming Notification Morph..."
  gdbus call --session --dest "$DEST" --object-path "$PATH_OBJ" \
    --method "$IFACE.TriggerNotification" "New Message" "Build passed with 0 leaks!" "Chat" >/dev/null
}

run_shelf() {
  echo "→ Adding sample file & link to Drop Shelf..."
  gdbus call --session --dest "$DEST" --object-path "$PATH_OBJ" \
    --method "$IFACE.ShelfAdd" "file:///home/user/Downloads/meniscus-notes.pdf" >/dev/null
  gdbus call --session --dest "$DEST" --object-path "$PATH_OBJ" \
    --method "$IFACE.ShelfAdd" "https://github.com/SamVivan1/meniscus" >/dev/null
}

run_faceid() {
  echo "→ Face ID (ir-hello): scanning -> matched (285ms)..."
  gdbus call --session --dest "$DEST" --object-path "$PATH_OBJ" \
    --method "$IFACE.TriggerFaceId" "scanning" "" 0.0 >/dev/null
  sleep 1.4
  gdbus call --session --dest "$DEST" --object-path "$PATH_OBJ" \
    --method "$IFACE.TriggerFaceId" "matched" "ok" 285.0 >/dev/null
}

run_faceid_fail() {
  echo "→ Face ID (ir-hello): scanning -> failed (no_match)..."
  gdbus call --session --dest "$DEST" --object-path "$PATH_OBJ" \
    --method "$IFACE.TriggerFaceId" "scanning" "" 0.0 >/dev/null
  sleep 1.4
  gdbus call --session --dest "$DEST" --object-path "$PATH_OBJ" \
    --method "$IFACE.TriggerFaceId" "failed" "no_match" 0.0 >/dev/null
}

run_expand() {
  run_tws
  sleep 0.35
  echo "→ Expanding Stage 2 pop-down card..."
  set_expanded true
}

cmd="${1:-all}"

case "$cmd" in
  tws) run_tws ;;
  tws-low) run_tws_low ;;
  bt-off) run_bt_off ;;
  mouse) run_mouse ;;
  charger) run_charger ;;
  drive) run_drive ;;
  audio) run_audio ;;
  osd) run_osd ;;
  timer) run_timer ;;
  privacy) run_privacy ;;
  notif) run_notif ;;
  shelf) run_shelf ;;
  faceid) run_faceid ;;
  faceid-fail) run_faceid_fail ;;
  expand) run_expand ;;
  dismiss) dismiss; echo "→ Dismissed." ;;
  all)
    echo "Running full Dynamic Island test sequence..."
    run_tws; sleep 4.2
    run_tws_low; sleep 0.5; set_expanded true; sleep 3.0; set_expanded false; sleep 1.6
    run_bt_off; sleep 2.5
    run_mouse; sleep 4.2
    run_charger; sleep 3.4
    run_drive; sleep 0.5; set_expanded true; sleep 2.8; set_expanded false; sleep 1.6
    run_audio; sleep 3.4
    echo "Done! Hover over any alert in the clock pill to expand its card."
    ;;
  *)
    sed -n '2,3s/^# //p' "$0" >&2
    exit 2
    ;;
esac
