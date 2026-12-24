# SketchUp interaction behavior checklist

ChipCAD 0.1.44. Sources are SketchUp’s own help pages, read 2026-12-24:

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
| After (0.1.44) | 40 | 14 | 6 |

## Drawing and faces

| Behavior (SketchUp help) | Before | After |
| --- | --- | --- |
| Line tool: click start, click end; rubber-band follows the cursor; length shows while drawing | works | done — typed length and x,y place line points |
| Esc cancels the in-progress line and starts over | works | works |
| Joining lines into a closed loop creates a face | partial | done — triangle closed loop becomes a face |
| A line or curve drawn on an existing face splits that face | missing | done — line on a face splits it into faces |
| Rectangle, circle, and polygon tools create faces | works | done — rectangle creates a face |
| Rectangle can be drawn on the ground, on a face, and inferred from existing geometry | partial | done — second rectangle inferred from existing corners |
| Rectangle Measurements box: type `length,width` and Enter | works | done — rectangle typed length,width |
| Rectangle: one value and a comma changes only that side (`3,` or `,3`) | missing | partial — the rectangle handler accepts one side; no dedicated UI test |
| Rectangle: negative typed size flips direction | missing | missing |
| Square inference while drawing a rectangle | works | works |
| Golden-section inference while drawing a rectangle | missing | missing |
| Shift locks the square (or golden-section) inference while dragging | missing | missing |
| Circle: Measurements box sets radius; typed sides use `s` | partial | partial |
| Endpoints of separately drawn edges weld | partial | done — triangle closed loop becomes a face |
| Eraser click on an edge removes the edge and adjacent face | partial | partial |
| No automatic Push/Pull after a face is created | works | works |

## Point inferences

| Behavior | Before | After |
| --- | --- | --- |
| Origin inference at the axis intersection | works | works |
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
| On Red / On Green / On Blue axis while drawing | works | done — right arrow locks red axis |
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

## Selection

| Behavior | Before | After |
| --- | --- | --- |
| Select tool (Space): click an edge, face, or object | partial | done — single-click selects a sketch edge |
| Click empty space clears the selection | works | works |
| Hover highlights the edge or face under the cursor | partial | partial — sketch hover highlights the edge; 3D edge hover already worked |
| Single-click a 2D sketch edge selects that edge | missing | done — single-click selects a sketch edge |
| Single-click a 3D part edge selects that edge | works | works |
| Double-click a face selects the face and its bounding edges | partial | done — double-click face selects face and bounding edges |
| Double-click an edge selects the edge and connected faces | partial | partial — sketch double-click on an edge selects that edge and its face |
| Triple-click selects all connected entities | partial | done — triple-click selects connected geometry |
| Ctrl (Windows) / Option (macOS) adds to the selection | partial | done — ctrl-click adds a sketch edge |
| Shift toggles an entity in or out of the selection | partial | done — shift-click toggles sketch edges; shift-click removes a selected edge |
| Shift+Ctrl subtracts from the selection | missing | partial — implemented for sketch edges and part edges; no dedicated UI test |
| Drag right selects only entities fully inside the box; drag left selects crossing entities | partial | partial |
| Ctrl+A / Command+A selects all | partial | partial |

## Dimensions

| Behavior | Before | After |
| --- | --- | --- |
| Dimension tool: click start point, click end point, pull out, click to place | works | works |
| Click a single line to dimension its length, then move to pull the dimension out | missing | done — dimension click on edge places a length dimension |
| Dimension can start or end at endpoint, midpoint, on-edge, intersection, or center | partial | partial |
| Dimension stays associated and updates when the model changes | partial | done — typing a driving dimension moves sketch geometry |
| SketchUp dimensions are annotations: editing the text breaks the association and does not resize the model | n/a | ChipCAD sketch dimensions are driving by default — typing a driving dimension moves sketch geometry |

ChipCAD rule for this release, which is not SketchUp’s annotation behavior: a dimension on sketch geometry is driving by default, and typing a value moves the geometry. Reference only when the sketch is already constrained or the user switches the dimension to Reference. See “Chip to choose” in the pull request.

## Still out of scope for a small follow-up

These are documented SketchUp behaviors that this release does not try to finish: lasso select, Select context-menu subsets (Connected Faces, All with Same Tag, Invert), golden section, Alt inference toggle, Through Point, Extend Edge, Tape Measure guide modes, and component/group magenta inferences.
