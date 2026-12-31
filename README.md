# ChipCAD

<p align="center">
  <a href="https://github.com/chippybrown/chipcad/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/chippybrown/chipcad?style=for-the-badge&logo=github&label=Latest%20release"></a>
  <a href="LICENSE"><img alt="License: MIT OR Apache-2.0" src="https://img.shields.io/badge/License-MIT%20OR%20Apache--2.0-blue?style=for-the-badge"></a>
  <img alt="Built with Rust" src="https://img.shields.io/badge/Built%20with-Rust-orange?style=for-the-badge&logo=rust&logoColor=white">
  <a href="https://github.com/chippybrown/chipcam"><img alt="Pairs with ChipCAM" src="https://img.shields.io/badge/Pairs%20with-ChipCAM-6f42c1?style=for-the-badge"></a>
</p>

<p align="center">
  <b><a href="https://github.com/chippybrown/chipcad/releases/latest">⬇️ Download the latest ChipCAD for Windows</a></b>
  &nbsp;·&nbsp;
  <a href="#build-from-source-linux-macos-or-windows">Build from source</a>
  &nbsp;·&nbsp;
  <a href="CONTRIBUTING.md">Contribute / fork</a>
</p>

**Free, open-source, local-first 3D CAD for makers, woodworkers, cabinetmakers and CNC shops.**

