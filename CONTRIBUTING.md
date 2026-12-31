# Contributing to ChipCAD

Thanks for stopping by! ChipCAD is built by woodworkers and makers, for woodworkers and makers, and **forks, bug reports, test results and pull requests are all welcome**. You don't need to be a programmer to help.

ChipCAD is free and open-source under **MIT OR Apache-2.0**. By contributing, you agree that your contribution is licensed under the same terms.

## Ways to help

- **Use it and report problems.** [Open an issue](https://github.com/chippybrown/chipcad/issues) with what you did, what you expected, what happened, your ChipCAD version (top-right version button) and your browser/OS. A screenshot or a `.chipcad.json` file that shows the problem helps a lot.
- **Test on real projects.** Model something you'd actually build and tell us where ChipCAD got in your way.
- **Improve the docs.** Clearer README steps, tutorials, keyboard shortcut lists and translations are all useful.
- **Write code.** UI fixes in plain JavaScript, Rust kernel/ops work, importers and exporters.
- **Fork it.** Want to take ChipCAD in your own direction? Go ahead. If you build something others would like, we'd be glad to see a pull request.

## Getting started with the code

You need [Rust](https://rustup.rs/) (the repo pins its toolchain in `rust-toolchain.toml`), Git, and Chrome, Brave or Edge.

```bash
# Fork on GitHub first, then clone your fork
git clone https://github.com/<your-username>/chipcad.git
cd chipcad
cargo build --release
./target/release/chipcad --web-dir web --no-open
```

Open `http://127.0.0.1:7843`.

### How the code is laid out

| Path | What it is |
| --- | --- |
| `src/main.rs` | The local web server (tiny_http) and API routes. |
| `src/model.rs`, `src/ops_v014.rs`, `src/params.rs` | Modeling operations on top of SolidCraft's B-Rep kernel. |
| `src/io.rs`, `src/mesh_io.rs`, `src/dxf_svg.rs`, `src/skp.rs` | Import/export: STEP, STL, 3MF, DXF, SVG, SketchUp `.skp`/`.dae`. |
| `src/catalog.rs` | Hardware Catalog and external import hub. |
| `src/projects.rs` | Project files (`.chipcad.json`). |
| `src/artwork.rs`, `src/polypipe.rs`, `src/joinery.rs` | Artwork / V-carve, PolyPipe, and cabinet joinery. |
| `src/updater.rs` | One-click updates from GitHub Releases. |
| `web/` | The browser UI: plain HTML, CSS and JavaScript with Three.js. **No build step.** Edit a file, refresh the page. |
| `web/vendor/` | Bundled Three.js. Please don't edit these. |
| `docs/screenshots/` | README images. |
| `scripts/package-windows-zip.ps1` | Builds the portable Windows zip, including license files. |

### Making a change

1. Create a branch: `git checkout -b my-fix`.
2. Make your change. For UI changes, keep `--web-dir web` running and just refresh the browser.
3. Run the tests and build:
   ```bash
   cargo test --locked
   cargo build --release --locked
   ```
4. Check the browser console (F12) for errors while you click through the feature you changed.
5. Commit with a short message saying what changed and why.
6. Push to your fork and open a pull request against `chippybrown/chipcad` `main`.

### Pull request tips

- Keep each PR focused on one fix or feature.
- Include a before/after screenshot for anything visual.
- Say which browser and OS you tested on.
- CI builds and tests on Linux and builds on Windows for every pull request. If CI fails, the log usually shows why; ask in the PR if you're stuck.

## Reporting bugs well

Please include:

- ChipCAD version (the version button, top right)
- Windows / Linux / macOS, and browser + version
- Steps to reproduce
- Expected vs. actual result
- Screenshot, and the project file if you can share it

Feedback belongs on [GitHub Issues](https://github.com/chippybrown/chipcad/issues). For business contact, use [sales@cormeg.com](mailto:sales@cormeg.com).

## Ideas we'd love help with

Look for the [`good first issue`](https://github.com/chippybrown/chipcad/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) label. Bigger ideas include a direct ChipCAD → [ChipCAM](https://github.com/chippybrown/chipcam) hand-off, and prebuilt Linux and macOS downloads.

## Be kind

Be respectful and patient. Everyone here is volunteering time, and questions from beginners are welcome.
