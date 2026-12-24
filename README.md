# ChipCAD

A clean, fast, browser-based 3D CAD app for makers, woodworkers, 3D printing, and CNC — designed to pair with **ChipCAM**.

<p align="center">
  <a href="https://github.com/chippybrown/chipcad/releases/download/v0.1.29/ChipCAD-v0.1.29-windows-x64.zip"><img alt="Direct Download ChipCAD v0.1.27 for Windows" src="https://img.shields.io/badge/Direct_Download-ChipCAD_v0.1.14_for_Windows_(zip)-2ea44f?style=for-the-badge&logo=windows&logoColor=white"></a>
</p>

<p align="center">
  <b><a href="https://github.com/chippybrown/chipcad/releases/download/v0.1.29/ChipCAD-v0.1.29-windows-x64.zip">⬇️ Direct Download: ChipCAD-v0.1.22-windows-x64.zip</a></b>
  &nbsp;·&nbsp;
  <a href="https://github.com/chippybrown/chipcad/releases/latest">Latest release page</a>
</p>

## Screenshots

![28-part CNC shop cabinet with dogboned joinery, built in ChipCAD](docs/screenshots/chipcad-cabinet-iso.png)
*A 28-part CNC shop cabinet (900 × 600 × 900 mm) with two upper drawers, two lower swing doors, and dogboned joinery — modeled in ChipCAD.*

![Dogbone relief detail on a CNC mortise slot](docs/screenshots/chipcad-cabinet-joinery.png)
*Close-up of a middle divider's CNC dogboned mortise slots (Ø6.35 mm / 1/4" bit reliefs).*

![ChipCAD SketchUp-style workspace with icon docks and context action bar](docs/screenshots/chipcad-workspace-ui.png)
*The SketchUp-style workspace: grouped top ribbon, colorized left icon dock, Parts panel, and the context-sensitive Face action bar.*

![ChipCAD in Dark theme](docs/screenshots/chipcad-theme-dark.png)
*Dark theme — pick it from the Settings gear (⚙) → Theme.*

![ChipCAD in Slate Blue theme](docs/screenshots/chipcad-theme-blue.png)
*Slate Blue theme — a cool, low-glare blue palette.*

![Carved medallion relief on a maple board](docs/screenshots/chipcad-relief-preview.png)
*Picture to Relief: a grayscale medallion height map turned into a raised 3D carving on a board face.*

## How to Install (Windows)

### Option 1 (Recommended): Download & run `ChipCAD-Setup-vX.Y.Z.exe`

