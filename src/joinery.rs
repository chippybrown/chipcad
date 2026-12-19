//! CC-95: Click-a-Seam cabinet joinery (Dado, Rabbet, Tab & Slot) with glue clearance and CNC dogbones.
use serde::{Deserialize, Serialize};
use solidcraft_kernel::api::Vec3;
use solidcraft_kernel::{Body, BoolOp, boolean, box_solid, cylinder};
use crate::model::{AppState, PartOp};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct JoineryTool {
    pub shape: String,
    #[serde(default)]
    pub cut: bool,
    pub a: [f64; 3],
    pub b: [f64; 3],
    #[serde(default)]
    pub radius: f64,
    #[serde(default)]
    pub height: f64,
}

fn v(p: [f64; 3]) -> Vec3 { Vec3::new(p[0], p[1], p[2]) }

pub fn apply_joinery_tools(body: &Body, tools: &[JoineryTool]) -> Result<Body, String> {
    let mut cur = body.clone();
    for t in tools {
        let tool = if t.shape == "cyl" {
            if t.radius <= 0.0 || t.height <= 0.0 {
                return Err("Joinery dogbone radius and height must be positive".into());
            }
            cylinder(v(t.a), v(t.b), t.radius, t.height).map_err(|e| format!("Joinery dogbone cylinder failed: {e:?}"))?
        } else {
            for i in 0..3 {
                if t.b[i] - t.a[i] <= 1e-6 { return Err("Joinery tool box has zero size".into()); }
            }
            box_solid(v(t.a), v(t.b)).map_err(|e| format!("Joinery tool box failed: {e:?}"))?
        };
        let op = if t.cut { BoolOp::Cut } else { BoolOp::Union };
        match boolean(&cur, &tool, op) {
            Ok(Some(next)) => cur = next,
            Ok(None) => { if t.cut { return Err("Joinery cut removed the entire part".into()); } }
            Err(e) => return Err(format!("Joinery boolean failed: {e:?}")),
        }
    }
    Ok(cur)
}

struct BBox { min: [f64; 3], max: [f64; 3] }
impl BBox {
    fn size(&self, i: usize) -> f64 { self.max[i] - self.min[i] }
    fn center(&self, i: usize) -> f64 { (self.max[i] + self.min[i]) * 0.5 }
}
fn bbox_of(st: &AppState, id: &str) -> Result<BBox, String> {
    let ev = st.cache.get(id).ok_or_else(|| format!("Part '{id}' not found"))?.as_ref().map_err(|e| e.clone())?;
    if ev.body.is_none() { return Err("Joinery needs solid parts (not imported meshes)".into()); }
    Ok(BBox { min: ev.bbox_min, max: ev.bbox_max })
}
fn mk_box(cut: bool, ranges: [(f64, f64); 3]) -> JoineryTool {
    JoineryTool { shape: "box".into(), cut, a: [ranges[0].0, ranges[1].0, ranges[2].0], b: [ranges[0].1, ranges[1].1, ranges[2].1], radius: 0.0, height: 0.0 }
}
pub struct JoineryPlan {
    pub host_tools: Vec<JoineryTool>,
    pub mating_tools: Vec<JoineryTool>,
    pub contact_axis: usize,
    pub label: String,
}
const EPS: f64 = 0.05;
const TOL: f64 = 0.2;

