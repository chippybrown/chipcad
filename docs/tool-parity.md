# ChipCAD tool parity audit

ChipCAD’s tools should look and feel like the apps they came from. Direct modeling follows SketchUp. Sketch editing follows Fusion. Geometry and sketch-kernel behavior follow SolidCraft, the engine ChipCAD already uses. History storage can differ. The behavior while you use a tool should not.

This audit is for ChipCAD 0.1.43. Rules are written in our own words. Sources:

- SketchUp: [Selecting Geometry](https://help.sketchup.com/en/sketchup/selecting-geometry), [Drawing basics](https://help.sketchup.com/en/sketchup/introducing-drawing-basics-and-concepts), [Basic shapes](https://help.sketchup.com/en/sketchup/drawing-basic-shapes), [Push/Pull](https://help.sketchup.com/en/sketchup/pushing-and-pulling-shapes-3d), [Offset](https://help.sketchup.com/en/sketchup/offsetting-line-existing-geometry), [Move](https://help.sketchup.com/en/sketchup/moving-entities-around), [Rotate](https://help.sketchup.com/en/sketchup/flipping-mirroring-rotating-and-arrays), [Scale](https://help.sketchup.com/en/sketchup/scaling-your-model-or-parts-your-model), [Tape Measure](https://help.sketchup.com/en/measuring-distance), [Guides](https://help.sketchup.com/en/using-guides), [Dimensions](https://help.sketchup.com/en/sketchup/adding-text-labels-and-dimensions-model), [Viewing](https://help.sketchup.com/en/sketchup/viewing-model), [Measurements](https://help.sketchup.com/en/using-measurements-box), [Erase and Undo](https://help.sketchup.com/en/sketchup/erasing-and-undoing)
- Fusion: [Trim / Extend](https://help.autodesk.com/view/fusion360/ENU/?guid=SKT-TRIM-EXTEND), [Offset](https://help.autodesk.com/view/fusion360/ENU/?guid=SKT-OFFSET), [Sketch dimensions](https://help.autodesk.com/view/fusion360/ENU/?contextId=SKT-CREATE-DIMENSIONS), [Sketch modify tools](https://help.autodesk.com/view/fusion360/ENU/?guid=SKT-SKETCH-MODIFY-TOOLS), [Extrude](https://help.autodesk.com/view/fusion360/ENU/?guid=SLD-EXTRUDE-SOLID), [Press Pull](https://help.autodesk.com/view/fusion360/ENU/?guid=GUID-02F9ADA3-7556-42A9-8AD1-552728D537AB), [Timeline](https://help.autodesk.com/view/fusion360/ENU/?contextId=LP-STEPS-P13N-SNP-GS-OTH-CRD-2)
- SolidCraft: [sketching guide](https://github.com/tangency-labs/solidcraft/blob/main/docs/book/src/guide/sketching.md), [features list](https://github.com/tangency-labs/solidcraft/blob/main/docs/features.md)

Status meanings: **pass** already matched, **fixed** changed in 0.1.43, **fail** still wrong, **missing** not present, **deferred** left for later, **disputed** listed for Chip to choose.

## How to read the table

Each row names the reference app or apps and the rule those apps share, or the rule of the app the tool came from. If the apps disagree, the row is marked disputed and the choice is in the next section. ChipCAD keeps its current behavior on disputed items unless Chip already asked for a specific change in this release.

## Audit table

| Tool | Reference | Rule | ChipCAD now | Status |
| --- | --- | --- | --- | --- |
| Select, click | SketchUp | One click selects the edge, face, or object under the cursor. Empty space clears the selection. | Click selects a part face, edge, corner, or sketch. Empty space clears. Left-click on a face also opens the face helper. | fixed |
| Select, double-click face | SketchUp | Double-click a face selects that face and its bounding edges. | Double-click a solid face selects the face and its edges. | pass |
| Select, double-click edge | SketchUp | Double-click an edge selects that edge and the faces that touch it. | Double-click an edge now selects the edge and connected faces. | fixed |
| Select, triple-click | SketchUp | Triple-click selects everything connected, such as a whole box. | Triple-click selects the whole part. | pass |
| Select, window / crossing | SketchUp | Drag left to right selects only what is fully inside. Drag right to left selects anything the box touches. | Box select uses that convention and now includes sketch lines, loose faces, and parts. | fixed |
| Select, add / subtract | SketchUp | Ctrl adds, Shift toggles, Shift+Ctrl subtracts. | Shift/Ctrl/Cmd add or toggle. Subtract-only is not a separate mode. | deferred |
| Eraser | SketchUp | Click an edge to erase it and the faces it bounds. Drag across edges to erase several. Faces are not erased by clicking the face itself. | Eraser still deletes a whole sketch or a whole part. Trim is the tool for cutting a line. | disputed |
| Line | SketchUp | Click start, click end, keep chaining. Length shows while drawing. Typed length + Enter sets the segment. Closed loops become faces. | Line chains, typed length, and closed-loop faces work. Esc now keeps completed segments. | fixed |
| Line, Esc | SketchUp | Esc while placing the first point starts over. | Esc after completed segments keeps those segments and leaves the tool. Chip asked for this in 0.1.43. | fixed |
| Rectangle | SketchUp | Two corners make a rectangular face. Type length, width. Square inference when sides match. | Rectangle leaves a flat face. Typed size works. It no longer jumps into Push/Pull. | fixed |
| Circle | SketchUp | Click center, move out for radius, click to finish. Creates a circular face. | Circle leaves a flat face. ChipCAD sizes with the wheel rather than mouse drag. | disputed |
| Polygon | SketchUp | Center and radius make a regular polygon face. Type side count. | Polygon leaves a flat face and accepts a typed radius. | fixed |
| Arc | SketchUp | Two-point, three-point, or center arc. A closed arc loop can become a face. | Arc tool exists. Closed arc loops become faces through the same finalize path. | pass |
| Push/Pull | SketchUp | Click a face, drag or type a distance. Any planar face, including circles and freeform faces. Hover another face to go up to it. | Push/Pull starts only when chosen. Loose closed loops count as faces and up-to targets. Distance 0 or close keeps the face. | fixed |
| Push/Pull, double-click repeat | SketchUp | After one push/pull, double-click another face to repeat the last distance. Ctrl+double-click stacks a new start face. | Double-click repeats the last distance. Ctrl uses New Part for a stacked start. | fixed |
| Extrude vs Push/Pull | Fusion, SolidCraft | Fusion Extrude / Press Pull and SolidCraft Extrude take a sketch profile or face, then a distance or up-to, and record a feature. | ChipCAD still uses a Push/Pull panel rather than a Fusion Extrude dialog. | disputed |
| Offset | SketchUp, Fusion, SolidCraft | Make a parallel copy at a typed or dragged distance. | Offset still uses ChipCAD’s drag-and-click flow and leaves a flat face. Associative offset and auto offset dimensions differ by app. | disputed |
| Trim | Fusion, SolidCraft | Click the piece of a curve to cut it back to the nearest crossing. | Trim sits next to Erase and cuts the clicked side back to the nearest intersection. | fixed |
| Extend | Fusion, SolidCraft | Click a curve end to lengthen it to the next boundary. | Extend lengthens the nearer end to the next boundary. | fixed |
| Sketch Fillet | Fusion, SolidCraft | Round a sketch corner by a radius. | Sketch fillet exists. Solid fillet/chamfer also exist. | pass |
| Constraints | Fusion, SolidCraft | Horizontal, vertical, equal, parallel, and similar constraints hold sketch geometry. SketchUp has no sketch constraint system. | Constraint tool is listed. Full solver parity is not complete. | disputed |
| Sketch dimensions | Fusion, SolidCraft | Place a dimension, type a value, and the sketch updates. Driving and driven modes exist. | ChipCAD dimensions are placed callouts. Editing a part-size dimension can drive the part. Sketch driving dimensions are incomplete. | disputed |
| Move | SketchUp | Click a base point, move, click to place. Shift locks an axis. Typed distance works. | Move, axis lock, and typed distance work. | pass |
| Move, Ctrl copy | SketchUp | Ctrl toggles copy so the original stays. | Ctrl toggles copy. | pass |
| Move arrays | SketchUp | After a copy, `3x` / `x3` repeats the spacing; `3/` / `/3` divides the span. | After a copy, those typed arrays create the extra copies. | fixed |
| Rotate | SketchUp | Set a pivot, a reference arm, then the angle. Type degrees. | Rotate uses pivot, arm, and typed angle. | pass |
| Scale | SketchUp | Corner grips scale uniformly. Edge grips stretch one direction. Type a factor. | Scale cage with corner and edge grips, typed factor. | pass |
| Tape Measure and guides | SketchUp | Measure between points. Pull a guide from an edge. Type a distance. | Tape measure and guides exist, with typed offsets. | pass |
| Dimension | SketchUp | Click two points or an edge, pull the dimension out, click to place. | Dimension tool places a 3D callout. Neighboring offsets snap together. | fixed |
| Orbit, Pan, Zoom | SketchUp | Middle-drag orbits, Shift+middle pans, wheel zooms. Zoom extents fits the model. | SketchUp mouse map is the default. Fit view exists. | pass |
| Inference, endpoint | SketchUp | Green endpoint snap with a tooltip. | Endpoint snap and tooltip are present. | pass |
| Inference, midpoint | SketchUp | Midpoint snap on an edge. | Midpoint snap is present. | pass |
| Inference, on edge / on face | SketchUp | Cursor can sit on an edge or on a face. | On Edge and On Face snaps are present. | pass |
| Inference, axis lock | SketchUp | Near an axis the line turns red, green, or blue. Shift locks the current inference. Arrows lock X/Y/Z. | Axis capture is about 1.5°. Shift and arrows still lock. | fixed |
| Measurements box | SketchUp | Type a length, angle, or size and press Enter. Units can be included. | Typed values go to the active tool, including `20'` while Line is active. | pass |
| Auto face creation | SketchUp | Joined edges that close a loop create a face. Shape tools create faces. | Closed loops, including separately drawn welded lines, create a flat face. | fixed |
| Edge welding / splitting | SketchUp | Shared endpoints join. A line drawn across a face splits the face. | Coincident endpoints weld. Zero-length clicks are ignored. Face splitting on solids is only partial. | fixed |
| Undo / Redo | SketchUp, Fusion, SolidCraft | Undo reverses the newest action. Redo restores it. | One global stack. Sketch edits, deletes, dimensions, trim, and extend commit to that stack. Ctrl+Z / Ctrl+Y pop newest first. | fixed |
| Delete key | SketchUp, Fusion, SolidCraft | Delete or Backspace removes the current selection. | Delete/Backspace deletes the selection as one undo step, and does not fire while typing in a field. | fixed |
| History feel | Fusion, SolidCraft | Features stay editable after they are made. Undo is separate from editing an earlier feature. | Part Steps and History already exist. Sketch edits now join the same undo stack. Full Fusion timeline reorder is not in this release. | deferred |

## Clear failures fixed in 0.1.43

These were wrong against every relevant reference, or Chip asked for them explicitly:

- Closed shapes stay faces until Push/Pull is chosen.
- Loose closed loops are faces and Push/Pull up-to targets.
- Left-click on a face interior selects it and opens the helper.
- Undo is one newest-first stack.
- Esc in Line keeps completed segments.
- Axis inference is no longer sticky at 13–14°.
- Box select picks sketch lines, loose faces, and parts.
- Delete/Backspace deletes the selection.
- Separately drawn lines weld and can close into a face.
- Trim and Extend cut or lengthen to the nearest crossing.
- Dimension offsets snap to neighboring dimensions.
- Auto-dimension is a toggle, off by default.

## Differences: Chip to choose

These behaviors disagree across the reference apps. ChipCAD is left as it is now, except where the 0.1.43 request already named a choice. Recommended picks are suggestions only.

### 1. Offset workflow

- **SketchUp:** Click the face or selected loop, drag to a distance, click to place. Double-click another face to repeat the last offset.
- **Fusion:** Select curves in the active sketch, then set One Side, Two Sides, or Symmetric in a dialog and confirm.
- **SolidCraft:** Click a curve or chain, type a distance, and the offset stays linked to its sources with a distance dimension.
- **ChipCAD now:** Click a closed sketch or face, drag or type a distance, click to place. The result is a new unlinked face.
- **Recommended pick:** Keep SketchUp’s drag-and-type feel for direct modeling, and add an optional linked offset distance later if Chip wants Fusion/SolidCraft associativity.

### 2. Offset dimensions

- **SketchUp:** Offset does not automatically place a dimension. You add one yourself if you want it.
- **Fusion:** Creating an offset also shows an offset dimension and an offset constraint.
- **SolidCraft:** The offset distance is a dimension like any other sketch dimension.
- **ChipCAD now:** Auto Dims, when on, places one offset-distance dimension and does not repeat a length the source already shows.
- **Recommended pick:** Keep the Auto Dims toggle. Leave it off by default so SketchUp users are not surprised, and turn it on for Fusion-style sketch work.

### 3. Trim feel

- **Fusion:** Hover to preview the piece that will go, then click. If nothing crosses the curve, Trim deletes that curve.
- **SolidCraft:** Click the piece to remove it. A drag path can trim several pieces in one undo step.
- **SketchUp / LayOut:** Hover the path, then click. A fence can trim several entities.
- **ChipCAD now:** Click the side of a line to cut it back to the nearest intersection. No hover preview and no drag-across trim yet.
- **Recommended pick:** Add Fusion’s hover preview next. Leave drag-across trim for a later pass.

### 4. Extend feel

- **Fusion:** Hover to preview the extension, then click. If nothing is in the way, Extend does nothing.
- **SolidCraft:** Lengthen the chosen end to the first curve in its way. Constraints can block the extend.
- **ChipCAD now:** Click near a line end to lengthen it to the next boundary. No hover preview.
- **Recommended pick:** Add the hover preview so Extend feels like Fusion.

### 5. Push/Pull vs Extrude

- **SketchUp:** Push/Pull is a direct face drag. Double-click repeats the last distance. There is no feature dialog.
- **Fusion:** Press Pull on a profile opens Extrude. You set distance, direction, and Join/Cut/New Body, then OK. The feature stays on the timeline.
- **SolidCraft:** Extrude takes a finished sketch profile and creates a solid feature.
- **ChipCAD now:** Push/Pull panel with Auto/Join/Cut/New Part, typed distance, and up-to. Drawing no longer opens that panel by itself.
- **Recommended pick:** Keep SketchUp Push/Pull as the default direct-modeling tool. Do not switch the main tool to a Fusion Extrude dialog unless Chip wants that.

### 6. Dimension placement and driving

- **SketchUp:** Dimensions are annotations pulled off the model. Editing a dimension can resize a simple object, but sketches are not a constraint system.
- **Fusion:** Sketch dimensions are created in the sketch, then placed. A driving dimension changes the geometry. A driven dimension only reports.
- **SolidCraft:** Sketch dimensions drive or report. Typed values while drawing become dimensions.
- **ChipCAD now:** Dimensions are 3D callouts. Some part-size dimensions can drive a box or cylinder. New lines are not automatically constrained.
- **Recommended pick:** Keep SketchUp-style 3D dimensions for model markup. Add Fusion/SolidCraft driving sketch dimensions as a separate sketch mode if Chip wants parametric sketches.

### 7. Auto dimensions on new geometry

- **SketchUp:** Drawing a line or rectangle does not place dimensions.
- **Fusion:** Sketch geometry is usually dimensioned by the user after it is drawn. Offset is the main case that adds a dimension automatically.
- **SolidCraft:** Values typed while drawing become dimensions.
- **ChipCAD now:** Auto Dims is a toolbar/settings toggle, off by default.
- **Recommended pick:** Keep the toggle. That covers both habits without forcing either one.

### 8. Circle sizing

- **SketchUp:** After the center click, moving the mouse changes the radius.
- **Fusion:** Click center, then drag or type a diameter.
- **SolidCraft:** Click center, type a diameter or click to place.
- **ChipCAD now:** After the center click, only the wheel or a typed radius changes the size.
- **Recommended pick:** Restore SketchUp/Fusion mouse-drag sizing, and keep wheel and typed radius as extras.

### 9. Eraser

- **SketchUp:** The Eraser removes edges. Faces disappear when their bounding edges are gone. Shift hides instead of deleting.
- **Fusion:** Delete removes the selected sketch entities or features.
- **SolidCraft:** Delete removes the selected sketch curve. Trim is used to remove only the piece between crossings.
- **ChipCAD now:** Eraser deletes a whole sketch, guide, dimension, or part. Trim cuts a line.
- **Recommended pick:** Make Eraser remove the clicked sketch edge, and keep part delete on the selection/Delete key. That matches SketchUp for drawing and Fusion/SolidCraft for selection delete.

### 10. Sketch constraints

- **SketchUp:** No sketch constraint solver. Inference and typed sizes are the controls.
- **Fusion:** Constraints are a core sketch tool. Geometry turns constrained as you add them.
- **SolidCraft:** Constraints and dimensions solve together. A fully constrained sketch changes color.
- **ChipCAD now:** A Constraints tool is listed, but ChipCAD still behaves mostly like unconstrained SketchUp drawing.
- **Recommended pick:** Keep unconstrained SketchUp drawing as the default. Turn on Fusion/SolidCraft constraints only in an explicit sketch mode.

### 11. Selection model

- **SketchUp:** Click selects edges, faces, or objects. Window and crossing depend on drag direction. Double- and triple-click expand the selection.
- **Fusion:** Selection depends on the active mode: body, face, edge, or sketch curve. Window select is common, but it is not the same left-to-right / right-to-left rule.
- **SolidCraft:** Click selects sketch curves, faces, or bodies. Filters change what a click can pick.
- **ChipCAD now:** SketchUp-style click, double-click, triple-click, window, and crossing.
- **Recommended pick:** Keep the SketchUp selection model. It matches ChipCAD’s direct-modeling goal.

### 12. Undo vs timeline

- **SketchUp:** Linear undo/redo only. You cannot reopen an old Push/Pull as a feature.
- **Fusion:** Undo/redo exists, and the timeline also lets you edit or reorder earlier features.
- **SolidCraft:** Undo/redo exists, and features can be edited after they are created.
- **ChipCAD now:** Linear undo is global. Part Steps can roll back and edit earlier solid features. Sketch edits are undoable but not a full sketch timeline.
- **Recommended pick:** Keep newest-first undo. Keep Part Steps for solid features. Do not replace that with a Fusion timeline unless Chip asks.

### 13. Drawing environment

- **SketchUp:** Draw directly in the 3D model on the ground or on a face. There is no separate sketch mode.
- **Fusion:** Create Sketch, draw on that plane, then Finish Sketch before Extrude.
- **SolidCraft:** Same sketch-then-feature flow as Fusion.
- **ChipCAD now:** Draw in the 3D view, SketchUp-style. Closed shapes become faces in place.
- **Recommended pick:** Keep SketchUp’s draw-in-place model. A Fusion sketch mode can be added later without changing the default.

### 14. Line Esc

- **SketchUp:** Esc abandons the point being placed. Completed edges already in the model stay.
- **Fusion / SolidCraft:** Esc ends or cancels the current sketch command, depending on the tool.
- **ChipCAD now:** Esc keeps every completed segment, drops only the rubber-band segment, and leaves the tool. Chip asked for this in 0.1.43.
- **Recommended pick:** Keep Chip’s 0.1.43 rule. It is close to SketchUp once segments are committed, and it stops Esc from wiping a chain.

### 15. Face helper on left-click

- **SketchUp:** Left-click selects. Tools start from the toolbar or a shortcut. Right-click opens the context menu.
- **Fusion:** Left-click selects. The contextual toolbar and marking menu offer commands.
- **ChipCAD now:** Left-click selects a face and opens the helper menu. Right-click still opens the context menu.
- **Recommended pick:** Keep the left-click helper. Chip asked for it, and it is closer to Fusion’s contextual tools than to SketchUp’s select-only click.

## Deferred

- Eraser still deletes whole sketches or parts rather than a single solid edge.
- Trim and Extend do not yet show a Fusion-style hover preview.
- Offset is not associative.
- Sketch driving dimensions and a full constraint solver are incomplete.
- Circle sizing still uses the wheel rather than mouse drag.
- Subtract-only selection is not a separate modifier.
- Fusion timeline reorder is not part of this release.
- Solid face splitting by drawing a line across a face is only partial.

## Tests

Automated checks live in `tests/cad-ops.test.js` and the undo tests in `src/history.rs`. They cover axis snap tolerance, endpoint welding and face loops, Esc commit, window/crossing select, dimension offset snap, trim/extend, move arrays, Push/Pull repeat, and newest-first undo.