1. Download **`ChipCAD-Setup-vX.Y.Z.exe`** from the **[latest release](https://github.com/chippybrown/chipcad/releases/latest)** and double-click it.
2. Click through the normal Windows setup wizard. It installs ChipCAD for your user account into `%LOCALAPPDATA%\ChipCAD` (no administrator prompt) and asks the usual questions:
   - ☑ **Create a Desktop shortcut** (checked by default)
   - ☐ **Start ChipCAD automatically when Windows starts** (optional; runs quietly in the background with no browser window)
   - ☑ **Launch ChipCAD** on the final screen
3. ChipCAD is added to the **Start Menu** (with **Uninstall ChipCAD**), and from then on the version button in ChipCAD checks **GitHub Releases** and updates itself with one click.

To remove it later, use **Settings → Apps → Installed apps → ChipCAD → Uninstall**, or **Uninstall ChipCAD** in the Start Menu.

### Option 2: Portable `.zip`

1. Download **[ChipCAD-v0.1.22-windows-x64.zip](https://github.com/chippybrown/chipcad/releases/download/v0.1.29/ChipCAD-v0.1.29-windows-x64.zip)** (or from the [Releases page](https://github.com/chippybrown/chipcad/releases/latest)).
2. Right-click the zip → **Extract All...** and unzip it anywhere, for example `C:\ChipCAD`. You get a `ChipCAD` folder containing `chipcad.exe`, the `web` folder, and the launchers.
3. No installer, no admin rights, and no extra downloads are needed — ChipCAD is fully portable.

> **Windows SmartScreen:** because `chipcad.exe` is not code-signed yet, Windows may show *"Windows protected your PC"*. Click **More info → Run anyway**. If the zip itself was blocked, right-click the zip → **Properties** → tick **Unblock** → **OK** before extracting.

## How to Launch & Add a Desktop Icon

- **Launch:** Double-click **`Start-ChipCAD.bat`** in the `ChipCAD` folder. It starts `chipcad.exe` in a minimized window (or reuses it if it is already running) and opens ChipCAD at `http://127.0.0.1:7843`. It prefers **Chrome**, then **Brave**, then **Edge** if installed, and otherwise uses your default browser.
- **Desktop icon:** Double-click **`Create-Desktop-Shortcut.bat`** once. It puts a **ChipCAD** shortcut with the ChipCAD icon on your Desktop; from then on, double-click that icon to start ChipCAD.
- **Stop:** Close the minimized `chipcad.exe` console window (or end `chipcad.exe` in Task Manager).

Everything runs locally on your PC at `http://127.0.0.1:7843` — no internet connection or account is required.

## Updating to a New Version

1. Save your work (projects are `.chipcad.json` files in your Downloads folder).
2. Close ChipCAD (close the minimized `chipcad.exe` window).
3. Download the newest zip from the **[latest release](https://github.com/chippybrown/chipcad/releases/latest)** and extract it over your existing `ChipCAD` folder (or into a new folder).
4. Start ChipCAD again with `Start-ChipCAD.bat`. If you made a Desktop shortcut and moved to a new folder, run `Create-Desktop-Shortcut.bat` again.

Starting with **v0.1.40**, the version button in the top-right of ChipCAD shows the running version and checks **GitHub Releases** automatically (on startup and every 30 minutes). When a newer release is published, it turns blue and reads **Update vX.Y.Z**. Click it, then click **Install Update & Restart**: ChipCAD downloads the new Windows zip from GitHub, replaces `chipcad.exe` and the `web` folder (keeping backups as `chipcad.exe.bak` / `web.bak`), restarts, and reloads the browser tab. No account or connection to anyone else is needed, only internet access to GitHub. Versions before v0.1.40 need one manual download of the v0.1.40 zip; after that, updates are one click.

## How to Uninstall / Remove

ChipCAD is portable and writes nothing to the Windows registry.

1. Stop ChipCAD: close the minimized `chipcad.exe` console window, or end **chipcad.exe** in Task Manager.
2. Delete the **ChipCAD** shortcut from your Desktop (if you created one).
3. Delete the extracted `ChipCAD` folder (for example `C:\ChipCAD`).

**Keep your work:** projects are saved by your browser as `.chipcad.json` files, normally in your **Downloads** folder (`%USERPROFILE%\Downloads`). Copy any you want to keep before deleting things. ChipCAD also remembers a few display preferences inside your browser's local storage for `127.0.0.1:7843`.

## Platform Support

| Platform | Status |
| --- | --- |
| **Windows (x64)** | ✅ Ready now — download the prebuilt zip above and run `Start-ChipCAD.bat`. |
| **Linux** | 🚧 Prebuilt Linux packages are still being worked on. Build from source (below). |
| **macOS (Apple Silicon & Intel)** | 🚧 Prebuilt macOS builds are still being worked on. Build from source (below). |

### Build from source (Linux, macOS, or Windows)

Requires [Rust](https://rustup.rs/) (stable; the pinned toolchain is in `rust-toolchain.toml`) and Git.

```bash
git clone https://github.com/chippybrown/chipcad.git
cd chipcad
cargo build --release
./target/release/chipcad --web-dir web
```

Then open `http://127.0.0.1:7843` in **Chrome, Brave, or Edge**. (`cargo run --release` also works and opens your browser automatically.)

Feedback, bug reports, and feature ideas are very welcome — please [open an Issue](https://github.com/chippybrown/chipcad/issues)!

## Features

- **Direct modeling feel:** Click any planar face to Push / Pull or Cut a round hole or rectangular pocket — no forced multi-step sketch ceremony.
- **SketchUp-style inference:** Origin, Endpoint, Midpoint, Center, Intersection, On Edge/Face, RGB axis locks, From Point, Parallel/Perpendicular, and Arrow-key / Shift locks.
- **Sketching:** Line, Arc, Circle, Spline, Rectangle, Rotated Rectangle, Polygon, Slot, Offset, and true smooth B-Rep curves.
- **3D tools:** Push/Pull (including through-cuts), Move with copies, Rotate, Scale, Mirror, Follow Me, Fillet/Chamfer, Shell, holes, and woodworking joints with dogbone reliefs.
- **Dimensions & annotations:** Persistent 3D dimensions and 2D callout labels saved with the project, plus 2D shop drawings and cut lists.
- **Self-contained parts:** Each part owns its own dimensions and optional step list (or freezes down to a plain solid with no history), avoiding fragile global timelines.
- **Layers (new in v0.1.42):** The right-hand view panel has a **Layers** card next to Scenes. Layers work like SketchUp Tags: turn groups of Parts, Subparts, and faces on or off, pick a color, rename, add, or delete a layer (contents move to Default). Click a layer name to make it active so new geometry lands there. Use **Assign selection** to put the selected Parts, Subparts, or faces on the active layer. Scenes remember layer visibility. Layers are saved in the `.chipcad` file; older files open with everything on Default. SketchUp tags and DXF layers are mapped on import.
- **Themes (new in v0.1.7):** Open the Settings gear (⚙) and choose **Light**, **Dark**, **Slate Blue**, or **System** (follows your computer's light/dark setting). The whole app and 3D viewport switch instantly, and your choice is remembered.
- **Fillet/Chamfer inch fix (new in v0.1.10):** Fillet and Chamfer now start at a unit-aware default (3 mm, or 0.125 in = 1/8 in when working in inches), and a value you typed converts correctly when you switch mm/in. The live edge preview stays proportional to the part instead of ballooning, and turns red with an inline hint when the size is too big. If a fillet or chamfer is too large, the message is shown in your units (no raw error text) with a one-click **Use Max** button in the popover.
- **Wheel-first Push/Pull & live parametric "Up To" links (new in v0.1.11):** Click any face once with Push/Pull to engage immediate mouse-wheel control (no camera zoom and no accidental height stretching from moving the mouse). Roll the wheel to step distance (**1 mm** / **Shift** 0.1 mm / **Ctrl** 10 mm, or **1/16"** / **1/32"** / **1/4"** in inches), drag an arrow handle explicitly, or hover any other face, edge, midpoint, or vertex to snap **Up To** it with a dashed amber guide. Snapping Up To another part's face records a live parametric link — moving that target face up or down later automatically moves linked follower faces along with it to stay flush.
- **Simpler toolbar menus (new in v0.1.12):** The top menu groups are now **Select**, **Draw**, **Build**, **Modify**, **Transform**, **Measure**, and **I/O & Sheets**. The old "Draw 2D" and "Sketch" menus are merged into one **Draw** menu with *Lines & Shapes* and *Edit & Constrain* sections, and the "2D"/"3D" labels are gone since everything is drawn in 3D space.
- **Edge & Corner selection, instant previews (new in v0.1.14):** In Select, click directly on an edge (generous ~15 px hit area, bright yellow hover highlight) or a corner (~12 px) to select it. **Shift+click**, **Ctrl+click** or **Cmd+click** adds or removes edges, and the bottom bar shows `EDGE`, `2 EDGES`, etc. with **Fillet**, **Chamfer**, **Measure / Dim** and **All Edges**. A selected corner shows a `CORNER` bar with **Move from Corner** (grabs the whole part from that exact corner), **Rotate here**, **Fillet Corner**, **Chamfer Corner** and **Measure**. Fillet and Chamfer from these bars start immediately with a live preview, a directional arrow showing the inward cut direction, and mouse-wheel control of the radius/distance (no need to click the number box; the camera does not zoom). From the Face bar, **Offset** immediately draws a live offset loop (`0.25"` / `5 mm` inward), **Hole** places a live hole at the face center (`0.25"` / `6 mm` diameter, click elsewhere on the face to move it) and **Draft** starts at `5°` on the clicked face, each with wheel control, Apply/Enter and Cancel/Esc. Fixed edge picking right on the edge line (perspective depth test) and cleared stale edge highlights after applying Fillet/Chamfer.
- **Live Shell preview & site-wide wheel scrubbing (new in v0.1.14):** Clicking a face and choosing **Shell** now targets that part and face immediately (skipping the redundant Part picker), shows an instant live 3D hollow shell preview at a unit-aware default (`0.125"` in inches / `3 mm` in mm), and makes the mouse wheel immediately adjust wall thickness without moving the camera. In addition, focusing any dimension or number input anywhere in ChipCAD turns the mouse wheel into a smooth value scrubber (with `Shift` for fine and `Ctrl`/`Alt` for coarse steps) until you press `Esc` or click the canvas.
- **Mouse-wheel Part History rollback (new in v0.1.16):** The **Part Steps** list shows a part's full construction history from Step 1 (the base Box / Cylinder / Sketch) through every feature step, with a rollback bar and a `Step N / M` badge. Hover over **Part Steps** and roll the mouse wheel up to step back through history or down to step forward; the 3D view rewinds and rebuilds live. Click any step to jump there, and use **Latest**, roll to the bottom, switch parts, or press `Esc` to return to the full part. Rollback is non-destructive: no steps are ever deleted. The old `Freeze (No History)` button is now a clear **History: ON / OFF** toggle, and the Measurements rows (`Size`, `Volume`, `Faces`) now have proper spacing between label and value.
- **Customizable hotkeys (new in v0.1.16):** Open the Settings gear (⚙) and choose the **Hotkeys** tab to see and change every keyboard shortcut. Pick a one-click keymap preset: **ChipCAD Default** (`P` Push/Pull, `E` Eraser), **Fusion 360 / Classic CAD** (`E` Extrude / Push/Pull, `X` or `Delete` Erase, `F` Fillet, `O` Offset, `H` Hole), or **SketchUp Style**. Click any key pill and press a new key (`Esc` cancels, `Backspace` clears), and add an optional alternate key. If the key is already used, the two tools swap keys and a note explains what changed. Your keymap is saved in the browser, **Reset to Defaults** restores ChipCAD Default, and toolbar tooltips, shortcut badges, and the `?` shortcuts help window always show your chosen keys.
- **Compact right-click context menu (new in v0.1.17):** Right-click a face, edge, or corner to open a small menu right under the cursor with that item's actions (for example **Push / Pull**, **Shell**, **Fillet**, **Chamfer**) plus **Zoom to Selection**, Rename, Hide, Duplicate, and Delete. Right-clicking empty space gives **Zoom to Fit All**, **Reset View**, **Toggle Grid**, **Undo**, and **Redo**. The menu only opens on a clean right-click, never after a right-drag orbit. **Zoom to Selection** smoothly frames the selected face, edge, or corner so it fills about 60% of the view. Left-click still shows the action bar at the bottom.
- **Compact Part Steps, Edit Step pop-up & Rollback mode (new in v0.1.18):** Every row in **Part Steps** is now a single compact line (about 28 px) with the step number, a short label and a small inline x delete button, with no inline value boxes. With Rollback off, clicking a step opens an **Edit Step** pop-up with that step's values (Push/Pull distance, Fillet radius, Chamfer distance, Shell wall thickness, Base Box width/depth/height, and more), mouse-wheel scrubbing on the focused value, **Apply** and **Cancel / Esc**. A new **Rollback** toggle in Part Steps turns on Rollback mode (**Rollback: ON** with a banner, back/forward buttons and **Done**): while it is on, the mouse wheel over Part Steps or the 3D view scrubs backward and forward through history live in 3D, and clicking a step jumps there. **Done**, the toggle, or `Esc` exits and restores the full part with every step kept. With Rollback off, the wheel over Part Steps scrolls the list normally.
- **Real B-Rep Push/Pull preview (new in v0.1.19):** While you roll the mouse wheel, drag the arrow, snap **Up To**, or type a **Dist** value, Push/Pull now shows the actual kernel result in place of the part, so the preview is identical to what **Apply** produces (for example, pulling the front face of a chamfered box extends the chamfer slope instead of showing a fake straight extrusion). The preview is read-only and adds nothing to undo history. If a distance would pinch a neighboring edge to zero, a plain-English warning with a **Use Max** button appears instead of a raw kernel error, and **Use Max** applies the largest distance that works. Also, when a closed profile (triangle, polygon, rectangle, circle) closes and the Push/Pull arrows appear, the mouse wheel is armed immediately, so rolling it pushes or pulls the profile with a live 3D preview instead of zooming the camera.
- **Wheel-only Circle sizing (new in v0.1.21):** With the Circle tool, the first click places the center and starts a clean circle (`R 0.250"` / `Ø 0.500"` in inches, `R 5.0 mm` / `Ø 10.0 mm` in mm). Moving the mouse no longer changes the size. Only the mouse wheel resizes the circle, in fine steps of `1/32"` radius (`1/16"` diameter) or `0.5 mm` radius per notch, with `Shift`+wheel for ultra-fine (`0.005"` / `0.1 mm` radius) and `Alt`+wheel for coarse (`0.250"` / `5 mm` radius). The camera does not zoom while sizing. You can also type an exact radius to update the circle live. Click or `Enter` confirms and arms Push/Pull; `Esc` cancels.
- **Visual Material Swatch Picker (new in v0.1.22):** The Inspector's Material dropdown is now a swatch button showing a miniature preview tile and the full material name. Clicking it opens a compact 2-column swatch grid with realistic preview tiles for every material (Maple, Walnut, Oak, Birch Ply, MDF, Aluminum, Steel, Black ABS, and Clear Acrylic over a checkerboard, plus None (use color) showing the part color). Hovering a swatch previews that material live on the 3D part without changing it; moving away, Esc, or clicking away restores the original, and clicking a swatch applies and saves it.
- **Right-click Push/Pull Options Menu (new in v0.1.24):** While Push/Pull is active on a face or closed sketch profile (Circle, Rect, Polygon), a clean right-click (never after right-drag orbiting) opens a compact **Push / Pull Options** menu right at your cursor with **Up To Surface** (parametric face snap & link), **Up To Point / Inference** (snap signed distance to any corner or edge midpoint), **Through All (Cut)**, **Bidirectional (Symmetric)** (`±dist` live preview and symmetric extrusion), **Auto / Join / Cut / New Part** mode toggles with active checkmarks, and **Apply / Cancel**.
- **Wheel-hover Rollback, docked Edit Step pop-up & Show Final (new in v0.1.25):** Rolling the mouse wheel while hovering over the **Part Steps** list automatically turns **Rollback** ON and scrubs history live in 3D (wheel up steps back, wheel down steps forward, same as before); afterwards the wheel keeps scrubbing anywhere, over Part Steps or the 3D view. `Shift`+wheel over Part Steps keeps normal sidebar scrolling, and `Esc`, **Done**, or clicking **Rollback: ON** exits and restores the full part. The **Edit Step** pop-up is now docked in the top-left of the 3D viewport and never auto-focuses an input, so the wheel keeps scrubbing history; while it is open, scrubbing or clicking through history keeps it open and updates its title and fields to the step you are on. Click into a field to edit it; then the wheel scrubs that value and **Apply** saves it. A new **Show Final** toggle in the Part Steps header keeps the 3D view showing the finished part while you are rolled back to or editing an earlier step, and switching it ON/OFF keeps your place and the docked pop-up. Also fixes leftover merge-conflict markers in `web/app.js` from v0.1.24 that stopped the app from loading.
- **Professional viewport visuals & live B-Rep Fillet/Chamfer preview (new in v0.1.27):** Edge hover and selection highlights are now slim, crisp precision lines (about 30% of the old thickness) that no longer hide neighboring edges, and corner dots are smaller and sharper. The Push/Pull green/red arrows are refined CAD handles with a slim shaft and a smaller, sharper head. Fillet and Chamfer no longer draw fat translucent cyan/orange tubes or oversized arrows: instead the 3D solid itself shows the real filleted or chamfered geometry live (computed by the CAD kernel through a read-only preview, so nothing is changed until you Apply) as you roll the mouse wheel or type a value, and the preview matches Apply exactly. If the radius or distance is too large, the picked edges turn into thin red warning lines and a plain-English, unit-aware message offers **Use Max**.
- **History Wheel hover-only scrubbing, slimmer drums, Part Steps sort & arrow keys (new in v0.1.42):** The docked **History Wheel** and **Build Wheel** drums are half as thick and stay centered and readable. Rolling the mouse wheel scrubs part history only while the pointer is directly over the History Wheel; hovering **Part Steps** or the rest of the UI no longer enters rollback, so the steps list and inspector scroll normally and the 3D view keeps zoom / Push-Pull wheel behavior. When the pointer is not over the wheel, **Up / Down** arrow keys step backward / forward through history, unless a text or number field has focus or an active tool already uses the arrows. The **Part Steps** header has a small sort arrow that shows steps oldest-first or newest-first; that choice is remembered and only changes display order, never the build order. Wheel and arrow stepping still move logically through history in either display order.
- **Maker-first I/O:** Import STEP, 3MF, STL, and OBJ files (Import button or drag & drop onto the 3D view; 3MF units are converted to mm) and export STEP, STL, or 3MF in one click. Projects save as `.chipcad.json`.
- **Picture to Relief (new in v0.1.43):** Build → Picture to Relief turns a grayscale height map (PNG/JPG/BMP, 8 or 16 bit) into a raised or recessed 3D carving on a board face or as its own part. Set size, max depth, base thickness, invert, smoothing, and detail, with a live 3D preview. Ordinary photos use an offline luminance + edge-aware depth fallback (clearly labeled). Reliefs save in the `.chipcad` project, export as STL/3MF, and ChipCAM can read the height map from `/api/chipcam/relief/{part_id}` (see `docs/chipcam-relief.md`).

## Options

- `--port <PORT>` (or `CHIPCAD_PORT` env var): Listen on a custom port (default `7843`).
- `--no-open`: Do not auto-open the browser on startup.
- `--web-dir <DIR>`: Serve frontend files from disk instead of the embedded bundle (the Windows launcher uses `--web-dir web`).

## Controls

- **Units:** Switch seamlessly between `mm` and `in` (stored internally in mm).
- **Mouse modes:** Toggle between **SketchUp** (middle-drag orbit, Shift+middle pan) and **Fusion** (Shift+middle orbit, middle pan), plus right-drag orbit for 3-button mice.

## Credits & Licensing

ChipCAD is dual-licensed under **MIT** and **Apache-2.0**.

ChipCAD's B-rep geometry, sketch solver, and CAD file I/O are powered by the open-source Rust crates from [tangency-labs/solidcraft](https://github.com/tangency-labs/solidcraft) (MIT / Apache-2.0). ChipCAD is an independent project with its own UI, icons, and branding.
