# LuminPath

LuminPath is a local spatial lighting controller for addressable LED strips. Model a hallway or room, position motion sensors and illuminated strips, then render effects that follow the floor geometry. WLED devices receive DDP RGB frames and ESPHome devices receive DNRGB RGB frames.

## First launch

1. Start the LuminPath app and enable **Show in sidebar** on its Home Assistant app page. Open **LuminPath** from the sidebar or choose **Open Web UI**.
2. Open **Home Assistant** in the editor. The Supervisor manages the API connection automatically. Wait for the available entity count. No long-lived access token is required.
3. If an MQTT broker app is installed and available to the Supervisor, LuminPath discovers its connection details automatically. Ensure Home Assistant's MQTT integration uses that broker. If no service is available, enter a broker URL and credentials in LuminPath; sensor input works independently of MQTT. Use **Use Supervisor MQTT** to return to automatic discovery after manually configuring a broker.
4. Open **Edit layout** and draw your floor plan. Select each sensor and choose the corresponding Home Assistant entity in the inspector. Use active-state triggering for binary motion/occupancy sensors and state-change triggering for event entities. Save the layout to the app's persistent storage.
5. For ESPHome, follow the setup below. For WLED, under **Hardware**, select **WLED / DDP** for each physical controller and enter its reachable IP address or hostname and real LED count. Use **Read device info** and **Identify LED** to check the configuration. Use virtual controllers to test with HA sensors before connecting strips.
6. For WLED, configure WLED's UDP realtime reception and a finite realtime timeout, with a known fallback mode. Start live output only when ready to test hardware. The default DDP destination port is 4048. [WLED realtime settings](https://kno.wled.ge/features/settings/)
7. Under **Home Assistant**, choose **Apply layout & start** to enable unattended automation. Closing the sidebar does not stop it. **Live view** automatically shows the active layout and the latest RGB data sent per controller. **Edit layout** opens the draft while automation continues. **Stop automation** releases the stream. The applied installation resumes on app restart if enabled.

## Controllers and strips

Use **+** beside **Controllers** to add a controller. Name it, choose an output and select **Apply controller**. Select a strip and choose its controller from the dropdown. For multiple strips sharing an output, use distinct LED address ranges. Renaming a controller updates its assigned strips. Remove a controller after moving its strips elsewhere. Use **Save layout** to keep the draft and **Apply layout & start** to activate it.

## Motion timing

Home Assistant automation sends 5 frames per second between waves to keep realtime output active. Motion wakes the renderer immediately and restores the configured **Active frame rate** through the release fade. **Target rate** in Live view shows the current rate. For WLED, use a realtime timeout comfortably above the 200 ms idle interval.

In **Live view → Motion events**, trigger a Home Assistant sensor while the DDP outputs are black. The event row shows the first controller to finish sending a frame with any nonzero RGB byte. The total starts at Home Assistant's event timestamp and depends on synchronized clocks. The local time starts when LuminPath receives the WebSocket message. Only local time appears if the timestamp is missing or ahead of the receiving clock.

Wait for the lights to go dark before repeating the test. The log flags already-lit outputs and overlapping motion. UDP send completion measures the add-on's output and excludes sensor detection, network delivery to WLED and physical LED response.

## WLED handover and white balance

During unattended automation, LuminPath checks each WLED controller's `/json/info` every 10 seconds. Two consecutive `live: false` readings recreate that controller's UDP socket between frames, resetting the DDP sequence and resolving its hostname again. Recovery attempts are at least 60 seconds apart. A failed HTTP check or missing status does not trigger a reset. **Hardware** shows the last status, socket reset count and latest reset time for the current session. Realtime status indicates reception of a live stream, without identifying which sender supplied it.

LuminPath reads WLED device information and sends temporary RGB frames over DDP. It does not flash firmware, edit presets or change WLED settings. Before changing settings, download the configuration and presets under **Config → Security & Updates → Backup & Restore**. Keep the existing firmware and preset for the old hallway effect.

Under **Sync Interfaces → Realtime**, enable **Receive UDP realtime** and use a finite timeout such as 2500 ms. WLED's 65000 ms setting holds the last frame indefinitely. Pause any competing sender while testing. To return to normal WLED operation, choose **Home Assistant → Stop automation** in LuminPath and wait for the timeout. The LuminPath **off** mode streams black frames and keeps control. If needed, reselect the old preset and restore any WLED settings you changed. [WLED settings](https://kno.wled.ge/features/settings/)

