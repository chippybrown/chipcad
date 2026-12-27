# SketchUp interaction behavior checklist

ChipCAD 0.1.46. Sources are SketchUp’s own help pages, read 2026-12-24:

- [Introducing Drawing Basics and Concepts](https://help.sketchup.com/en/sketchup/introducing-drawing-basics-and-concepts) (updated Sep 29, 2026)
- [Selecting Geometry](https://help.sketchup.com/en/sketchup/selecting-geometry) (updated Sep 29, 2026)
- [Drawing Basic Shapes](https://help.sketchup.com/en/sketchup/drawing-basic-shapes) (updated Sep 29, 2026)
- [Adding Text, Labels, and Dimensions to a Model](https://help.sketchup.com/en/sketchup/adding-text-labels-and-dimensions-model) (updated Sep 29, 2026)
- [Using the Measurements Box](https://help.sketchup.com/en/using-measurements-box)
- [Measuring Distance](https://help.sketchup.com/en/measuring-distance)

“Like SketchUp” means the same click, snap, modifier, typed value, Esc, and face/edge result. A matching tool name is not enough.

Status before this branch is ChipCAD at PR #19 head `5b7019e` (0.1.43). After status is this branch. Each after line names the UI test in `tests/ui-sketchup-0144.mjs` unless noted.

## Counts

| | works | partial | missing |
| --- | ---: | ---: | ---: |
| Before (0.1.43) | 23 | 22 | 15 |
| After (0.1.45) | 46 | 12 | 6 |

## Drawing and faces

| Behavior (SketchUp help) | Before | After |
| --- | --- | --- |
| Line tool: click start, click end; rubber-band follows the cursor; length shows while drawing | works | done — typed length and x,y place line points |
| Esc cancels the in-progress line and starts over | works | works |
| Joining lines into a closed loop creates a face | partial | done — a closed coplanar loop on any plane becomes a face. UI test: `tests/ui-line-box-0146.mjs` builds a 24×18×30 box from lines only: 6 faces and 12 edges, no push/pull. Ctrl+Z removes the last line and the face it closed. |
| A line or curve drawn on an existing face splits that face | missing | done — line on a face splits it into faces |
| Rectangle, circle, and polygon tools create faces | works | done — rectangle creates a face |
| Rectangle can be drawn on the ground, on a face, and inferred from existing geometry | partial | done — Ground, Front, Side, and Face plane buttons; UI tests in `tests/ui-cabinet-carcass-0145.mjs` and `tests/ui-followups-0145.mjs` |
| Rectangle Measurements box: type `length,width` and Enter | works | done — rectangle typed length,width, including `18",6mm` after a solid exists |
| Rectangle: one value and a comma changes only that side (`3,` or `,3`) | missing | partial — the rectangle handler accepts one side; no dedicated UI test |
| Rectangle: negative typed size flips direction | missing | missing |
| Square inference while drawing a rectangle | works | works |
| Golden-section inference while drawing a rectangle | missing | missing |
| Shift locks the square (or golden-section) inference while dragging | missing | missing |
| Circle: Measurements box sets radius; typed sides use `s` | partial | intentional ChipCAD difference — circles and arcs are true CAD curves, never faceted. The Circle box sets radius, or diameter with a `d` suffix. SketchUp `s` sides are not a ChipCAD target. |
| Endpoints of separately drawn edges weld | partial | done — triangle closed loop becomes a face |
| Eraser click on an edge removes the edge and adjacent face | partial | partial |
| No automatic Push/Pull after a face is created | works | works |
| Push/Pull of a newly drawn panel creates a separate Part after other solids exist | partial | done — sketch Push/Pull defaults to New Part; Join and Cut stay explicit |

## Point inferences

| Behavior | Before | After |
| --- | --- | --- |
| Origin inference at the axis intersection | works | done — Origin is always a snap target, tooltip Origin, in every tool |
| Endpoint inference | works | done — hover acquires endpoint |
| Midpoint inference | works | works |
| Intersection inference | works | works |
| On Edge inference | works | works |
| On Face inference | works | works |
| Center inference on a circle | works | works |
| Guide point and On Line (guide) inferences | works | works |
| Pausing the cursor on a point acquires it and prioritizes alignment from that point | partial | done — hover acquires endpoint |
| Acquired points stay available (last few) with a small marker | missing | done — hover acquires endpoint |

## Linear inferences and locks

| Behavior | Before | After |
| --- | --- | --- |
| On Red / On Green / On Blue axis while drawing | works | done — axis lines snap as On Red/Green/Blue Axis; right arrow locks red axis |
| Origin stays acquired, with From Point dotted guides from the origin | missing | done — origin is always acquired |
| From Point: dotted axis-colored line from an acquired point | partial | done — from-point inference while drawing |
| Snap where the cursor crosses a From Point axis line | partial | done — from-point inference while drawing |
| Snap at the crossing of two acquired points’ axis lines | missing | partial — implemented in the inference engine; the UI test covers a single From Point axis |
| Parallel and Perpendicular (magenta) | partial | partial |
| Through Point: hover a second point and hold Shift to lock the direction | missing | missing |
| Extend Edge | missing | missing |
| Right arrow locks Red, Left locks Green, Up locks Blue | works | done — right arrow locks red axis |
| Down arrow toggles parallel/perpendicular lock | partial | partial |
| Shift locks the active drawing direction | partial | done — shift locks inference direction |
| Alt (Windows) cycles Line linear inferences: all on, all off, parallel/perpendicular only | missing | missing |

## Measurements box (VCB)

| Behavior | Before | After |
| --- | --- | --- |
| Type a length and Enter while drawing a line | works | done — typed length and x,y place line points |
| Line accepts absolute `[x,y,z]` and relative `<x,y,z>` | missing | partial — planar `[x,y]` and `<x,y>` are accepted; Z is not |
| Line accepts a planar `x,y` offset from the start of the segment | missing | done — typed length and x,y place line points |
| Units can be overridden (`"`, `'`, `mm`, `cm`, `m`) | works | works |
| Move copy arrays `3x`, `3*`, `3/` | works | works |
| Move by typed distance after an axis lock | partial | done — carcass UI test moves the top and shelves by typed distance |

## Selection

| Behavior | Before | After |
| --- | --- | --- |
| Select tool (Space): click an edge, face, or object | partial | done — single-click selects a sketch edge |
| Click empty space clears the selection | works | works |
| Hover highlights the edge or face under the cursor | partial | partial — sketch hover highlights the edge; 3D edge hover already worked |
| Single-click a 2D sketch edge selects that edge | missing | done — single-click selects one edge and highlights only that edge |
| Single-click a 3D part edge selects that edge | works | works |
| Double-click a face selects the face and its bounding edges | partial | done — double-click face selects face and bounding edges |
| Double-click an edge selects the edge and connected faces | partial | partial — sketch double-click on an edge selects that edge and its face |
| Triple-click selects all connected entities | partial | done — triple-click selects connected geometry |
| Ctrl (Windows) / Option (macOS) adds to the selection | partial | done — ctrl-click adds a sketch edge |
| Shift toggles an entity in or out of the selection | partial | done — shift-click toggles sketch edges; shift-click removes a selected edge |
| Shift+Ctrl subtracts from the selection | missing | partial — implemented for sketch edges and part edges; no dedicated UI test |
| Drag right selects only entities fully inside the box; drag left selects crossing entities | partial | partial |
| Ctrl+A / Command+A selects all | partial | partial |

Chip’s pick for this release: keep SketchUp selection modifiers. Ctrl adds, Shift toggles, Shift+Ctrl subtracts.

## Dimensions

| Behavior | Before | After |
| --- | --- | --- |
| Dimension tool: click start point, click end point, pull out, click to place | works | works |
| Click a single line to dimension its length, then move to pull the dimension out | missing | done — dimension click on edge places a length dimension |
| Dimension can start or end at endpoint, midpoint, on-edge, intersection, or center | partial | partial |
| Dimension stays associated and updates when the model changes | partial | done — typing a driving dimension moves sketch geometry |
| SketchUp dimensions are annotations: editing the text breaks the association and does not resize the model | n/a | ChipCAD sketch dimensions are driving by default — typing a driving dimension moves sketch geometry |
| Changing a dimension still resizes a rectangle after extrude | works | kept — driving part dimensions still resize the solid |

Chip’s pick for this release: dimensions drive geometry by default. Changing a dimension still resizes a rectangle after extrude. Auto Dims on new sketch geometry are always driving dimensions, never parenthesized reference dimensions. They anchor to the rectangle corners and edges, and a center rectangle stays anchored to its center, including the origin when that is the center. Click or double-click a driving dimension and type a new value to resize the geometry.

## Dimension visibility

Dimension lines, extension lines, and arrowheads auto-contrast with the viewport background: dark on light and gray backgrounds, white on dark backgrounds. They are thicker than the grid and drawn above it. Driving dimensions are solid. Reference dimensions are dashed gray and shown in parentheses. Settings → Display & Viewport has an optional Dimension Color override, plus Auto contrast.

## Heads-up dimensions

While drawing a line, rectangle, center rectangle, rotated rectangle, circle, or Push/Pull, editable dimension fields sit next to the geometry. Typing goes into the active field. Tab locks that value and moves to the next field. Shift+Tab goes back. Enter, or a click away from the fields, applies. Esc cancels. Units and expressions match the Measurements box. The bottom Measurements box still works.

When Auto Dims is on, the applied sizes stay as driving dimensions. When it is off, the geometry is sized and no dimensions are kept. Auto Dims and Live Dims are eye rows in the right-side View panel, chips in Settings under Display, and toggles on the status bar.

## Origin

The origin is a built-in inference in every tool, with no setup. Hovering the axis crossing snaps to the origin point and shows the tooltip Origin. The red, green, and blue axis lines snap as On Red Axis, On Green Axis, and On Blue Axis. The origin is always acquired, so From Point dotted guides run from the origin. Center rectangle, center box, and circle snap their center to the origin.

## Circles and arcs

ChipCAD circles and arcs are true CAD curves. The sketch model stores center, radius, and sweep. It does not store polygon sides. Tessellation is for display and export only. The Measurements box sets a radius, or a diameter when the value ends in `d`. Typing `24s` does not change a circle or arc into a faceted polygon.

## Geometric constraints

Chip asked for Fusion-style constraints on top of driving dimensions. This release draws the common set and a simple status. Equal, midpoint, concentric, tangent, fix, and a full solver are planned for the next bundle.

| Constraint | This release | Next bundle |
| --- | --- | --- |
| Horizontal | auto-applied on axis-aligned edges, glyph, click to select, Delete removes | keep |
| Vertical | auto-applied on axis-aligned edges, glyph, click to select, Delete removes | keep |
| Parallel | auto-applied when a new edge is near and parallel to an existing edge | keep, plus manual apply |
| Perpendicular | auto-applied when a new edge is near and perpendicular to an existing edge | keep, plus manual apply |
| Coincident | auto-applied when corners meet | keep, plus manual apply |
| Equal | planned | implement |
| Midpoint | planned | implement |
| Concentric | planned | implement |
| Tangent | planned | implement |
| Fix | planned | implement |
| Status | Fully constrained or Under constrained, from a simple degree-of-freedom count | solver-backed status |

A driving dimension still wins for size. A second driving dimension on the same rectangle side stays Reference, as before.

## Parts, names, and Move

| Behavior | After |
| --- | --- |
| A rectangle extruded from a sketch is named Panel 1, Panel 2, … | done |
| Double-click a name in the Parts list to rename | done |
| Move+Ctrl copy uses the next free number (`Panel 2`, `Box 2`) and does not append Copy | done |
| Move reports failure when the click hits nothing | done |
| Move snaps a face, face center, endpoint, or midpoint onto another Part | done |
| Move a selected sketch edge or vertex stretches the connected face | done — UI test in `tests/ui-edge-move-0145.mjs` |
| Move a whole sketch rectangle or face | done — UI test in `tests/ui-edge-move-0145.mjs` |

## Still out of scope for a small follow-up

These are documented SketchUp behaviors that this release does not try to finish: lasso select, Select context-menu subsets (Connected Faces, All with Same Tag, Invert), golden section, Alt inference toggle, Through Point, Extend Edge, Tape Measure guide modes, and component/group magenta inferences.

ChipCAD still cannot open a SolidCraft `.sc` file. Import accepts STEP, 3MF, STL, OBJ, SKP, and DAE.