#[allow(clippy::too_many_arguments)]
pub fn plan_joinery(
    st: &AppState,
    joint_type: &str,
    host_id: &str,
    mating_id: &str,
    glue_clearance: f64,
    depth: f64,
    dogbones: bool,
    bit_diameter: f64,
    tab_count: usize,
    contact_axis: Option<usize>,
) -> Result<JoineryPlan, String> {
    if host_id == mating_id {
        return Err("Pick two different panels".into());
    }
    let h = bbox_of(st, host_id)?;
    let m = bbox_of(st, mating_id)?;
    let clr = if glue_clearance.is_finite() { glue_clearance.clamp(0.0, 5.0) } else { 0.0 };
    if !(depth > 0.0) || !depth.is_finite() {
        return Err("Joint depth must be positive".into());
    }
    let bit_r = (if bit_diameter > 0.0 { bit_diameter } else { 6.35 }) * 0.5;
    let ov = |i: usize| h.max[i].min(m.max[i]) - h.min[i].max(m.min[i]);

    let k = if let Some(ax) = contact_axis {
        if ax > 2 {
            return Err("contact_axis must be 0, 1 or 2".into());
        }
        ax
    } else {
        let mut butt: Option<usize> = None;
        for i in 0..3 {
            let o = ov(i);
            if o.abs() <= TOL && (0..3).all(|j| j == i || ov(j) > TOL) {
                butt = Some(i);
                break;
            }
        }
        if let Some(i) = butt {
            i
        } else if (0..3).all(|i| ov(i) > TOL) {
            (0..3).min_by(|&a, &b| ov(a).total_cmp(&ov(b))).unwrap()
        } else {
            return Err("These panels do not touch or overlap".into());
        }
    };
    let others: Vec<usize> = (0..3).filter(|&i| i != k).collect();
    let (s, t) = if m.size(others[0]) >= m.size(others[1]) {
        (others[0], others[1])
    } else {
        (others[1], others[0])
    };
    for ax in [s, t] {
        if ov(ax) <= TOL {
            return Err("These panels do not overlap along the seam".into());
        }
    }

    let through_k = m.min[k] < h.min[k] - TOL && m.max[k] > h.max[k] + TOL;
    let from_pos = if m.max[k] > h.max[k] + TOL && m.min[k] >= h.min[k] - TOL {
        true
    } else if m.min[k] < h.min[k] - TOL && m.max[k] <= h.max[k] + TOL {
        false
    } else {
        m.center(k) >= h.center(k)
    };
    let h_thick = h.size(k);
    let face = if from_pos { h.max[k] } else { h.min[k] };
    let dir_in = if from_pos { -1.0 } else { 1.0 };

    let k_into = |d: f64| -> (f64, f64) {
        let inner = face + dir_in * d;
        let outer = face - dir_in * EPS;
        (inner.min(outer), inner.max(outer))
    };
    let k_through = (h.min[k] - EPS, h.max[k] + EPS);

    let s_ov = (h.min[s].max(m.min[s]), h.max[s].min(m.max[s]));
    let mt = (m.min[t], m.max[t]);
    let half = clr * 0.5;

    let mut host_tools: Vec<JoineryTool> = Vec::new();
    let mut mating_tools: Vec<JoineryTool> = Vec::new();

    let dog_tools = |sr: (f64, f64), tr: (f64, f64), kr: (f64, f64)| -> Vec<JoineryTool> {
        let mut out = Vec::new();
        if !dogbones {
            return out;
        }
        for &sv in &[sr.0, sr.1] {
            for &tv in &[tr.0, tr.1] {
                let s_open = sv <= h.min[s] + TOL || sv >= h.max[s] - TOL;
                let t_open = tv <= h.min[t] + TOL || tv >= h.max[t] - TOL;
                if s_open || t_open {
                    continue;
                }
                let mut base = [0.0; 3];
                base[s] = sv;
                base[t] = tv;
                base[k] = kr.0;
                let mut ax = [0.0; 3];
                ax[k] = 1.0;
                out.push(JoineryTool { shape: "cyl".into(), cut: true, a: base, b: ax, radius: bit_r, height: kr.1 - kr.0 });
            }
        }
        out
    };

    let mating_ext_k = |len: f64| -> (f64, f64) {
        if from_pos {
            let start = m.min[k].min(face);
            (face - len, start + EPS)
        } else {
            let start = m.max[k].max(face);
            (start - EPS, face + len)
        }
    };
    let already_in = if from_pos { face - m.min[k] } else { m.max[k] - face };

    let label: String;
    match joint_type {
        "dado" | "rabbet" => {
            let is_rabbet = joint_type == "rabbet";
            let d = depth.min(h_thick);
            let kr = if d >= h_thick - 1e-6 { k_through } else { k_into(d) };
            let mut tr = (mt.0 - half, mt.1 + half);
            let mut sr = s_ov;
            if is_rabbet {
                let near_min = (mt.0 - h.min[t]) <= (h.max[t] - mt.1);
                if near_min {
                    tr.0 = h.min[t] - EPS;
                } else {
                    tr.1 = h.max[t] + EPS;
                }
            } else {
                if sr.0 > h.min[s] + TOL {
                    sr.0 -= half;
                }
                if sr.1 < h.max[s] - TOL {
                    sr.1 += half;
                }
            }
            let mut ranges = [(0.0, 0.0); 3];
            ranges[k] = kr;
            ranges[s] = sr;
            ranges[t] = tr;
            host_tools.push(mk_box(true, ranges));
            host_tools.extend(dog_tools(sr, tr, kr));

            if !through_k && already_in < d - 1e-6 {
                let mut r2 = [(0.0, 0.0); 3];
                r2[k] = mating_ext_k(d);
                r2[s] = s_ov;
                r2[t] = mt;
                mating_tools.push(mk_box(false, r2));
            }
            label = if is_rabbet { "Rabbet".to_string() } else { "Dado".to_string() };
        }
        "tab_slot" | "finger_joint" => {
            let n = tab_count.clamp(1, 24);
            let thru = depth >= h_thick - 1e-6;
            let d = depth.min(h_thick);
            let kr = if thru { k_through } else { k_into(d) };
            let span = s_ov.1 - s_ov.0;
            let seg = span / (2 * n + 1) as f64;
            if seg < 0.5 {
                return Err("Tabs would be too narrow; reduce the tab count".into());
            }
            let ext_len = if thru { h_thick + EPS } else { d };
            let mut bounds = vec![s_ov.0 - EPS];
            for i in 0..n {
                let a = s_ov.0 + (2 * i + 1) as f64 * seg;
                let b = a + seg;
                let mut r = [(0.0, 0.0); 3];
                r[k] = kr;
                r[s] = (a - half, b + half);
                r[t] = (mt.0 - half, mt.1 + half);
                host_tools.push(mk_box(true, r));
                host_tools.extend(dog_tools(r[s], r[t], kr));
                bounds.push(a);
                bounds.push(b);
                if !through_k && already_in < ext_len - 1e-6 {
                    let mut r2 = [(0.0, 0.0); 3];
                    r2[k] = mating_ext_k(ext_len);
                    r2[s] = (a, b);
                    r2[t] = mt;
                    mating_tools.push(mk_box(false, r2));
                }
            }
            bounds.push(s_ov.1 + EPS);
            if already_in > TOL && !through_k {
                let zone_k = if from_pos {
                    (face - ext_len - EPS, m.min[k].max(face) + EPS)
                } else {
                    (m.max[k].min(face) - EPS, face + ext_len + EPS)
                };
                for g in 0..=n {
                    let g0 = bounds[2 * g];
                    let g1 = bounds[2 * g + 1];
                    if g1 - g0 < 1e-6 {
                        continue;
                    }
                    let mut r = [(0.0, 0.0); 3];
                    r[k] = zone_k;
                    r[s] = (g0, g1);
                    r[t] = (mt.0 - EPS, mt.1 + EPS);
                    mating_tools.push(mk_box(true, r));
                }
            }
            label = format!("Tab & Slot ({n} tabs)");
        }
        _ => return Err(format!("Unknown joint type: {joint_type}")),
    }

    Ok(JoineryPlan { host_tools, mating_tools, contact_axis: k, label })
}

