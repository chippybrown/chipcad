// Corner vs center rectangle UV math. All values are sketch-plane millimetres.

export function rectFromCorners(u0, v0, u1, v1) {
  return {
    uMin: Math.min(u0, u1),
    uMax: Math.max(u0, u1),
    vMin: Math.min(v0, v1),
    vMax: Math.max(v0, v1),
  };
}

export function rectFromCenter(cu, cv, uCorner, vCorner) {
  const hu = Math.abs(uCorner - cu);
  const hv = Math.abs(vCorner - cv);
  return {
    uMin: cu - hu,
    uMax: cu + hu,
    vMin: cv - hv,
    vMax: cv + hv,
  };
}

export function rectSize(bounds) {
  return {
    w: Math.abs(bounds.uMax - bounds.uMin),
    h: Math.abs(bounds.vMax - bounds.vMin),
  };
}

export function rectFromTypedCorner(u0, v0, u1, v1, w, h) {
  const su = (u1 - u0) < 0 ? -1 : 1;
  const sv = (v1 - v0) < 0 ? -1 : 1;
  return rectFromCorners(u0, v0, u0 + su * w, v0 + sv * h);
}

export function rectFromTypedCenter(cu, cv, w, h) {
  return {
    uMin: cu - w * 0.5,
    uMax: cu + w * 0.5,
    vMin: cv - h * 0.5,
    vMax: cv + h * 0.5,
  };
}

export function pointInRect(u, v, bounds, pad = 0.05) {
  return u >= bounds.uMin - pad && u <= bounds.uMax + pad
    && v >= bounds.vMin - pad && v <= bounds.vMax + pad;
}

export function isRectTool(tool) {
  return tool === 'rect' || tool === 'center_rect';
}

export function squareCenterCorner(cu, cv, u1, v1) {
  const du = u1 - cu;
  const dv = v1 - cv;
  const side = Math.max(Math.abs(du), Math.abs(dv));
  return {
    u1: cu + Math.sign(du || 1) * side,
    v1: cv + Math.sign(dv || 1) * side,
  };
}