For sparse night lighting, enable **Force max brightness** and **Disable realtime gamma correction** under **Sync Interfaces → Realtime**. This lets LuminPath control the brightness of each pixel. At 0.5% brightness with a 1% minimum, every other LED receives the minimum level once the wave reaches full intensity. [WLED realtime settings](https://kno.wled.ge/features/settings/)

The white slider sends an approximate RGB equivalent of the selected temperature. On compatible warm/cold white hardware, check **LED Preferences → Color & White → Calculate CCT from RGB** and the output's automatic white-channel setting. The controller must convert RGB to its white channels. Test warm and cold at moderate brightness first. RGB quantization can change the tint at very low levels. [WLED color and white settings](https://kno.wled.ge/features/settings/#color-white)

## ESPHome output

Add the top-level `wled:` component and append the effect below to your existing addressable light. Keep your existing platform, pin, LED count and other effects. This is a configuration fragment. [ESPHome WLED effect](https://esphome.io/components/light/#wled-effect)

```yaml
wled:

light:
  - platform: esp32_rmt_led_strip
    # Keep your existing light settings here
    effects:
      - wled:
          name: LuminPath
          port: 21324
          blank_on_start: true
```

1. Install the updated ESPHome firmware. Turn on the light and select the **LuminPath** effect. Keep it selected while streaming. An HA automation can select it after a device restart.
2. In LuminPath **Hardware**, choose **ESPHome / DNRGB** for the relevant controller. Enter the device IP, the light's addressable LED count and matching UDP port (default 21324). Use a separate port for each light on the same ESPHome device.
3. Use **Identify LED** to check the physical address. Use **Apply settings** and **Save layout**, then apply HA automation. The ESPHome receiver accepts RGB frames in blocks of up to 480 pixels from LuminPath. A missing section of strip takes no addresses.
4. After the last packet the effect blanks the strip in about one second. To resume a different ESPHome effect, select it on the device. [ESPHome receiver implementation](https://api-docs.esphome.io/wled__light__effect_8cpp_source)

## Home Assistant controls

Use the same broker in LuminPath and the Home Assistant MQTT integration. If you need a broker, install and start the official Mosquitto broker app and configure the discovered MQTT integration. Check that MQTT shows connected in LuminPath. Find the device under **Settings → Devices & services → MQTT → Devices → LuminPath**. Controls become available when automation starts.

Each marker in the applied layout gets its own read-only entity. In **Edit layout**, select the original detector as the source. No forwarding automation is needed. **Active state** publishes a motion binary sensor that mirrors the configured active state, including in manual and off modes. It clears when the source clears, before the lighting hold and fade finish. **State change** publishes a motion event for each change between valid states. Missing, unlinked or unavailable sources show as unavailable. Renaming a marker preserves its identity. Removing it and applying the layout removes its MQTT entity.

In **Live view → Light profile → Edit profiles**, set a name, brightness and white temperature for each profile. Choose **RGB** for a full-color strip. Add profiles with **+ Add profile** and choose **Save profiles**. The app stores profiles separately from layout files. Changes to the active profile apply immediately. The HA **Brightness profile** selector updates automatically over MQTT. The initial options are `day`, `evening` and `night`. The reserved `custom` option represents manual settings. Renaming or deleting a profile changes its HA option. Update any automation that references the old name. Use **Brightness percentage** for exact levels down to 0.1%. These controls preserve the current lighting mode. Applying a layout while automation is running keeps the current controls. Other writable controls include lighting mode, effect, speed, front fade, hold time, release fade, event duration, minimum LED level and maximum LED spacing. The connection, source count and output errors are diagnostics. The HA light's ON action selects manual illumination and OFF disables lighting. Choose **auto** to resume sensor-driven effects. Use HA automations to choose a profile or percentage based on time windows, sun elevation or other conditions.

### Local sensor boost

In **Edit profiles**, set the hallway brightness to 0.5% and enable **Local sensor boost** on the desired profile. Choose the entrance marker and set its peak brightness and reach. For example, 8% and 2 m gives full brightness up to 1.5 m, then fades to the hallway level at 2 m. The reach follows walking distance around walls. Only this sensor adds the boost, using its own hold and fade. Other sensors still run the regular effect at the profile brightness. Select the profile from HA in auto mode. If the marker is removed, the boost stays inactive until you choose another.

## Storage and upgrade

The app stores draft plans, applied configuration, MQTT settings and stable discovery IDs in `/data/luminpath/config.json`. Backups of the app include this directory. The Supervisor-provided HA token and auto-discovered MQTT credentials are used in memory and refreshed on startup instead of being stored in layout exports. Keep manual MQTT credentials in the protected app storage. Replacing the source folder and rebuilding does not change the app's private data as long as its slug stays the same.

The app uses authenticated Home Assistant ingress only and exposes no host HTTP port. WLED, ESPHome and any external MQTT broker must be reachable from the Home Assistant app network; use controller IPs if local hostnames cannot be resolved.

## Troubleshooting

- If MQTT discovery is unavailable, install/configure the MQTT integration and a broker, or specify an external broker in the editor. LuminPath retries Supervisor service lookup periodically.
- If device information shows the wrong pixel count, adjust the WLED mapping or the floor-plan strip addresses before sending.
- If a controller doesn't respond to its hostname, try its IPv4 address. DDP transmission counters indicate local UDP transmission; use WLED device info and physical observation to confirm delivery.
- If the editor does not appear, verify the app is running and enable Show in sidebar. Inspect its log on the app page for startup errors.

This is the experimental app version. A real HA/WLED installation still needs commissioning to verify timings, channel mapping and fallback behavior.