ChipCAD runs on your own computer: a small Rust server built on [SolidCraft's](https://github.com/tangency-labs/solidcraft) open-source B-Rep kernel, with a browser UI you open at `http://127.0.0.1:7843`. No account, no cloud, no subscription, no paywall.

It blends the parts people love from the big CAD apps and fixes the friction they live with:

- **SketchUp-style speed:** click a face and Push/Pull it, with SketchUp-style snapping (inference) and direct edge and corner picking.
- **Onshape / Fusion 360-style precision:** real B-Rep solids, typed exact dimensions, live previews computed by the kernel, and a per-part **Part Steps** history you can roll back and edit.
- **Made for the shop:** CNC dogbone joinery, material swatches (birch ply, MDF, walnut…), scaled 2D drawing sheets with cut lists, and exports that drop straight into CAM and slicers.

ChipCAD is part of **Cormeg's open-source shop software** and is designed to pair with **[ChipCAM](https://github.com/chippybrown/chipcam)**, our free CNC nesting and toolpath app.

> **Early software.** ChipCAD is moving fast (v0.1.x; latest release **v0.1.42**). Save often, keep copies of important `.chipcad.json` projects, and please [report bugs](https://github.com/chippybrown/chipcad/issues).

![ChipCAD with several projects open as tabs, showing a 28-part CNC shop cabinet with dogboned joinery](docs/screenshots/chipcad-project-tabs.png)
*Several projects open side by side as tabs. Here: a 28-part CNC shop cabinet with dogboned joinery, dimensions and labels.*

## Screenshots

| | |
| --- | --- |
| ![Right-hand View panel with labels, measurements, display options and saved scenes](docs/screenshots/chipcad-view-scenes.png) | ![Visual picture-card hardware catalog](docs/screenshots/chipcad-catalog-visual.png) |
| **View & Scenes panel (right side):** show or hide labels, measurements, edges and the origin axes, jump to standard views, and save named scenes with **+ Capture**. | **Visual Hardware Catalog:** browse bolts, hinges, slides, knobs and more by picture, then insert a 3D model. |
| ![Bolts and Screws category in the catalog](docs/screenshots/chipcad-catalog-bolts.png) | ![28-part cabinet with dogboned joinery](docs/screenshots/chipcad-cabinet-iso.png) |
| **Catalog drill-down:** pick a hardware type such as Hex Head Bolt or Wood / Cabinet Screw. | **CNC cabinet:** 28 parts, two drawers, two swing doors and dogboned mortise slots. |

## Free to use

ChipCAD is **free to download, use, modify, and fork**. The source is on GitHub under **MIT OR Apache-2.0**. There is no account, no trial clock, and no paid unlock. You may use it at home or in a shop, including commercial work.

You may redistribute ChipCAD if you keep the license files (`LICENSE`, `LICENSE-MIT`, `LICENSE-APACHE`) and the attribution in `NOTICE`.

## CNC safety

ChipCAD is provided **AS IS**, with **no warranty**. See [LICENSE-MIT](LICENSE-MIT) and [LICENSE-APACHE](LICENSE-APACHE).

ChipCAD is CAD software. It does not run your machine. If you export STEP, DXF, SVG, or other files for CNC, laser, or 3D printing:

- Always verify toolpaths in CAM (for example [ChipCAM](https://github.com/chippybrown/chipcam) or your usual CAM app) before cutting.
- Air-cut or dry-run the first job with the spindle or laser off, or well clear of the work.
- **You are responsible for machine safety**, workholding, feeds and speeds, and for checking that the exported geometry matches the part you intend to make.

A bad export, a missed dogbone, or a units mix-up can crash a tool or scrap a sheet. Treat every first cut as a prove-out.

## Quick Start (Windows)

The latest release is **v0.1.42**. Always take files from the **[latest release](https://github.com/chippybrown/chipcad/releases/latest)** page.

### Option 1 (recommended): Setup installer

1. Download **`ChipCAD-Setup-vX.Y.Z.exe`** from the latest release and double-click it.
2. Click through the per-user setup wizard. It installs into `%LOCALAPPDATA%\ChipCAD` (no administrator prompt) and can:
   - Create a Desktop shortcut (on by default)
   - Start ChipCAD automatically when Windows starts (optional; runs quietly in the background)
   - Launch ChipCAD on the final screen
3. ChipCAD is added to the Start Menu, including **Uninstall ChipCAD**.

To remove it later, use **Settings → Apps → Installed apps → ChipCAD → Uninstall**, or **Uninstall ChipCAD** in the Start Menu.

### Option 2: Portable zip

1. Download the Windows zip (`ChipCAD-vX.Y.Z-windows-x64.zip`) from the latest release.
2. Right-click the zip → **Extract All...** and unzip it anywhere, for example `C:\ChipCAD`. You get a `ChipCAD` folder with `chipcad.exe`, the `web` folder, the launchers, and the license files.
3. Double-click **`Start-ChipCAD.bat`**. ChipCAD starts in a minimized window and opens in Chrome, Brave or Edge at `http://127.0.0.1:7843`.
4. Optional: double-click **`Create-Desktop-Shortcut.bat`** once to put a ChipCAD icon on your Desktop.

The portable zip needs no installer and no admin rights, and writes nothing to the registry. Everything runs locally, so no internet connection is needed to model.

> **About the Windows "protected your PC" message:** ChipCAD is free open-source software and isn't code-signed yet, so Windows SmartScreen may warn you the first time. That's normal for unsigned open-source apps. Click **More info → Run anyway**. If Windows blocked the zip or installer itself, right-click the file → **Properties** → tick **Unblock** → **OK**, then run it.

### Updating

Starting with **v0.1.40**, the version button in the top-right of ChipCAD shows the running version and checks **GitHub Releases** (on startup and every 30 minutes). When a newer release is published, it turns blue and reads **Update vX.Y.Z**. Click it, then **Install Update & Restart**. ChipCAD downloads the new Windows zip from GitHub, replaces `chipcad.exe` and the `web` folder (keeping backups as `chipcad.exe.bak` / `web.bak`), restarts, and reloads the browser tab.

If you are on a version before v0.1.40, install the latest Setup or zip once by hand. After that, updates are one click.

Portable installs can also be updated by hand:

1. Save your work (projects are `.chipcad.json` files, normally in `Documents\ChipCAD`).
2. Close ChipCAD (close the minimized `chipcad.exe` window).
3. Download the newest zip from the [latest release](https://github.com/chippybrown/chipcad/releases/latest) and extract it over your `ChipCAD` folder.
4. Start ChipCAD again with `Start-ChipCAD.bat`.

### Uninstalling

- **Setup install:** use Windows **Installed apps**, or **Uninstall ChipCAD** in the Start Menu.
- **Portable zip:** close `chipcad.exe`, delete the Desktop shortcut if you made one, and delete the `ChipCAD` folder.

Copy any `.chipcad.json` projects you want to keep from `Documents\ChipCAD` (or the projects folder you chose in Settings) first.

## Platform Support

| Platform | Status |
| --- | --- |
| **Windows (x64)** | ✅ Ready: download the Setup installer or portable zip from the [latest release](https://github.com/chippybrown/chipcad/releases/latest). |
| **Linux** | 🛠️ Build from source (below). |
| **macOS (Apple Silicon & Intel)** | 🛠️ Build from source (below). |

### Build from source (Linux, macOS, or Windows)

You need [Rust](https://rustup.rs/) (the pinned toolchain is in `rust-toolchain.toml`) and Git.

```bash
git clone https://github.com/chippybrown/chipcad.git
cd chipcad
cargo build --release
./target/release/chipcad --web-dir web
```

Then open `http://127.0.0.1:7843` in Chrome, Brave or Edge. `cargo run --release` also works and opens your browser automatically.

## Features

**Modeling**
- **Direct Push/Pull:** click any planar face to push, pull or cut it. The mouse wheel steps the distance precisely, and the live preview is the real kernel result, so it matches what **Apply** produces.
- **SketchUp-style inference:** origin, endpoints, midpoints, centers, intersections, on-edge/on-face, axis locks, parallel/perpendicular and more.
- **Sketching:** Line, Arc, Circle (wheel-sized), Spline, Rectangle, Rotated Rectangle, Polygon, Slot and Offset, with smooth B-Rep curves.
- **3D tools:** Move with copies, Rotate, Scale, Mirror, Follow Me, Fillet/Chamfer (with live B-Rep preview and auto-fit starting size), Shell, holes, pockets, PolyPipe, Artwork / V-carve, and woodworking joints with **dogbone** corner reliefs.
- **Edge and corner picking:** click an edge or corner directly and use the bottom action bar for Fillet, Chamfer, Measure and more. Right-click opens a compact context menu.

**Parts, history and projects**
- **Parts & Subparts tree:** everything is a Part, and any Part can hold Subparts (Cabinet → Drawer → Sides, Front, Bottom, Pull).
- **Part Steps history:** each part keeps its own step list. Roll back with the mouse wheel, edit any earlier step, and use **Show Final** to keep the finished part visible.
- **Multi-project tabs:** keep several projects open as tabs, each with its own state and camera view.
- **Layers:** SketchUp Tags-style layers for Parts, Subparts, and faces. Scenes remember layer visibility.
- **Dimensions and labels:** persistent 3D dimensions and 2D callout labels saved with the project.
- **Interact mode:** click doors and drawers to swing or slide them open, with Auto-Detect for hinges and drawer joints.

**Shop output**
- **Drawing sheets:** scaled 2D sheets (Letter, Tabloid, A4, A3) with Top/Front/Right/Isometric views, dimensions, a title block and an optional cut list, exported as vector PDF or SVG.
- **Part labels:** printable labels from the cut list.
- **Materials:** visual material swatches (Maple, Walnut, Oak, Birch Ply, MDF, Aluminum, Steel, ABS, Clear Acrylic).
- **Hardware Catalog:** a picture-card catalog of bolts, nuts, hinges, slides, knobs, brackets, bearings and extrusions, plus import from McMaster-Carr, Thingiverse / Printables, Onshape and SketchUp (`.skp` / `.dae`).
- **Import:** STEP, 3MF, STL, OBJ, SketchUp `.skp` / `.dae` (Import button or drag and drop), plus reference (trace) images.
- **Export:** STEP, STL, 3MF, DXF and SVG.

**Interface**
- **Unified toolbar:** File, Catalog, Select, Draw, Build, Modify, Transform, Measure, I/O & Sheets and Interact.
- **View & Scenes panel:** a right-hand panel for labels, measurements, edges, origin axes, display options, standard views, layers, and saved scenes.
- **Settings:** one tabbed Settings window (Units, Mouse & Navigation, Display & Viewport, Files & Projects, Hotkeys) with search. Mouse presets match Fusion 360, SketchUp, Onshape, SolidWorks, Blender or FreeCAD, and every hotkey can be remapped.
- **Themes:** Light, Dark, Slate Blue or System.
- **Units:** switch between mm and inches at any time (stored internally in mm). Number boxes accept simple math.

## Options

- `--port <PORT>` (or `CHIPCAD_PORT`): listen on a custom port (default `7843`).
- `--no-open`: don't open the browser on startup.
- `--web-dir <DIR>`: serve the UI files from disk instead of the embedded copy (the Windows launcher uses `--web-dir web`).

## Pairs with ChipCAM

[ChipCAM](https://github.com/chippybrown/chipcam) is our free, open-source CAM app for CNC routers: it nests sheet-good parts onto 48×96 sheets, generates pockets, dados, rabbets and profile cut-outs with tabs, simulates the cut in 3D, and writes G-code for Masso, LinuxCNC, Mach3/4, GRBL, Fanuc-style controllers or your own custom post.

- ChipCAD's **I/O & Sheets → Export** menu offers **STEP (.step) — CAD / ChipCAM** for handing models to CAM, plus **DXF (.dxf) — 2D CNC / Laser** and **SVG** for 2D work.
- ChipCAM reads SolidCraft `.sc` designs today. A direct ChipCAD → ChipCAM hand-off is on the roadmap, and help building it is very welcome (see [Contributing](CONTRIBUTING.md)).

## Contributing and Forking

**Forks are welcome.** ChipCAD is MIT OR Apache-2.0, so you can fork it, change it, fix bugs and build your own version. If you make something useful, please send it back as a pull request so everyone benefits.

- Read **[CONTRIBUTING.md](CONTRIBUTING.md)** for how to build, test and submit changes.
- Found a bug or have an idea? [Open an issue](https://github.com/chippybrown/chipcad/issues). Screenshots help a lot.
- New to the code? Look for issues labeled [`good first issue`](https://github.com/chippybrown/chipcad/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).
- Woodworkers and machinists: testing builds on real projects and real machines is a real contribution, even if you never write code.

Business contact: [sales@cormeg.com](mailto:sales@cormeg.com). Bug reports and feature ideas go to [GitHub Issues](https://github.com/chippybrown/chipcad/issues).

## Support the Project

ChipCAD is **100% free and open-source, forever**. Nothing is behind a paywall, and there are no subscriptions or locked features.

If ChipCAD saves you time and you'd like to help cover development (for example, a Windows code-signing certificate so the SmartScreen warning goes away), you can chip in here:

- [Donate with PayPal](https://www.paypal.me/cormegbuilds)

Starring the repo, sharing your builds, and reporting bugs help just as much.

## Credits and Licensing

ChipCAD is dual-licensed under **MIT** ([LICENSE-MIT](LICENSE-MIT)) and **Apache-2.0** ([LICENSE-APACHE](LICENSE-APACHE)), at your option. The short [LICENSE](LICENSE) file points at both.

Third-party notices, including SolidCraft, solidcore / NVIDIA USD BRep, three.js, and the bundled fonts, are in [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).

ChipCAD's B-Rep geometry, sketch solver and CAD file I/O are powered by the open-source Rust crates from [tangency-labs/solidcraft](https://github.com/tangency-labs/solidcraft) (MIT / Apache-2.0). ChipCAD is an independent project with its own UI, icons and branding. SketchUp, Onshape, Fusion 360, SolidWorks, Blender, FreeCAD, McMaster-Carr, Thingiverse and Printables are trademarks of their respective owners and are named only to describe compatibility.
