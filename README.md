# ChipCAD

A clean, fast, browser-based 3D CAD app for makers, woodworkers, 3D printing, and CNC — designed to pair with **ChipCAM**.

- **Direct modeling feel:** Click any planar face to Push / Pull or Cut a round hole or rectangular pocket — no forced multi-step sketch ceremony.
- **Self-contained parts:** Each part owns its own dimensions and optional step list (or freezes down to a plain solid with no history), avoiding fragile global timelines.
- **Maker-first I/O:** Import STEP files and export STEP, STL, or 3MF in one click.
- **Runs locally in your browser:** Serves a zero-CDN, offline-ready web UI at `http://127.0.0.1:7843`.

## Quick Start

```bash
cargo run
```

Your default browser opens automatically to `http://127.0.0.1:7843`.

### Options

- `--port <PORT>` (or `CHIPCAD_PORT` env var): Listen on a custom port (default `7843`).
- `--no-open`: Do not auto-open the browser on startup.
- `--web-dir <DIR>`: Serve frontend files from disk instead of the embedded bundle (for live UI development).

## Controls

- **Units:** Switch seamlessly between `mm` and `in` (stored internally in mm).
- **Mouse modes:** Toggle between **SketchUp** (middle-drag orbit, Shift+middle pan) and **Fusion** (Shift+middle orbit, middle pan), plus right-drag orbit for 3-button mice.

## Credits & Licensing

ChipCAD is dual-licensed under **MIT** and **Apache-2.0**.

ChipCAD's B-rep geometry, sketch solver, and CAD file I/O are powered by the open-source Rust crates from [tangency-labs/solidcraft](https://github.com/tangency-labs/solidcraft) (MIT / Apache-2.0). ChipCAD is an independent project with its own UI, icons, and branding.
