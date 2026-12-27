# Architecture

## Design constraints

LuminPath should be small enough to understand end to end. Build one local application with one browser UI, one process, one event loop and one versioned JSON configuration file. Use ordinary JavaScript ES modules, functions and structured data. Prefer explicit code and standard-library operations before introducing libraries, frameworks or infrastructure.

Keep the two extension points required by the product: effects and hardware outputs. Add implementations through simple maps of built-in functions/classes. Keep HA-specific code in one module that translates state changes and commands. Add a generic input adapter interface only when a second real input backend requires it. Use the same rendering code for simulation and hardware.

Avoid separate services, message buses, databases, dependency injection containers, dynamic plugin loading, a bespoke rules language and elaborate capability negotiation. MQTT can be an optional connection to HA's existing broker. Let measured performance and real feature requests determine when to add infrastructure or abstractions.

## 1. Deployment and responsibilities

Recommended: a standalone local service packaged as a Home Assistant app, with an ingress web interface. HA remains the source of entity states and automation commands. The renderer is owned by the service and continues operating if the browser closes. Use a standard Docker deployment with configurable HA URL and credentials when Supervisor/apps are unavailable.

| Approach | Benefits | Tradeoffs |
| --- | --- | --- |
| HA app + standalone service | Isolated rendering, visual editor, simple upgrade/rollback, local operation | Requires HA OS/Supervisor for app packaging or an independent container |
| Custom HA integration | Native entities, direct event listeners, HA configuration flow | Continuous rendering shares Core resources and lifecycle |
| WLED custom effect/usermod | Direct device access, minimal network dependency | Firmware maintenance, shared geometry across controllers, limited editor/debugging |

Start with the app. Add a thin custom integration if richer native entities and actions become useful. MQTT discovery can already provide a managed light, auto-mode switch, profile selector and diagnostic sensors without custom Core code. A broker is optional for the first implementation.

HA app ingress handles authentication to the editor. Use the Supervisor-provided token and Home Assistant API access in the backend. A standalone installation can use an HA WebSocket credential stored server-side. Never expose tokens to the browser. Restrict standalone editor access to authenticated users on the local network.

