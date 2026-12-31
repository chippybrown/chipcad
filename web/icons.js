// ChipCAD v0.1.4 — Original Custom SVG Icon Set (24x24 geometric CAD iconography)

export const ICONS = {
  // Select & Erase
  select: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3l14 8-6.2 1.8L11 19 5 3z" fill="currentColor" fill-opacity="0.14"/></svg>',
  eraser: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15.5 4.5l4 4-8.5 8.5H6l-2.5-2.5 12-10z" fill="currentColor" fill-opacity="0.14"/><path d="M11 8.5l4.5 4.5"/><path d="M3 20h18"/></svg>',
  trim: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 18L14 8"/><path d="M10 4l10 10"/><path d="M14 8l-3 3" /><circle cx="14" cy="8" r="1.6" fill="currentColor"/></svg>',
  extend: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 12h11"/><path d="M15 12l5 0"/><path d="M17 9l3 3-3 3"/><path d="M20 5v14" stroke-dasharray="2 2"/></svg>',
  paint: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12l7-7 7 7-7 7-7-7z" fill="currentColor" fill-opacity="0.14"/><path d="M11 5V2"/><path d="M19 14c1.2 1.5 2 2.8 2 4a2 2 0 1 1-4 0c0-1.2.8-2.5 2-4z" fill="currentColor" fill-opacity="0.28"/></svg>',

  // Draw 2D
  line: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><line x1="5" y1="19" x2="19" y2="5"/><circle cx="5" cy="19" r="2.2" fill="currentColor"/><circle cx="19" cy="5" r="2.2" fill="currentColor"/></svg>',
  rect: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="4" y="6" width="16" height="12" rx="1" fill="currentColor" fill-opacity="0.12"/><circle cx="4" cy="6" r="1.8" fill="currentColor"/><circle cx="20" cy="18" r="1.8" fill="currentColor"/></svg>',
  center_rect: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="4" y="6" width="16" height="12" rx="1" fill="currentColor" fill-opacity="0.12"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/><circle cx="20" cy="18" r="1.6" fill="currentColor"/></svg>',
  rot_rect: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M5 13l9-8 5 6-9 8-5-6z" fill="currentColor" fill-opacity="0.14"/><circle cx="5" cy="13" r="1.7" fill="currentColor"/><circle cx="14" cy="5" r="1.7" fill="currentColor"/></svg>',
  circle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8" fill="currentColor" fill-opacity="0.12"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/><line x1="12" y1="12" x2="19.5" y2="9.5" stroke-dasharray="2 2"/></svg>',
  circle_2pt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8" fill="currentColor" fill-opacity="0.12"/><circle cx="4" cy="12" r="1.7" fill="currentColor"/><circle cx="20" cy="12" r="1.7" fill="currentColor"/><line x1="4" y1="12" x2="20" y2="12" stroke-dasharray="2 2"/></svg>',
  circle_3pt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8" fill="currentColor" fill-opacity="0.12"/><circle cx="12" cy="4" r="1.6" fill="currentColor"/><circle cx="5.2" cy="16.5" r="1.6" fill="currentColor"/><circle cx="18.8" cy="16.5" r="1.6" fill="currentColor"/></svg>',
  polygon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><polygon points="12,3 20,7.5 20,16.5 12,21 4,16.5 4,7.5" fill="currentColor" fill-opacity="0.12"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/></svg>',
  arc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M4 17A10 10 0 0 1 20 17"/><circle cx="4" cy="17" r="2" fill="currentColor"/><circle cx="20" cy="17" r="2" fill="currentColor"/><circle cx="12" cy="9" r="1.6" fill="currentColor" opacity="0.6"/></svg>',
  spline: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M3 18C6 6 12 6 13 12s5 6 8-6"/><circle cx="3" cy="18" r="1.8" fill="currentColor"/><circle cx="13" cy="12" r="1.8" fill="currentColor"/><circle cx="21" cy="6" r="1.8" fill="currentColor"/></svg>',
  slot: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="8" width="18" height="8" rx="4" fill="currentColor" fill-opacity="0.12"/><line x1="7" y1="12" x2="17" y2="12" stroke-dasharray="2 2"/><circle cx="7" cy="12" r="1.5" fill="currentColor"/><circle cx="17" cy="12" r="1.5" fill="currentColor"/></svg>',
  ellipse: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><ellipse cx="12" cy="12" rx="9" ry="5.5" fill="currentColor" fill-opacity="0.12"/><line x1="3" y1="12" x2="21" y2="12" stroke-dasharray="2 2" opacity="0.6"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/></svg>',
  rounded_rect: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="4" y="6" width="16" height="12" rx="4.5" fill="currentColor" fill-opacity="0.12"/><path d="M16 6a4.5 4.5 0 0 1 4 4.5" stroke-width="2.4"/></svg>',

  // Sketch Modify
  offset: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="1.5"/><rect x="7" y="8" width="10" height="8" rx="1" fill="currentColor" fill-opacity="0.16" stroke-dasharray="2.5 1.5"/></svg>',
  sketch_fillet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 19V11a7 7 0 0 1 7-7h8"/><path d="M4 11V4h7" stroke-dasharray="2 2" opacity="0.45"/><circle cx="11" cy="11" r="1.6" fill="currentColor"/></svg>',
  mirror_2d: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><line x1="12" y1="3" x2="12" y2="21" stroke-dasharray="2.5 2"/><polygon points="3,17 9,7 9,17" fill="currentColor" fill-opacity="0.18"/><polygon points="21,17 15,7 15,17"/></svg>',
  sketch_pattern: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="4" y="4" width="6" height="6" rx="1" fill="currentColor" fill-opacity="0.22"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></svg>',
  construction_toggle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><line x1="4" y1="18" x2="20" y2="6" stroke-dasharray="3.5 3"/><circle cx="4" cy="18" r="1.8" fill="currentColor"/><circle cx="20" cy="6" r="1.8" fill="currentColor"/></svg>',
  constraints: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><line x1="4" y1="17" x2="20" y2="17"/><line x1="12" y1="5" x2="12" y2="17"/><rect x="12" y="13" width="4" height="4" fill="currentColor" fill-opacity="0.2"/></svg>',
  project_intersect: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><polygon points="5,5 19,5 15,10 9,10" fill="currentColor" fill-opacity="0.12"/><polygon points="4,19 20,19 16,14 8,14" fill="currentColor" fill-opacity="0.22"/><line x1="9" y1="10" x2="8" y2="14" stroke-dasharray="2 2"/><line x1="15" y1="10" x2="16" y2="14" stroke-dasharray="2 2"/></svg>',
  sketch_heal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 16l5-9 4 6 3-4 4 7"/><circle cx="9" cy="7" r="1.6" fill="currentColor"/><circle cx="18.5" cy="16.5" r="1.7" fill="#ef4444"/><path d="M14 18.5c1.4 1.6 3.8 1.6 5.2 0"/></svg>',

  // Create 3D
  polypipe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18c4 0 4-12 9-12s4 8 9 8" stroke-width="4.2" opacity="0.35"/><path d="M3 18c4 0 4-12 9-12s4 8 9 8"/><ellipse cx="3" cy="18" rx="1.4" ry="2.4" fill="currentColor" fill-opacity="0.2"/><ellipse cx="21" cy="14" rx="1.4" ry="2.4"/></svg>',
  push_pull: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M4 15l8 4 8-4v-5l-8 4-8-4v5z" fill="currentColor" fill-opacity="0.14"/><path d="M4 10l8-4 8 4-8 4-8-4z"/><path d="M12 10V3m0 0l-3 3m3-3l3 3" stroke-linecap="round"/></svg>',
  follow_me: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 18V9a5 5 0 0 1 5-5h10"/><rect x="16" y="2" width="5" height="5" rx="1" fill="currentColor" fill-opacity="0.18"/><path d="M9 18v-5a4 4 0 0 1 4-4h3" stroke-dasharray="2 2"/></svg>',
  revolve: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><line x1="12" y1="3" x2="12" y2="21" stroke-dasharray="2.5 2"/><path d="M12 6c5 0 8 2.7 8 6s-3 6-8 6" fill="currentColor" fill-opacity="0.14"/><path d="M5 9.5A8 4 0 1 0 19 9.5"/></svg>',
  loft: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><ellipse cx="12" cy="6" rx="5" ry="2.5" fill="currentColor" fill-opacity="0.14"/><rect x="4" y="15" width="16" height="5" rx="1.5" fill="currentColor" fill-opacity="0.14"/><line x1="7" y1="6.5" x2="4.5" y2="16"/><line x1="17" y1="6.5" x2="19.5" y2="16"/></svg>',
  artwork_vcarve: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M12 6v12M8 18h8"/><path d="M5 14l7 5 7-5" stroke-dasharray="2 2"/></svg>',
  text_tool: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 19.5l4.2-4.2"/><path d="M3.2 19.8l.9-3.1 2.2 2.2z" fill="currentColor"/><path d="M9 4.5h11.2a1.6 1.6 0 0 1 1.6 1.6v7.2a1.6 1.6 0 0 1-1.6 1.6H13l-3.2 2.6V14.9H9A1.6 1.6 0 0 1 7.4 13.3V6.1A1.6 1.6 0 0 1 9 4.5z" fill="currentColor" fill-opacity="0.14"/><path d="M10.4 8h8M10.4 10.6h5.6"/></svg>',
  text_screen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="14" rx="2" fill="currentColor" fill-opacity="0.12"/><path d="M7 10h10M7 13.2h7"/></svg>',
  text_3d: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5.2 19.2L11.2 4.8h2.2L19.4 19.2h-2.7l-1.2-3.3H9.1L7.9 19.2H5.2zm4.6-5.6h4.8L12.2 7.8 9.8 13.6z" fill="currentColor" stroke="none"/><path d="M13.4 4.8l2.1-1.1 5.6 13.4-2.1 1.1" fill="currentColor" fill-opacity="0.22" stroke="none"/></svg>',

  // Solid Modify
  fillet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 20V11a7 7 0 0 1 7-7h9v16H4z" fill="currentColor" fill-opacity="0.12"/><path d="M4 11a7 7 0 0 1 7-7" stroke-width="2.5"/></svg>',
  chamfer: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><polygon points="4,20 4,11 11,4 20,4 20,20" fill="currentColor" fill-opacity="0.12"/><line x1="4" y1="11" x2="11" y2="4" stroke-width="2.6"/></svg>',
  shell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><rect x="6.5" y="7.5" width="11" height="9" rx="1" fill="currentColor" fill-opacity="0.16"/></svg>',
  hole_wizard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M4 5h16v5h-4v9H8v-9H4V5z" fill="currentColor" fill-opacity="0.15"/><line x1="12" y1="3" x2="12" y2="21" stroke-dasharray="2 2"/></svg>',
  woodwork_joints: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 5h8v4h4V5h6v14h-6v-4h-4v4H3V5z" fill="currentColor" fill-opacity="0.15"/><path d="M11 9h4v6h-4V9z" fill="currentColor" fill-opacity="0.28"/></svg>',
  boolean_combine: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="7" width="11" height="11" rx="1.5" fill="currentColor" fill-opacity="0.14"/><circle cx="15" cy="10" r="6" fill="currentColor" fill-opacity="0.14"/></svg>',
  split_body: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="6" width="7" height="12" rx="1" fill="currentColor" fill-opacity="0.14"/><rect x="14" y="6" width="7" height="12" rx="1" fill="currentColor" fill-opacity="0.14"/><line x1="12" y1="3" x2="12" y2="21" stroke-dasharray="2.5 2"/></svg>',
  rib_emboss: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M4 19V5h4v10h12v4H4z" fill="currentColor" fill-opacity="0.12"/><polygon points="8,7 17,15 8,15" fill="currentColor" fill-opacity="0.26"/></svg>',
  draft: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><polygon points="6,5 18,5 21,19 3,19" fill="currentColor" fill-opacity="0.14"/><line x1="6" y1="5" x2="6" y2="19" stroke-dasharray="2 2" opacity="0.5"/></svg>',
  thread: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="7" y="4" width="10" height="16" rx="1.5" fill="currentColor" fill-opacity="0.12"/><line x1="7" y1="8" x2="17" y2="6.5"/><line x1="7" y1="12" x2="17" y2="10.5"/><line x1="7" y1="16" x2="17" y2="14.5"/></svg>',
  direct_face: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="6" width="11" height="12" rx="1" fill="currentColor" fill-opacity="0.16"/><path d="M16 12h5m0 0l-2.5-2.5M21 12l-2.5 2.5" stroke-linecap="round"/></svg>',

  // Transform & Assembly
  move: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18M3 12h18"/><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/></svg>',
  rotate: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v5h-5"/></svg>',
  scale: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="10" height="10" rx="1" fill="currentColor" fill-opacity="0.16"/><path d="M13 11l7-7m0 0h-5m5 0v5"/><path d="M3 7V4h3"/></svg>',
  mirror_3d: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><line x1="12" y1="3" x2="12" y2="21" stroke-dasharray="2.5 2"/><path d="M3 8l6-2v12l-6-2V8z" fill="currentColor" fill-opacity="0.18"/><path d="M21 8l-6-2v12l6-2V8z"/></svg>',
  pattern_3d: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M4 9l4-2 4 2v5l-4 2-4-2V9z" fill="currentColor" fill-opacity="0.22"/><path d="M12 13l4-2 4 2v5l-4 2-4-2v-5z" fill="currentColor" fill-opacity="0.12"/><path d="M12 5l4-2 4 2v4l-4 2-4-2V5z"/></svg>',
  align: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><line x1="4" y1="4" x2="4" y2="20" stroke-width="2.2"/><rect x="7" y="6" width="13" height="4.5" rx="1" fill="currentColor" fill-opacity="0.16"/><rect x="7" y="13.5" width="8" height="4.5" rx="1" fill="currentColor" fill-opacity="0.16"/></svg>',
  assemblies: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="4" width="8" height="7" rx="1.5" fill="currentColor" fill-opacity="0.18"/><rect x="13" y="13" width="8" height="7" rx="1.5" fill="currentColor" fill-opacity="0.18"/><path d="M11 7.5h5v5.5" stroke-linecap="round"/><circle cx="16" cy="7.5" r="1.5" fill="currentColor"/></svg>',

  // Measure & Ref
  tape: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3 16L16 3l5 5L8 21 3 16z" fill="currentColor" fill-opacity="0.12"/><path d="M7.5 11.5l2 2M10.5 8.5l1.5 1.5M13.5 5.5l2 2"/></svg>',
  dim: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><line x1="4" y1="6" x2="4" y2="18"/><line x1="20" y1="6" x2="20" y2="18"/><line x1="4" y1="12" x2="20" y2="12"/><path d="M7 9.5L4 12l3 2.5M17 9.5l3 2.5-3 2.5"/></svg>',
  protractor: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3 18a9 9 0 0 1 18 0H3z" fill="currentColor" fill-opacity="0.12"/><line x1="12" y1="18" x2="18" y2="9"/><circle cx="12" cy="18" r="1.5" fill="currentColor"/></svg>',
  construction_geom: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><polygon points="4,15 12,19 20,15 12,11" fill="currentColor" fill-opacity="0.14" stroke-dasharray="2.5 1.5"/><line x1="12" y1="3" x2="12" y2="21" stroke-dasharray="2 2"/><circle cx="12" cy="15" r="1.8" fill="currentColor"/></svg>',
  section: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="4" y="4" width="16" height="16" rx="1.5" stroke-dasharray="3 2"/><line x1="2" y1="12" x2="22" y2="12" stroke-width="2.4"/><path d="M12 12v6m0 0l-2.5-2.5M12 18l2.5-2.5"/></svg>',
  mass_props: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M6 19h12l-1.5-10h-9L6 19z" fill="currentColor" fill-opacity="0.16"/><circle cx="12" cy="6.5" r="2.5"/></svg>',

  // I/O & Sheets
  dxf_svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2" fill="currentColor" fill-opacity="0.1"/><path d="M7 15l3-6 4 4 3-5"/><circle cx="7" cy="15" r="1.2" fill="currentColor"/><circle cx="17" cy="8" r="1.2" fill="currentColor"/></svg>',
  mesh_slicer: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><polygon points="12,3 21,8 21,16 12,21 3,16 3,8" fill="currentColor" fill-opacity="0.12"/><line x1="12" y1="3" x2="12" y2="21"/><line x1="3" y1="8" x2="21" y2="16"/><line x1="21" y1="8" x2="3" y2="16"/></svg>',
  parameters: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 19c2-6 3-12 6-14 1.5-1 3.5-1 4 .5"/><line x1="5" y1="11" x2="13" y2="11"/><path d="M14 14l5 5m0-5l-5 5"/></svg>',
  drawings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="1.5" fill="currentColor" fill-opacity="0.08"/><rect x="6" y="7" width="6" height="5"/><rect x="14" y="7" width="4" height="5"/><rect x="6" y="14" width="12" height="3" fill="currentColor" fill-opacity="0.16"/></svg>',
  part_labels: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="14" rx="1.6" fill="currentColor" fill-opacity="0.1"/><circle cx="8" cy="12" r="2.2"/><path d="M12 9.5h6M12 12h6M12 14.5h4"/></svg>',

  // Chrome icons
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4h6l-1 5 3 3v1H7v-1l3-3-1-5z"/><line x1="12" y1="13" x2="12" y2="21"/></svg>',
  pin_filled: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4h6l-1 5 3 3v1H7v-1l3-3-1-5z"/><line x1="12" y1="13" x2="12" y2="21"/></svg>',
  chevron: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>',
};

