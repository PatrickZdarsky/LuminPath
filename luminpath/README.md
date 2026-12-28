# LuminPath

Working name for a local, spatial lighting controller for addressable LED installations.

## Project goal

Draw a floor plan, place LED strips and motion sensors in it, and configure how light travels through the physical space. Existing WLED controllers drive the LEDs. Home Assistant supplies sensor states, schedules and automation controls.

The first installation is an approximately 18 m S-shaped apartment hallway with ceiling-corner strips and several motion detectors. Its actual dimensions, strip lengths, wiring and sensor coverage still need measuring.

## Proposed design

- A 2D floor plan in meters with walls, openings and variable-width walkable areas.
- Physical strip paths with explicit controller/LED-index mapping, including reversed runs and both sides of a corridor.
- Motion sensor placement and optional detection footprints, linked to Home Assistant entities.
- A wall-aware propagation engine that calculates distances through the room.
- Replaceable effects that consume geometry and sensor activity. Spatial waves from rapid successive or simultaneous detections grow independently and merge seamlessly into a single lighting scene.
- Time, illuminance and Home Assistant entity-based brightness profiles, including stable sparse-pixel dimming below the usable minimum LED intensity.
- A visual editor with a live view, hardware mapping and diagnostic event history.
- Interchangeable output adapters, WLED via DDP, ESPHome via DNRGB and a virtual output. Home Assistant app (formerly add-on) packaging provides installation and ingress, with a standalone container also supported by the design.

```mermaid
flowchart LR
    S[Motion and other HA entities] --> I[Input adapter]
    U[Floor-plan editor] --> G[Geometry and pixel map]
    G --> E[Effect engine]
    I --> E
    P[Schedule and brightness policy] --> E
    E --> R[Frame renderer]
    R --> V[Live preview]
    R --> W[WLED via DDP]
    R --> ESH[ESPHome via DNRGB]
    H[HA automation controls] --> P
```

## Implementation principles

One service, one rendering loop, one configuration file. Prefer ordinary functions and data structures, with small explicit extension points for effects and hardware protocols. The live view reads the latest RGB frames sent by each output. Use Home Assistant for entity states and automation instead of duplicating its infrastructure. Add dependencies or new subsystems only when the working implementation needs them.

## Planning documents

- [Architecture and effect design](docs/architecture.md)
- [Implementation roadmap and installation survey](docs/roadmap.md)

## Install in Home Assistant OS

The project includes a buildable Home Assistant app (formerly add-on) for 64-bit AMD64 and ARM64 systems. It uses authenticated ingress, appears in the sidebar when enabled, and automatically connects to Home Assistant with the Supervisor token. It also reads the registered Supervisor MQTT service when available; an external broker can still be configured through the editor. The app persists both draft and applied layouts in its private `/data` directory.

### Local installation from ZIP

1. Download `dist/luminpath-ha-addon-0.2.0.zip` (or create it with `npm run package:ha` from this project).
2. Extract the archive. Copy **the entire `luminpath` folder** to your HA **`local_apps`** network share via the Samba share app, or `/local_apps` through Terminal & SSH. On older HA versions this folder is named `addons` or `/addons`. The resulting path must be `local_apps/luminpath/config.yaml`, without an extra nested directory. The archive's root `repository.yaml` is for optional Git repository distribution; you only need the inner app folder for local installation.
3. In HA, go to **Settings → Apps → Install app** (older versions: Settings → Add-ons → Add-on Store). Refresh or select **Check for updates** from the store menu. Find **LuminPath** under Local apps/add-ons and install it. The Supervisor builds the image for your CPU using the included Dockerfile, so a first installation requires internet access to Docker Hub and npm.
4. Start LuminPath and enable **Show in sidebar**. Open the **LuminPath** sidebar entry (or **Open Web UI**). In its Home Assistant dialog, verify the automatically managed connection and MQTT status.
5. Create or import your layout, select HA entities, set up WLED or ESPHome controllers in **Hardware**, and **Save layout**. Start unattended automation via **Home Assistant → Apply layout & start**. See [DOCS.md](DOCS.md) for commissioning details.

