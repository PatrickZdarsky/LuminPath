# Changelog

## 0.11.6

- Added a WLED realtime watchdog that renews the affected DDP socket after two consecutive normal-mode readings. Hardware shows the latest status and reset count.

## 0.11.5

- Show motion event timestamps in local time, using Home Assistant's event time when available.
- Resize the motion list by dragging its top edge or using the arrow keys.

## 0.11.4

- Add a Home Assistant Override selector. OFF keeps the strip dark, ON uses the current brightness and color, and Automatic restores motion control.

## 0.11.3

- Fade the local sensor boost back to the brightness maintained by other active sensors over the configured release time.

## 0.11.2

- Apply local sensor boost as soon as the configured sensor activates, regardless of trigger order. The boost follows the sensor's hold and release timing.
- Preserve the boost when adjusting brightness or color. Selecting `custom` explicitly clears it.

## 0.11.1

- Keep lit LEDs at the configured minimum during sparse night-mode fades. At 0.5% brightness with a 1% minimum, every other LED lights at 1% at full intensity.
- Widen the spacing as brightness decreases, up to the configured maximum LED spacing. At 0.4%, gaps alternate between two and three LED positions.
- Document WLED realtime brightness and gamma settings for dim output.

## 0.11.0

- Home Assistant automation sends 5 FPS between waves and wakes immediately on motion. It uses the configured active rate through the fade. Live view shows the current target rate.
- Motion events show the time from the Home Assistant event to the first non-black DDP send, including the time spent in LuminPath. The log flags already-lit outputs and overlapping motion.

## 0.10.0

- Start flood and ripple waves at the nearest reachable LED by default, including on existing layouts. Choose **Sensor position** under **Effect settings → Propagation → Wave start** to include the travel time from the sensor.
- Time motion events from their arrival in LuminPath so the first frame reflects the actual elapsed time.

## 0.9.0

- Allow each wired chunk's first LED index to override automatic addressing, while retaining editable pixel counts.
- Validate chunk address ranges and size controller output to include gaps.

## 0.8.0

- Create and edit controllers in the layout inspector before assigning strips.
- Choose controllers from a dropdown and retain strip assignments when renaming controllers.

## 0.7.0

- Added controller selection in the floor plan sidebar, with assigned strips and hardware settings in the inspector.
- Highlighted every wired chunk of a selected strip.

## 0.6.0

- Added optional local brightness boosts per profile, triggered by a single layout sensor with configurable reach.

## 0.5.0

- Added editable brightness and color profiles with custom names, persistent storage and automatic MQTT selector updates.
- Added a warm-to-cold white slider and optional RGB picker for live output and profiles.
- Documented WLED realtime handover and white-channel setup.

## 0.4.0

- Added one MQTT motion entity per layout marker, with availability tracking and automatic cleanup when a marker is removed.
- Added writable front fade, event duration, minimum LED level and maximum LED spacing controls.
- Preserved HA lighting controls when applying a revised layout during automation.

## 0.3.0

- Replaced browser simulation and motion injection with an automatic live view of the latest RGB frames sent by each controller.
- Kept layout editing available while automation runs and added MQTT discovery guidance.

## 0.2.0

- Added ESPHome RGB output via DNRGB, including wired chunks, LED identification and mixed WLED and ESPHome installations.

## 0.1.0

- Initial Home Assistant app package with authenticated sidebar ingress.
- Visual floor-plan editor, multi-source flood and ripple simulator, exact dimensions and wired strip chunks.
- WLED DDP live commissioning and unattended operation.
- Automatic Home Assistant WebSocket connection using the Supervisor token.
- Automatic MQTT broker discovery when a Supervisor MQTT service is available, with manual broker configuration fallback.
- Server-side draft layout and applied installation storage included in Home Assistant backups.