References: [HA app ingress](https://developers.home-assistant.io/docs/apps/presentation/), [app communication](https://contributors.home-assistant.io/apps/guides/communication/), [HA WebSocket API](https://developers.home-assistant.io/docs/api/websocket/), [MQTT discovery](https://www.home-assistant.io/integrations/mqtt).

## 2. Spatial model

Use world coordinates in meters, a top-down polygon for each connected floor area, and obstacles or holes where movement is blocked. Open doorways connect adjacent areas. A corridor drawing tool can create a polygon from a centerline with measured widths, with polygon editing available for irregular rooms. LED paths are polylines, independent of the wall geometry. The top-down model assumes ceiling-mounted lights at similar heights. Height and separate floors can be added later if useful.

Each sensor has a location and an optional trigger footprint. A PIR usually tells us that something moved within its field of view. The software cannot locate a person precisely from that observation. The user can set a representative trigger point or coverage region and tune it in simulation.

Each logical pixel has a physical position obtained by distributing an illuminated chunk's configured addressable pixel count along its measured path by arc length. A logical strip can contain an ordered list of illuminated chunks linked by wires. The first chunk retains the original `points` and `count` properties for version 1 compatibility; optional `chunks` contain further `{ points, count }` records. A physical gap has no pixels and consumes no LED indexes. Distances are still sampled from the independent floor geometry, so the wave takes the time required to travel between separated illuminated chunks. Data direction controls address order across the full chain; a chunk can also be flipped in the editor independently. A physical strip with grouped LEDs is mapped by addressable group count. Allow strip runs to be split across controllers or outputs, and reversed, independently of the shape drawn on the canvas. Controller-global pixel indexes must agree with the WLED setup. Provide an identify mode that lights endpoints and selected indexes.

### Why geometry matters

Consider two points on opposite arms of the S. Their straight-line distance can be 1 m through a wall while the shortest route inside the hallway can be several meters. Light travelling along a one-dimensional strip also ignores opportunities to cross the central open area onto the opposite strip. The floor plan supplies the distance field shared by all spatial effects.

### Geometry compilation

1. Validate polygons, holes, openings, sensors and strip paths. Prevent overlapping output addresses and reject disconnected or out-of-range mappings unless explicitly represented as separate areas.
2. Rasterize the walkable area into a grid, initially 5 cm cells. Include cells within the polygon, preserving openings. Snap wall-edge LED positions to nearby interior cells within a small, configurable tolerance and flag ambiguous or failed mappings.
3. Run Dijkstra from each sensor's representative point or footprint using 8-neighbor connections with meter-weighted diagonal edges. Forbid diagonals through blocked corners. Multiply by optional positive per-area traversal costs if needed later.
4. Sample the resulting arrival distances at every LED position. Cache them by layout revision and sensor ID. Disconnected pixels have infinite distance.
5. Recompile on geometry edits and atomically swap the validated compiled layout when applied. The 5 cm approximation is adjustable and can later be replaced with a navigation mesh behind the same distance-field interface.

For an approximately 18 m by 1.2 m walkable area, a 5 cm grid has roughly 8,640 walkable cells. Geometry compilation can run outside the frame loop. With 1,080 pixels and four detectors, the runtime only needs to evaluate about 4,320 sensor-to-pixel distances per frame in a straightforward implementation.

## 3. Configuration model

Versioned JSON, edited by the UI and exportable as a file. These are proposed fields, subject to refinement during prototyping.

| Record | Essential fields |
| --- | --- |
| Layout | ID, name, revision, units, areas, obstacles, openings |
| Area | ID, polygon, optional height |
| Controller | Stable ID, output adapter type, adapter-specific connection settings, logical pixel count, color mode, calibrated output settings |
| Strip | ID, controller ID, first index, reverse direction, first illuminated polyline/count, optional additional illuminated polylines/counts |
| Input | ID, HA entity or manual trigger, trigger semantics, position, optional footprint, hold time |
| Effect | ID, implementation, validated parameters |
| Profile | ID, effect ID, brightness, color, dimming configuration |
| Rule | ID, priority, enabled, time/day/lux/entity predicates, selected profile |

Store settings in a small atomic JSON file in the persistent data directory with schema version and backed-up previous revision. Keep HA credentials outside layout export. Use stable IDs so renaming a sensor label does not invalidate its mapping.

## 4. Runtime modules

Organize the runtime around a few cohesive JavaScript modules. This is a starting point for file organization, with tests allowed to drive the actual boundaries. The application owns the current configuration, compiled geometry, active sensors, profile and output instances in memory.

| Module | Responsibility |
| --- | --- |
| `geometry.js` | Validate geometry, map pixels and precompute distance fields |
| `engine.js` | Keep activity and timing state, resolve profile, call effect, apply brightness and map frame |
| `effects` functions in `engine.js` | Small named render functions for swappable effects |
| `src/outputs.js`, `backend/ddp.js`, `backend/output-dispatch.js` | Virtual and DDP adapters, device inspection, packet serialization and bounded per-controller dispatch |
| `backend/live.js` | Server-side live clock, manual commissioning session, motion commands and frame production |
| `src/hardware.js` | Hardware configuration, identification, and live control from the editor |
| `backend/ha-client.js`, `backend/automation.js`, `backend/mqtt-ha.js` | HA state subscriptions, occupancy reconciliation, persistent unattended configuration, MQTT discovery/controls |
| `app.js` / `server.js` | Editor, browser configuration persistence and HTTP routes to start/stop the live engine |

A frame tick reads the current state, calls the selected effect, applies brightness and output mapping, and publishes the latest frame to the editor and outputs. Sensor callbacks update activity in the same event loop. Cache distance arrays at layout apply time. Use ordinary async functions for network I/O; offload geometry compilation only if it blocks responsive operation. Use bounded recent-event history in memory for debugging.

Use a monotonic clock for motion and animation timing. Use the configured local timezone for time-of-day policies. Subscribe to HA state changes and obtain initial state on connection, handling the snapshot/event ordering on reconnect. Keep stale or unavailable states explicit and limit retained activity after disconnect. Do not process motion per frame through HA service calls.

### Effect interface

Each effect is a named render function with typed settings, reading the current time, compiled geometry and active sources, and returning a floating-point frame. The first flood effect calculates intensity from those inputs alone. Add effect-local state when an actual effect needs it. A simple dictionary maps effect IDs to functions. Use explicit editor controls for each built-in effect, reusing standard form inputs.

```js
const effects = { flood: renderFlood };
```

Effects share geometry and input processing and have no dependency on WLED, HA or the editor.

First effect: spatial flood fill.

For an activated sensor at time `t0`, its wave reaches pixel `i` at `t0 + distance[i] / speed`. Starting parameters for simulation are 5 m/s, 250 ms leading-edge fade, 30 s occupancy hold and 2 s release fade. These are illustrative values. At 5 m/s, light travelling along the whole 18 m corridor takes 3.6 s. Velocity should be adjustable for the installation.

- When motion starts, the nearest pixels illuminate and a soft front unfolds through the available area.
- While the detector is occupied, the propagated light stays on. When it clears, keep the activation alive for the configured hold time and fade out afterward.
- A second detection starts its own wave. Merge intensity with `max` for the default effect, avoiding a brightness jump where waves overlap.
- Retriggering while a zone is lit extends activity. Additional motion must never reset all LEDs or flash already illuminated areas.
- Support a configurable maximum flood distance and minimum locally illuminated radius. Optional exit-wave and idle behavior can be implemented as separate effect parameters or effects.

### Overlapping motion and uninterrupted propagation

Multiple detections are a normal part of the spatial flood effect, including a person walking past several detectors, two people entering from opposite ends, and sensors with overlapping detection regions. Use persistent, independent activations and a shared renderer. Every activation carries a source ID, monotonic start time, its propagation parameters, occupancy state and release envelope. An incoming sensor event updates the relevant activation without clearing the framebuffer or replacing the active set.

For pixel `i` and time `t`, the spatial contribution of source `j` is the product of its smooth wave-front intensity and its hold/release envelope:

```text
arrival[j,i] = started[j] + distance[j,i] / speed[j]
wave[j,i,t]  = smoothstep(0, rise_time, t - arrival[j,i])
level[i,t]   = max_j(wave[j,i,t] * envelope[j,t])
```

A positive rise time makes each new wave start at zero and grow continuously. For the default flood effect, use a common profile color and take the maximum intensity before brightness policy, sparse dimming and output quantization. Overlapping illumination stays at the requested brightness and cannot suddenly double. While both waves are advancing, every pixel's intensity is nondecreasing. Their fronts meet automatically in the shared geometry, including across opposite strips and at corners.

Example with a 10 m distance between detectors A and B, a 5 m/s propagation speed and detector B triggering 0.6 s after A:

| Elapsed time | Wave from A | Wave from B |
| --- | --- | --- |
| 0 s | Begins at A | Inactive |
| 0.6 s | Reaches 3 m from A | Begins at B |
| 1.3 s | Reaches 6.5 m from A | Reaches 3.5 m from B; fronts meet |
| After 1.3 s | Continues growing | Continues growing; no visible seam |

Additional lifecycle rules:

- A duplicate `on` event or a repeated snapshot for an already active sensor must preserve its original wave start time. A genuine retrigger during hold renews the hold deadline while the existing front keeps travelling.
- If a sensor retriggers during its release fade, smoothly restore its envelope from its current value and preserve the original propagation progress. Start a fresh wave only once the earlier activation has fully ended.
- Each sensor has its own occupancy and hold state. Keep a source alive until its fade completes, and remove it only then. Clearing one sensor cannot extinguish pixels still covered by another active source.
- Handle multiple events received between frames in a single state update, preserving each source's event time and rendering the complete scene once. Arrival fields remain immutable during normal input handling.
- Apply schedule transitions to the combined frame using a continuous brightness/color transition. Derive sparse-pixel masks from stable physical strip positions so triggering a second wave does not rerandomize the existing night-light pattern.
- The flood effect uses a shared profile color. Future effects with source-specific colors should explicitly define a continuous blending policy so a change in the dominant source does not abruptly switch color.

The simulator should display all active sources, their wave arrival times and hold/release states, and allow several synthetic triggers within one frame or at precise offsets during replay. Test that the combined intensity immediately after a trigger is continuous with the existing scene, and that earlier waves continue advancing at the expected speed.

Future effects such as a moving ripple or static ambient lighting can be added as additional functions using the same pixel map and profile engine. Passing the current time into each render makes simulation and test replay straightforward.

## 5. Brightness and night mode

Brightness policy is separate from effects so the same animation can operate at day and night intensities. Use an ordered list of profiles with a default fallback. Each profile may specify time windows and a small set of HA entity conditions (boolean state or numeric threshold). The first matching entry wins. Use the standard library for local time and evaluate the list when needed; the frame loop can check it directly at this scale. A manual override can have an expiry, after which automatic behavior resumes.

Example profiles (targets are illustrative fractions of full-output light):

| Profile | Condition | Brightness | Color |
| --- | --- | ---: | --- |
| Day | 07:00–21:00 | 50% | Neutral white |
| Evening | 21:00–23:00 | 10% | Warm white |
| Night | 23:00–07:00 | 0.1% | Warm white |
| Disabled | HA sleep/automation override | 0% | Off |

Rules support windows spanning midnight, days of week, HA sun elevation, numeric illuminance, occupancy and helper states. Use hysteresis/debounce for lux values and a defined fallback when an entity is unavailable. Transition changes smoothly even during an existing wave. Distinguish automatic mode, manual override and off, with clear precedence so a scheduled profile does not turn on a deliberately disabled hallway.

### Sub-minimum brightness

An 8-bit RGB channel has limited resolution, and a strip may have a minimum useful visible level higher than one digital step. Calibrate a per-channel or per-color-mode minimum output after deciding which layer owns gamma correction. The UI presents an effective brightness target; the renderer accounts for the strip's observed output curve.

When requested light per pixel falls below the calibrated minimum, emit that minimum on a fraction of pixels. For example, with a stable minimum at 1% and a 0.1% target, use approximately 1 in 10 addressable pixels. At 60 addressable pixels/m this corresponds to approximately 16.7 cm spacing along a strip. With 30/m it becomes 33.3 cm. The example assumes roughly proportional measured light output and identical pixels.

Compute density as `target_linear_light / calibrated_minimum_linear_light`. Start with a simple every-Nth spatial mask along each strip, using a fixed phase per strip and derive N from the requested profile brightness. Keep the mask constant while a motion wave advances; apply the wave envelope on the selected pixels. Change density smoothly on profile changes and guard against long dark stretches with a maximum spacing. Add finer distributed masks if the initial quantized density steps are visible or limiting. Avoid temporal strobing as a dimming mechanism. Once a target requires excessive spacing, expose an explicit spacing-versus-brightness tradeoff in the editor. Set all pixels to zero for off.

Test transitions around the point where all pixels can illuminate, and show both requested brightness and actual pixel density in the simulator. The density is an average spatial light-output approximation, subject to hardware, diffusion and visual perception.

## 6. Interchangeable output adapters

Define the renderer/output boundary independently of WLED, DDP, UDP, or Home Assistant. The geometry and effects produce a logical frame. The renderer applies brightness/calibration and maps it into contiguous controller-local pixel buffers using stable controller IDs. Output adapters receive these buffers and handle the device-specific serialization, addressing on the network, communication lifecycle and delivery. A strip mapping remains tied to its logical controller ID across a transport change.

Start with this small structural interface. Exact signatures can follow implementation needs:

```js
class VirtualOutput {
  sendFrame(pixels) { this.frame = pixels; }
  close() { this.frame = new Uint8Array(); }
}
```

Instantiate the adapter with its controller settings (address, pixel count and channel format). The upstream frame is an immutable byte buffer in controller pixel order. Keep adapter-specific details, including packet counters, offsets and device validation, inside the adapter. Use a simple dictionary of constructors keyed by adapter type. Configure each controller independently. If a protocol needs an explicit connection, open it in that adapter; extend the shared contract when another concrete implementation needs the operation.

Use a bounded latest-frame slot per output if a send might block. An unavailable or slow output cannot stall the animation clock or cause frames to accumulate. One task per output is sufficient when asynchronous delivery requires it. Emit send errors and available device health separately. The implemented adapter registry uses `ddp` and `virtual`, and keep the strip mapping keyed to the stable controller ID when switching adapters. Validate changes before applying them, then release the old sender before starting the new one.

### First implementation: WLED/DDP

The implemented DDP adapter uses UDP unicast (WLED port 4048), the 10-byte version 1 header, RGB8, 1,440-byte payload chunks, per-packet sequence numbers 1–15, byte offsets and the push flag on the final datagram. Each controller receives a complete frame padded with black for unused addresses. An output slot retains at most one in-flight frame and one replacement. The hardware dialog uses WLED's read-only JSON info interface to compare firmware, count and realtime status. A separate DDP identify sequence lights the selected address briefly. Start with RGB. Validate RGBW support and physical white-channel behavior for the actual firmware/strip before enabling RGBW; alternative output adapters can implement other protocols.

At 18 m total strip length and 60 addressable pixels/m there are 1,080 pixels. If both ceiling edges run the full 18 m, there may instead be roughly 2,160. At 30 frames/s, 2,160 RGB pixels produce 194,400 bytes/s (about 1.56 Mbit/s) before transport overhead. The traffic estimate does not guarantee frame rate: controller type, parallel outputs, strip refresh time, Wi-Fi coverage and packet loss matter. Benchmark the actual controller(s) at 20–30 FPS first. Provide configurable frame rate, latest-frame-only backpressure and keepalives for unchanged frames when real-time control remains active.

Use a finite WLED realtime timeout and a commissioned fallback preset with safe steady illumination or a known idle mode. Determine which brightness/gamma settings WLED applies to realtime streams and verify the host and controller agree. Preserve the existing WLED electrical power limit. Establish one owner for each controller's pixel frame; user automations should target the managed light while automatic mode controls it. Provide explicit relinquish/manual mode and configure restoration across clean shutdown, network loss and crashes. Since UDP is unacknowledged, report transmitted frames and separate controller reachability, rather than describing send success as confirmed light output.

References: [WLED DDP](https://kno.wled.ge/interfaces/ddp/), [realtime settings](https://kno.wled.ge/features/settings/), [WLED Home Assistant integration](https://www.home-assistant.io/integrations/wled).

## 7. Visual editor and observability

Editor view: pan/zoom and snap-to-grid canvas, editable floor polygon with meter ruler, strip paths drawn in their actual positions, controller/index color overlays and sensor markers with editable footprints. Forms in a side inspector for coordinates, distances, direction and input entity selection. Add a simple calibration workflow for mapping endpoints and validating orientation. Keep draft changes separate from the active layout, with apply/discard controls. Add undo/redo if the basic editing workflow needs it.

Simulation view: selects an effect and profile, clicks on sensors to trigger motion, plays/pauses/restarts at adjustable times, and shows the actual per-pixel output including sparse masks. A switchable heatmap visualizes propagation distance or arrival seconds. Hardware output is disabled in local simulation unless explicitly enabled as a commissioning action.

Diagnostics view: recent sensor events, active holds, resolved profile and rule, commanded brightness, sparse density, controller reachability, frame timing, packet/frame send errors, and layout validation warnings. Keep a bounded event list with timestamps and allow simple export with the layout if event replay is needed. This answers questions such as why one corner lit later or why night mode did not activate.

## 8. Home Assistant app deployment

The same project tree is a Supervisor-buildable app. The Dockerfile uses a multi-architecture Node Alpine image and installs only production dependencies. On HA OS, the service binds to the internal ingress port and trusts only connections from the Supervisor peer. All UI resources and requests are relative to the ingress path. The app uses `SUPERVISOR_TOKEN` with `ws://supervisor/core/websocket` and requests the optional broker details from `/services/mqtt`. Credentials discovered from the Supervisor remain in memory. Users with an external broker can override automatic MQTT discovery in the editor.

The app stores drafts and applied installations under `/data/luminpath`, with atomic writes and a stable discovery ID. Standalone editor persistence remains browser-local. In HA app mode the **Save layout** operation writes a server-side draft, so a fresh browser can retrieve it and HA backups preserve it. Applying automation also saves the current draft. The local app source ZIP includes a `repository.yaml` and the `luminpath/` app folder, and can be copied to the HA local app directory or hosted in a Git repository.

## 9. Suggested stack

The first milestone uses browser-native SVG and JavaScript ES modules. The HA milestone adds the established MQTT.js library for broker connectivity and uses the native Node.js WebSocket client. The pure geometry, activity, rendering and output modules run in browser or Node.js, which keeps the eventual hardware service on the same core code as the offline simulator. The provided Node.js HTTP server serves the editor; as the next milestone moves rendering into the service, the Node.js standard library supplies UDP sockets, timers and file storage. Introduce a targeted WebSocket library or geometry dependency only where necessary. Use Node's built-in test runner for deterministic tests.

The offline editor and controller configuration use browser local storage and JSON exports. In the hardware milestone, the service owns the active rendering loop and exposes a small local HTTP command/status API. The browser explicitly starts a commissioning session, receives snapshots, and issues motion or settings commands. A heartbeat lease stops sending if the commissioning browser disappears. The unattended HA runtime now loads its saved installation from an atomic local configuration file, receives motion state directly through the authenticated HA WebSocket, and continues independently of the commissioning lease. It releases stale occupied sources on disconnect and rereads state on reconnect. MQTT discovery exposes controls and diagnostic entities; the editor can monitor or stop the active installation. HA automations select profiles based on time, lux or other conditions, which avoids duplicating HA’s rule engine.

A single running process is sufficient for the proposed installation. Start with one layout and multiple controllers, then add additional layouts if required. No cloud dependency.