impl AppState {
    fn joinery_body_of(&self, id: &str) -> Result<Body, String> {
        self.cache
            .get(id)
            .ok_or_else(|| format!("Part '{id}' not found"))?
            .as_ref()
            .map_err(|e| e.clone())?
            .body
            .clone()
            .ok_or_else(|| "Joinery needs solid parts".to_string())
    }

    fn bake_joinery_tools(&mut self, id: &str, tools: &[JoineryTool]) -> Result<(), String> {
        let body = self.joinery_body_of(id)?;
        let next = apply_joinery_tools(&body, tools)?;
        let idx = self.project.parts.iter().position(|p| p.id == id).ok_or("Part not found")?;
        let name = self.project.parts[idx].name.clone();
        let step_data = crate::io::export_step(&[&next], &name)?;
        let ev = crate::model::tessellate_body(next)?;
        self.project.parts[idx].base = crate::model::PartBase::ImportedStep {
            step_data,
            body_index: 0,
            source_name: "Direct Solid".into(),
        };
        self.project.parts[idx].steps.clear();
        self.cache.insert(id.to_string(), Ok(ev));
        Ok(())
    }

    /// Preview (no mutation) or commit a Click-a-Seam joint.
    #[allow(clippy::too_many_arguments)]
    pub fn joinery(
        &mut self,
        joint_type: &str,
        host_id: &str,
        mating_id: &str,
        glue_clearance: f64,
        depth: f64,
        dogbones: bool,
        bit_diameter: f64,
        tab_count: usize,
        contact_axis: Option<usize>,
        preview: bool,
    ) -> Result<serde_json::Value, String> {
        let plan = plan_joinery(
            self, joint_type, host_id, mating_id, glue_clearance, depth, dogbones, bit_diameter,
            tab_count, contact_axis,
        )?;
        let hb = self.joinery_body_of(host_id)?;
        let mb = self.joinery_body_of(mating_id)?;
        let host_after = apply_joinery_tools(&hb, &plan.host_tools)?;
        let mating_after = apply_joinery_tools(&mb, &plan.mating_tools)?;
        if preview {
            let he = crate::model::tessellate_body(host_after)?;
            let me = crate::model::tessellate_body(mating_after)?;
            return Ok(serde_json::json!({
                "preview": true,
                "label": plan.label,
                "contact_axis": plan.contact_axis,
                "host": { "id": host_id, "mesh": he.mesh, "volume": he.volume, "tools": plan.host_tools },
                "mating": { "id": mating_id, "mesh": me.mesh, "volume": me.volume, "tools": plan.mating_tools },
            }));
        }
        self.push_undo();
        for (id, tools) in [(host_id, &plan.host_tools), (mating_id, &plan.mating_tools)] {
            if tools.is_empty() {
                continue;
            }
            let idx = self.project.parts.iter().position(|p| p.id == id).unwrap();
            if self.project.parts[idx].history_enabled {
                let sid = self.project.alloc_id("join");
                self.project.parts[idx].steps.push(PartOp::Joinery {
                    id: sid,
                    label: plan.label.clone(),
                    joint_type: joint_type.to_string(),
                    role: if id == host_id { "host".into() } else { "mating".into() },
                    glue_clearance,
                    depth,
                    dogbones,
                    bit_diameter,
                    tools: tools.clone(),
                });
                if let Err(e) = self.rebuild_part(id) {
                    self.undo().ok();
                    return Err(e);
                }
            } else if let Err(e) = self.bake_joinery_tools(id, tools) {
                self.undo().ok();
                return Err(e);
            }
        }
        Ok(serde_json::json!({
            "preview": false,
            "label": plan.label,
            "contact_axis": plan.contact_axis,
            "state": self.state_dto(),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vol(st: &AppState, id: &str) -> f64 {
        st.cache.get(id).unwrap().as_ref().unwrap().volume
    }

    #[test]
    fn dado_and_tab_slot_keep_history_and_undo() {
        let mut st = AppState::new();
        let side = st.add_box(Some("Side".into()), 19.05, 300.0, 400.0, [0.0, 0.0, 0.0]).unwrap();
        let shelf = st.add_box(Some("Shelf".into()), 200.0, 300.0, 19.05, [19.05, 0.0, 200.0]).unwrap();
        let v_side = vol(&st, &side);
        let v_shelf = vol(&st, &shelf);
        st.joinery("dado", &side, &shelf, 0.254, 6.35, true, 6.35, 3, None, false).unwrap();
        assert!(vol(&st, &side) < v_side, "dado groove cut into host");
        assert!(vol(&st, &shelf) > v_shelf, "shelf extended into groove");
        let side_steps = st.project.parts.iter().find(|p| p.id == side).unwrap().steps.len();
        assert_eq!(side_steps, 1);
        st.undo().unwrap();
        assert!(st.project.parts.iter().find(|p| p.id == side).unwrap().steps.is_empty());
        st.joinery("tab_slot", &side, &shelf, 0.254, 25.4, true, 6.35, 3, None, false).unwrap();
        let hs = st.project.parts.iter().find(|p| p.id == side).unwrap().steps.clone();
        match &hs[0] {
            PartOp::Joinery { tools, .. } => assert!(tools.iter().any(|t| t.shape == "cyl"), "dogbones"),
            _ => panic!("expected joinery step"),
        }
    }
}