export function iconSvg(name, size = 18) {
  const raw = ICONS[name] || ICONS.select;
  return colorizeIcon(name, raw).replace('<svg ', `<svg width="${size}" height="${size}" `);
}

export function iconSvgMono(name, size = 18) {
  const raw = ICONS[name] || ICONS.select;
  return raw.replace('<svg ', `<svg width="${size}" height="${size}" `);
}

// ---- ChipCAD v0.1.5b: colorized high-contrast semantic icon palette ----
// Emerald = 2D Draw, Amber = 3D Create/Modify, Cyan = Measure, Coral = Cut/Erase,
// Violet = Transform & Organize, Indigo = Select/Paint, Slate = I/O & utilities.
export const ICON_PALETTE = {
  draw:      { main: '#059669', accent: '#10b981' },
  create:    { main: '#d97706', accent: '#f59e0b' },
  measure:   { main: '#0891b2', accent: '#06b6d4' },
  cut:       { main: '#e11d48', accent: '#fb7185' },
  transform: { main: '#7c3aed', accent: '#a78bfa' },
  select:    { main: '#4338ca', accent: '#6366f1' },
  util:      { main: '#475569', accent: '#94a3b8' },
};

export const ICON_CATEGORY = {
  select: 'select', paint: 'select',
  eraser: 'cut', boolean_combine: 'cut', split_body: 'cut', hole_wizard: 'cut',
  line: 'draw', rect: 'draw', center_rect: 'draw', rot_rect: 'draw', circle: 'draw', circle_2pt: 'draw', circle_3pt: 'draw', polygon: 'draw', arc: 'draw',
  spline: 'draw', slot: 'draw', ellipse: 'draw', rounded_rect: 'draw',
  sketch_fillet: 'draw', mirror_2d: 'draw', sketch_pattern: 'draw', construction_toggle: 'draw',
  constraints: 'draw', project_intersect: 'draw', sketch_heal: 'draw',
  offset: 'create', push_pull: 'create', follow_me: 'create', revolve: 'create', loft: 'create',
  fillet: 'create', chamfer: 'create', shell: 'create', rib_emboss: 'create', draft: 'create',
  thread: 'create', direct_face: 'create',
  woodwork_joints: 'transform', move: 'transform', rotate: 'transform', scale: 'transform',
  mirror_3d: 'transform', pattern_3d: 'transform', align: 'transform', assemblies: 'transform',
  tape: 'measure', dim: 'measure', text_tool: 'measure', text_screen: 'measure', text_3d: 'create', protractor: 'measure', construction_geom: 'measure',
  section: 'measure', mass_props: 'measure',
  dxf_svg: 'util', mesh_slicer: 'util', parameters: 'util', drawings: 'util', part_labels: 'util',
};

export function iconCategory(name) {
  return ICON_CATEGORY[name] || 'util';
}

// Colorize: primary strokes in the semantic color, filled shapes get a soft tint,
// and small endpoint dots become a contrasting dark/amber accent so icons read as multi-color.
export function colorizeIcon(name, svg) {
  const cat = iconCategory(name);
  const pal = ICON_PALETTE[cat];
  const dot = (cat === 'transform' || cat === 'select') ? '#f59e0b' : (cat === 'cut' ? '#881337' : '#1e293b');
  let out = svg.replace('<svg ', '<svg data-cat="' + cat + '" ');
  out = out.replace(/fill="currentColor" fill-opacity="([0-9.]+)"/g, (m, op) => 'fill="' + pal.accent + '" fill-opacity="' + Math.min(0.42, parseFloat(op) * 1.9).toFixed(2) + '"');
  out = out.replace(/stroke="currentColor"/g, 'stroke="' + pal.main + '"');
  out = out.replace(/<circle([^>]*?)fill="currentColor"/g, (m, a) => '<circle' + a + 'fill="' + dot + '"');
  out = out.replace(/fill="currentColor"/g, 'fill="' + pal.main + '"');
  return out;
}
