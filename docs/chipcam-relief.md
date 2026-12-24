# ChipCAD relief handoff for ChipCAM

ChipCAD stores each picture relief as a `relief` part in the `.chipcad.json` project. ChipCAM can pull the same solid as a height map or as a triangle mesh.

All units are millimetres. Height-map `v = 0` is the bottom of the picture as placed (the picture reads upright when viewed along `+normal`).

## List reliefs

`GET /api/chipcam/reliefs`

```json
{
  "format": "chipcad-relief-index-v1",
  "units": "mm",
  "reliefs": [
    {
      "part_id": "part_3",
      "name": "Relief: medallion",
      "source_name": "medallion.png",
      "visible": true,
      "settings": { "width_mm": 120, "height_mm": 120, "mode": "raised" },
      "image_px": [256, 256]
    }
  ],
  "handoff": {
    "heightmap": "/api/chipcam/relief/{part_id}",
    "mesh_stl": "/api/export/stl?part_id={part_id}",
    "mesh_3mf": "/api/export/3mf?part_id={part_id}"
  }
}
```

## Height map + mesh for one relief

`GET /api/chipcam/relief/{part_id}`  
or `GET /api/chipcam/relief?part_id={part_id}`

| Field | Meaning |
| --- | --- |
| `format` | `chipcad-relief-v1` |
| `width_mm`, `height_mm` | Finished plaque size along U and V |
| `base_thickness_mm` | Z of the uncarved back / minimum stock |
| `max_depth_mm` | Peak-to-valley relief depth |
| `mode` | `raised` (white stands proud of the base) or `recessed` (white cuts into the base) |
| `placement.origin` | World point of the U=0, V=0, Z=0 corner of the plaque bottom |
| `placement.u_axis`, `v_axis`, `normal` | Orthonormal frame. World = origin + U·x + V·y + N·z |
| `heightmap.nx`, `ny` | Sample counts |
| `heightmap.values_mm` | Row-major surface Z above the plaque bottom, length `nx * ny` |
| `heightmap.normalized_0_1` | Same grid after invert / smooth, before mapping to mm |
| `mesh.positions` | Flat XYZ triples of the watertight solid |
| `mesh.indices` | Triangle indices |

ChipCAM 3D relief (raster / waterline) can:

1. Sample `heightmap.values_mm` on a regular grid in the placement frame, or
2. Import the STL/3MF of that `part_id`.

The plaque bottom sits on the placement plane. Raised tops go up to `base_thickness_mm + max_depth_mm`. Recessed tops go down from `base_thickness_mm` by up to `max_depth_mm`, leaving at least 0.2 mm.

## Photo to depth

`GET /api/relief/depth-status` reports the method. This build uses **luminance + edge-aware smoothing** and labels it in the UI. No neural depth weights are bundled.
