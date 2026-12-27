# LuminPath

Model a hallway, link motion sensors and stream spatial lighting effects to WLED or ESPHome.

[Add LuminPath to Home Assistant](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2FPatrickZdarsky%2FLuminPath)

1. Add the repository above or paste `https://github.com/PatrickZdarsky/LuminPath` into **Settings → Apps → Install app → Repositories**.
2. Install **LuminPath**, start it and enable **Show in sidebar**. Supervisor builds the app on your HA OS device. The initial build downloads Node and npm dependencies.
3. Open the editor. Home Assistant connects automatically. Select sensor entities, configure controllers under Hardware and choose **Apply layout & start**. See the [setup guide](luminpath/DOCS.md).

For updates, keep the same repository URL. Use **Check for updates** in the store or enable automatic updates on the app page. The app keeps its data under `/data`. If migrating from a local installation, export your layout and stop the local app before importing it into the repository installation. The two installations have separate storage.

## Development and updates

Run `npm ci --prefix luminpath`, then `npm test` or `npm start` from the repository root. See the [project guide](luminpath/README.md).

For a release, add notes to [CHANGELOG.md](luminpath/CHANGELOG.md), then run `python3 luminpath/scripts/release.py 0.2.1` with the next version. Review and commit the changes and push to main. Home Assistant checks the version in `luminpath/config.yaml`. The release command also updates both npm manifests and runs the tests.