If you have a plan in the standalone editor, export it as JSON and import it into the app. No token is needed in the app. To update a local installation, replace the source folder with a newer version and rebuild/update in the HA app store. Keep the slug `luminpath` so the Supervisor preserves its private data. The ZIP also contains `repository.yaml`, so its extracted tree can be hosted as an app repository if you later want URL-based installation. For store installation and updates, use the [GitHub repository](https://github.com/PatrickZdarsky/LuminPath).

The app accepts HTTP requests only from the Supervisor ingress peer. No HTTP port is published on the HA host. The server process runs without root privileges after initializing private storage. For more information see the official [local app installation guide](https://contributors.home-assistant.io/apps/first-app/), [ingress](https://contributors.home-assistant.io/apps/guides/ingress/) and [Supervisor communication](https://contributors.home-assistant.io/apps/guides/communication/).

## Run the editor

Requires Node.js 22 or newer. Install dependencies once (the MQTT client is used for Home Assistant discovery; the editor and renderer use native JavaScript).

```sh
npm ci
npm start
```

Open [http://localhost:4173](http://localhost:4173). The example loads immediately with two ceiling-edge strips (2,160 addressable pixels), including a 0.6 m wired gap, four motion sensors and an adjustable S-shaped floor plan.

- Link a sensor and start HA automation to see the live output. Virtual controllers allow testing with real HA events before connecting strips.
- Change the effect, wave speed, rise/hold/release timing, or brightness profile in the inspector. Night mode demonstrates the stable sparse-pixel mask. The display makes very dim pixels visible for debugging.
- Use **Distance map** to inspect the shortest-path field for the last selected sensor.
- Under **Edit layout**, select an edge and use **+ Corner** to split it, or select a vertex and use **− Corner** (or Delete). Add rectangular recesses/extensions and remove steps using the inspector. With 90° snap active, removing a bend may remove an adjacent bend to preserve right angles.
- Click a dimension label to enter an exact wall or strip-segment length in meters. During drawing, enter **Next segment length** and click in the desired direction. The editor displays measured lengths, including the lengths of uneven hallway walls. Dimensions can be hidden from the toolbar.
- Select a strip to see data direction arrows, reverse its address order, and edit its illuminated chunk. **Add wired chunk** lets you draw the next lit run from its data input to its output, with a dashed gap to the previous run. A gap uses no LED addresses; spatial distances through the floor plan still determine arrival times. Each chunk has an independent pixel count and path, and the strip shares one controller and continuous address range.
- Drag orthogonal wall edges, corner handles or sensors; draw new floor polygons, obstacles and strip paths. Use **New empty plan** in the floor inspector to start from scratch. Geometry and mapping errors are shown before applying a layout.
- Save to this browser or export/import a JSON file to transfer floor plans and effect settings.

## Connect ESPHome

See [ESPHome setup](DOCS.md#esphome-output) for the addressable light configuration and commissioning steps. Choose **ESPHome / DNRGB** in Hardware. ESPHome and WLED can run side by side in one layout.

## Connect WLED and send a live animation

See [WLED handover and white balance](DOCS.md#wled-handover-and-white-balance) for setup on tunable-white strips and restoring normal WLED operation.

1. In WLED, configure the actual addressable LED count and pixel mapping. In **Sync settings → Realtime**, enable UDP realtime reception, use a finite timeout (for example 2–3 seconds), and check main-segment-only, LED map and realtime offset settings against the layout. Choose a known normal-mode preset for fallback. Preserve the controller's existing power limit. For LuminPath-controlled brightness, verify how WLED applies its realtime brightness and gamma settings. [WLED realtime settings](https://kno.wled.ge/features/settings/)
2. In LuminPath, open **Hardware**. Each controller ID referenced by a strip has its own output adapter. Select **WLED / DDP** and enter its hostname or IPv4 address, physical pixel count, UDP port (WLED default `4048`) and HTTP port (normally `80`). Multiple strips/chunks on one controller share its address space. Leave other controllers on **Virtual output** when testing just one device.
3. Click **Read device info** to compare the actual advertised LED count, firmware and current realtime mode. If needed, adopt the reported count and adjust the layout. Click **Identify LED** to send a single low-level index for two seconds and confirm the wiring direction. These actions run only when selected. The DDP stream owns the full configured address range; unmapped LEDs receive black.
4. Set the output rate (start with 20–30 FPS), apply hardware settings and start automation through **Home Assistant**. The live view follows the RGB frames sent by each controller.
5. Check packet counters and errors in **Hardware**. UDP has no delivery acknowledgement. Use **Stop automation** to release the controllers for their fallback modes.
6. Use **Apply settings** to configure without sending and **Save layout** to persist controller settings in your browser. Export/import also carries controller definitions. Start streaming explicitly after loading any layout.

The DDP adapter uses protocol version 1, RGB8, payload chunks of 1,440 bytes (480 pixels), byte offsets, a wrapping sequence counter and the push flag on the last datagram of each frame. See the [DDP specification](https://www.3waylabs.com/ddp/) and [WLED DDP interface](https://kno.wled.ge/interfaces/ddp/). The first implementation sends RGB; independent RGBW white-channel rendering and on-device calibration remain to be verified on actual hardware. The service defaults to loopback access for commissioning.

## Connect Home Assistant manually (standalone service)

The Home Assistant app automatically configures its own HA connection. For the standalone service, LuminPath uses the Home Assistant WebSocket API for sensor states and MQTT discovery for the controls exposed to Home Assistant. A broker is optional for the sensor connection. To receive the managed controls in HA, configure the [Home Assistant MQTT integration](https://www.home-assistant.io/integrations/mqtt/) with the same broker as LuminPath.

1. In Home Assistant, open your user profile and create a long-lived access token. Open **Home Assistant** in LuminPath, enter the HA base URL (such as `http://homeassistant.local:8123`) and the token, and click **Connect / save**. Wait until the connection shows its available entity count. The backend connects to the [Home Assistant WebSocket API](https://developers.home-assistant.io/docs/api/websocket/).
2. In **Edit layout**, select a motion sensor marker. Search by entity name or ID, then select the entity directly from the picker. Normal motion, occupancy and presence binary sensors use **Active state (occupancy)** with active state `on`. Other state-based sensors can use a configured active state, and event entities can use **State change (event)**. The entity ID is part of the layout. Occupied sensors keep their own wave alive until they clear, then use the existing hold/release timing. A disconnect or unavailable state releases the occupied source and reconnect synchronizes the current state.
3. In the **Home Assistant** dialog, optionally enter your MQTT broker URL (for example `mqtt://homeassistant.local:1883`), username and password. Click **Connect / discover**. LuminPath publishes a device with stable IDs, retained discovery/state and availability topics. The broker-backed HA discovery integration creates the entities automatically.
4. Configure the strips/controllers in **Hardware** and use **Apply settings**, leaving controllers virtual if testing HA alone. In **Home Assistant**, click **Apply layout & start**. The layout, active settings and enabled status are saved by the server, and the renderer switches to unattended HA-driven operation. Closing or refreshing the browser will not stop automation. The service must stay running; if restarted it reloads the enabled installation. **Live view** automatically shows the active plan. Use **Edit layout** to revise the draft while automation continues, then apply when ready. Use **Stop automation** to release the outputs.

### Entities discovered in Home Assistant

| Entity | Purpose |
| --- | --- |
| Managed light | On selects manual steady lighting, off disables lighting; standard RGB and brightness controls |
| Lighting mode | `auto` (motion-driven), `manual` (steady light), `off` (black output while retaining ownership) |
| Override | `OFF` keeps the strip dark, `ON` holds the current brightness and color, and `Automatic` resumes motion control. This selector stays synchronized with Lighting mode. |
| Brightness profile | Named brightness and color presets from **Live view → Edit profiles**, plus `custom` for manual settings |
| Spatial effect | `flood` or `ripple` |
| Brightness percentage | Exact 0–100% in 0.1% increments for deep dimming, independent of HA's 8-bit light slider |
| Wave speed, front fade, hold time, release fade, event duration | Adjust the animation from HA |
| Minimum LED level, maximum LED spacing | Configure sparse dimming |
| Each layout sensor | Read-only motion binary sensor for occupancy or motion event for state changes. Select the original HA source in the inspector. |
| HA connection, active motion sources, output errors | Diagnostic entities |

Use the mode selector to resume automatic motion after a manual light or off command. The default night profile sets 0.1% and keeps the configured sparse-mask behavior. Set each profile’s brightness and warm-to-cold white temperature or RGB color in the editor. Saving updates the MQTT selector and any active profile immediately. For time windows, sun elevation or other conditions, create HA automations to select a brightness profile or set the precise brightness number. For example, an HA automation triggered at 23:00 can select `night`, and another at 07:00 can select `day`. Lux sensors, helper switches and other HA conditions can be included using Home Assistant's normal automation editor. This keeps policy in the existing home automation system.

The local configuration file defaults to `.data/config.json` under the project, or set `LUMINPATH_DATA_DIR` to choose another persistent directory. HA access tokens and MQTT passwords are stored there with restricted file permissions and are never included in the editor's layout exports or status API. Keep the service reachable to HA/WLED on the local network. The development editor binds to loopback by default. The Home Assistant app supports automatic startup and sidebar ingress. Standalone operation remains available for development.

The service renders the lighting. The browser displays the latest successful send per controller, with dim colors brightened for visibility. Pixel counts and mean output use the transmitted bytes.

The grid has a 5 cm resolution and supports up to 20,000 mapped pixels. Accurate measurements and commissioning are required before modeling the real apartment. The provided hallway is illustrative.

Run the deterministic core, UDP loopback, mock HA WebSocket and local MQTT broker integration tests with:

```sh
npm test
```
