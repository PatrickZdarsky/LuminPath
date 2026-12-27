# Implementation roadmap

Build each milestone as a small working increment of the same application. Begin with the flood effect and virtual output, then add DDP and HA. The first release uses a single layout, explicit effect/output registration, local JSON configuration and a compact editor. Defer a general plugin system, more protocols, additional integrations and advanced editor features until they are needed.

## Milestone 1 – Offline spatial simulator (implemented initial version)

- Build a small runtime-independent JavaScript geometry and rendering core, with versioned layout fixtures.
- Create a synthetic S-shaped corridor with varying widths, two strip runs and three or four sensor locations. The fixture is for development until apartment measurements are available.
- Implement the 2D distance fields, physical pixel mapping, spatial flood effect, occupancy lifecycle and deterministic sparse dimming.
- Serve a local editor/preview with editable geometry and live synthetic motion triggers. Begin with basic polygon and polyline editing, validation, and distance/arrival heatmap.

Acceptance: motion crosses the width and progresses around each bend, without crossing blocked walls. Strip orientation and controller mapping do not change spatial behavior. Concurrent motion blends cleanly, with uninterrupted earlier waves even when events arrive in the same frame or within milliseconds of one another. The same saved plan and events produce the same frames, and 0.1% mode approximates the configured light density without temporal flashing.

## Milestone 2 – Real WLED output (software implemented, physical commissioning pending)

- Implemented a transport-independent output adapter contract, latest-frame dispatch, complete-frame WLED/DDP output and a hardware commissioning dialog. The Node runtime renders using the same core as simulation, with mixed virtual and physical outputs.
- Read-only WLED device info and a two-second index identification pattern are implemented. Verify the configured length, firmware, physical direction and sparse dimming on the actual device.
- Test the actual 18 m installation at several rates and measure motion-to-first-light latency, dropped frames, controller capacity and stability. Initial target: service response within 100 ms of receiving the HA event, with a smooth 20–30 FPS where hardware permits.
- Configure and test normal-mode fallback when the service stops, and manual ownership handoff.

Acceptance: the physical test strip follows the spatial preview, starts promptly, and falls back predictably on service/connection loss. Confirm channel order, realtime brightness/gamma behavior and all mapped addresses. Switch a controller between virtual and DDP output without changing its strip mappings, sensor model or effects. Verify failure of one adapter does not block another.

## Milestone 3 – Home Assistant connection (implemented, actual HA commissioning pending)

- Implemented entity state subscription, initial synchronization, heartbeat and reconnect via HA WebSocket. Persistent occupancy updates retain their own wave until the sensor clears.
- Implemented searchable HA entity selection in each sensor inspector and live monitor with event history.
- Exposed day/evening/night and precise manual brightness profiles. Use native HA automations for timezone-aware windows, lux and entity conditions, avoiding a second rule engine.
- Implemented optional MQTT discovery for the managed light, auto/manual/off, brightness, effect/profile selection, timing and diagnostics. Persisted unattended layout and settings resume after service restart. Separate browser-controlled commissioning and unattended automation prevent overlapping senders.

Verification: mock HA motion triggers and MQTT commands pass integration tests, including disconnect/reconnect, overlapping sources and unattended restart. Verify the entity controls and scheduled HA automations on the actual HA/WLED installation.

## Milestone 4 – Deployment and apartment commissioning (HA app packaged, installation pending)

- Packaged the service for HA OS with persistent data, a Supervisor-only ingress sidebar, HTTP health checks, automatic HA and optional MQTT service configuration, and a local-install source archive. Standalone mode remains available.
- Model the measured apartment. Determine each physical run, controller and sensor footprint with the identify and simulation tools.
- Calibrate minimum visible intensity, night-mode masks, speed and hold times with the family.
- Verify restart, power cycle, lost packets, HA unavailable, sensor unavailable, manual control and rollback to the old WLED mode.

Acceptance: the family can change hallway parameters through the editor, test a change without touching the actual strips, apply it, and see an explanation of the current lighting behavior. No custom WLED firmware should be necessary if standard realtime streaming and the actual hardware pass commissioning.

## Further extensions

More rooms and movement zones, additional effect implementations, ESPHome/DDP or other output systems, richer presence detection, door states, and a thin native Home Assistant integration. Generic programmable effects can be considered once built-in effect contracts are stable.

## Installation survey

The following data will help make the first model accurate. The offline simulator can be built before collecting it.

- Sketch or floor plan with each hallway leg length, width, corners and door openings. Clarify whether 18 m refers to walking length or total installed strip length.
- Which ceiling edges are covered, actual strip runs and direction, addressable LED count per run, LED type (RGB/RGBW/etc.), addressable group size and voltage.
- WLED controller count, models, firmware version, configured bus lengths and mappings. Note wired Ethernet versus Wi-Fi and where units are located.
- Motion and presence detector positions, sensor type, HA entity IDs, typical detection range and how long each sensor reports active.
- Home Assistant installation type (OS or Container), broker availability and preferred manual control behavior.
- Preferred wave speed and direction, timeout, night time windows, light colors, and what should happen when movement is detected while the hallway is already illuminated.
- What fallback lighting is currently available if HA, WLED or the renderer is offline.

If measurements are approximate, build a rough layout first and use the visual editor to tune it in place.

## Core test cases

| Scenario | Expected behavior |
| --- | --- |
| Straight corridor and opposite-edge strips | Arrival time incorporates actual lateral distance |
| S bend and nearby parallel arms | Waves follow open floor, without jumping walls |
| T-junction | Propagates into every reachable branch |
| Separate room with no opening | No propagation across disconnected geometry |
| Sensor starts near an opening | Both reachable spaces light according to distance |
| Two detectors trigger in the same frame | Both independent sources appear, with no event discarded |
| A triggers, then B 50 ms later | A retains its activation time and advances continuously while B grows |
| Moving through A, B and C in rapid succession | Already illuminated pixels remain lit at their previous level while fronts merge |
| Two advancing waves meet | Combined scene reaches full requested intensity without a seam, flash or additive brightness spike |
| Repeated on event during hold | Refresh activity as applicable, preserving propagation progress |
| A clears while B still covers the same pixels | B's contribution remains intact through A's fade |
| Sensor retriggers midway through its fade | Smooth recovery from the current intensity, without restarting its wave |
| Rapid triggers in sparse night mode | Existing illuminated pixels keep their spatial pattern |
| Active motion during schedule boundary | Smooth profile transition, no unwanted reset |
| Stable deep dimming | Distribution and density are predictable across frames |
| Reversed/split run | Same virtual frame maps to correct physical addresses |
| Switch controller from virtual to DDP | Geometry, mapping, effects and logical frames remain identical |
| Slow or disconnected controller | Other outputs and simulation continue at the intended frame rate |
| HA service reconnect | Current states recovered and stale movement handled |
| WLED packet loss / renderer shutdown | Frames recover or configured fallback activates |
| Invalid layout revision | Current valid layout continues running |
