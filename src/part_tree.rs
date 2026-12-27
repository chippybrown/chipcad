//! Recursive Part → Subpart tree.
//!
//! Any Part can contain Subparts, and those Subparts can contain further
//! Subparts to any depth. Imports keep the source hierarchy instead of
//! flattening every piece to the top level.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// One node in the recursive Part tree. `parent_id` is the parent node id.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct PartNode {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub parent_id: Option<String>,
    /// Geometry part id when this node is a solid Subpart.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub part_id: Option<String>,
    #[serde(default)]
    pub children: Vec<PartNode>,
}

impl PartNode {
    pub fn branch(id: impl Into<String>, name: impl Into<String>) -> Self {
        Self { id: id.into(), name: name.into(), parent_id: None, part_id: None, children: Vec::new() }
    }

    pub fn leaf(id: impl Into<String>, name: impl Into<String>, part_id: impl Into<String>) -> Self {
        let part_id = part_id.into();
        Self { id: id.into(), name: name.into(), parent_id: None, part_id: Some(part_id), children: Vec::new() }
    }

    pub fn depth(&self) -> usize {
        1 + self.children.iter().map(|c| c.depth()).max().unwrap_or(0)
    }

    /// Every geometry part in this node and its descendants.
    pub fn subtree_part_ids(&self) -> Vec<String> {
        let mut out = Vec::new();
        self.collect_parts(&mut out);
        out
    }

    fn collect_parts(&self, out: &mut Vec<String>) {
        if let Some(id) = &self.part_id {
            out.push(id.clone());
        }
        for child in &self.children {
            child.collect_parts(out);
        }
    }

    pub fn find(&self, id: &str) -> Option<&PartNode> {
        if self.id == id {
            return Some(self);
        }
        self.children.iter().find_map(|c| c.find(id))
    }
}

/// Parse STEP assembly links into a recursive tree of product names.
/// Returns None when the file has no assembly occurrences.
pub fn step_hierarchy(step_text: &str) -> Option<PartNode> {
    let entities = parse_step_entities(step_text);
    if entities.is_empty() {
        return None;
    }
    let mut products: HashMap<u32, String> = HashMap::new();
    let mut formation_product: HashMap<u32, u32> = HashMap::new();
    let mut definition_formation: HashMap<u32, u32> = HashMap::new();
    let mut links: Vec<(u32, u32)> = Vec::new();

    for (id, kind, args) in &entities {
        match kind.as_str() {
            "PRODUCT" => {
                if let Some(name) = first_string(args) {
                    products.insert(*id, name);
                }
            }
            "PRODUCT_DEFINITION_FORMATION" | "PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE" => {
                if let Some(pid) = refs(args).first().copied() {
                    formation_product.insert(*id, pid);
                }
            }
            "PRODUCT_DEFINITION" | "PRODUCT_DEFINITION_WITH_ASSOCIATED_DOCUMENTS" => {
                if let Some(fid) = refs(args).first().copied() {
                    definition_formation.insert(*id, fid);
                }
            }
            "NEXT_ASSEMBLY_USAGE_OCCURRENCE" => {
                let r = refs(args);
                if r.len() >= 2 {
                    links.push((r[0], r[1]));
                }
            }
            _ => {}
        }
    }
    if links.is_empty() {
        return None;
    }
    let def_name = |def: u32| -> String {
        definition_formation
            .get(&def)
            .and_then(|f| formation_product.get(f))
            .and_then(|p| products.get(p))
            .cloned()
            .unwrap_or_else(|| format!("Part {def}"))
    };

    let mut child_of: HashMap<u32, u32> = HashMap::new();
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    let mut nodes: HashSet<u32> = HashSet::new();
    for (parent, child) in links {
        nodes.insert(parent);
        nodes.insert(child);
        child_of.insert(child, parent);
        children.entry(parent).or_default().push(child);
    }
    let roots: Vec<u32> = nodes.iter().copied().filter(|n| !child_of.contains_key(n)).collect();
    if roots.is_empty() {
        return None;
    }
    let mut root = if roots.len() == 1 {
        build_step_node(roots[0], &def_name, &children, &mut HashSet::new())
    } else {
        let mut node = PartNode::branch("step-root", "Imported Part");
        for r in roots {
            node.children.push(build_step_node(r, &def_name, &children, &mut HashSet::new()));
        }
        node
    };
    assign_parents(&mut root, None);
    Some(root)
}

fn build_step_node(
    def: u32,
    def_name: &dyn Fn(u32) -> String,
    children: &HashMap<u32, Vec<u32>>,
    seen: &mut HashSet<u32>,
) -> PartNode {
    let mut node = PartNode::branch(format!("pd{def}"), def_name(def));
    if !seen.insert(def) {
        return node;
    }
    if let Some(kids) = children.get(&def) {
        for kid in kids {
            node.children.push(build_step_node(*kid, def_name, children, seen));
        }
    }
    node
}

fn assign_parents(node: &mut PartNode, parent: Option<String>) {
    node.parent_id = parent;
    let id = node.id.clone();
    for child in &mut node.children {
        assign_parents(child, Some(id.clone()));
    }
}

/// Bind imported geometry parts onto hierarchy leaves by name, then by order.
pub fn bind_parts(tree: &mut PartNode, parts: &[(String, String)]) {
    let mut used = HashSet::new();
    bind_by_name(tree, parts, &mut used);
    let mut leftover: Vec<&(String, String)> = parts.iter().filter(|(id, _)| !used.contains(id)).collect();
    bind_leftover(tree, &mut leftover);
}

fn bind_by_name(node: &mut PartNode, parts: &[(String, String)], used: &mut HashSet<String>) {
    if node.part_id.is_none() {
        if let Some((id, _)) = parts.iter().find(|(id, name)| !used.contains(id) && name.eq_ignore_ascii_case(&node.name)) {
            node.part_id = Some(id.clone());
            used.insert(id.clone());
        }
    }
    for child in &mut node.children {
        bind_by_name(child, parts, used);
    }
}

fn bind_leftover(node: &mut PartNode, leftover: &mut Vec<&(String, String)>) {
    if node.children.is_empty() && node.part_id.is_none() {
        if let Some((id, _)) = leftover.first().copied() {
            node.part_id = Some(id.clone());
            leftover.remove(0);
        }
    }
    for child in &mut node.children {
        bind_leftover(child, leftover);
    }
}

/// Write the recursive tree into the Parts-tree parent map the UI already walks.
pub fn hierarchy_json(tree: &PartNode) -> Value {
    let mut assemblies = Vec::new();
    let mut parents = serde_json::Map::new();
    let mut collapsed = serde_json::Map::new();
    emit_node(tree, None, &mut assemblies, &mut parents, &mut collapsed);
    json!({
        "parents": parents,
        "assemblies": assemblies,
        "collapsed": collapsed,
        "hidden": {},
        "tree": tree,
    })
}

fn emit_node(
    node: &PartNode,
    parent_key: Option<String>,
    assemblies: &mut Vec<Value>,
    parents: &mut serde_json::Map<String, Value>,
    collapsed: &mut serde_json::Map<String, Value>,
) {
    let key = if node.children.is_empty() {
        node.part_id.as_ref().map(|id| format!("p:{id}"))
    } else if let Some(pid) = &node.part_id {
        // A solid that also contains Subparts stays a Part row and owns its children.
        Some(format!("p:{pid}"))
    } else {
        assemblies.push(json!({ "id": node.id, "name": node.name, "parentId": parent_key }));
        collapsed.insert(format!("a:{}", node.id), json!(false));
        Some(format!("a:{}", node.id))
    };
    if let (Some(k), Some(p)) = (&key, &parent_key) {
        parents.insert(k.clone(), json!(p));
    }
    let next_parent = key.or(parent_key);
    for child in &node.children {
        emit_node(child, next_parent.clone(), assemblies, parents, collapsed);
    }
}

/// Collect a recursive tree from SolidCraft JSON (`children` nested to any depth).
pub fn tree_from_sc_json(text: &str) -> Option<PartNode> {
    let v: Value = serde_json::from_str(text).ok()?;
    let mut roots = Vec::new();
    collect_sc_nodes(&v, &mut roots);
    if roots.is_empty() {
        return None;
    }
    let mut root = if roots.len() == 1 { roots.remove(0) } else {
        let mut n = PartNode::branch("sc-root", "Imported Part");
        n.children = roots;
        n
    };
    assign_parents(&mut root, None);
    if root.depth() < 2 && root.children.is_empty() {
        return None;
    }
    Some(root)
}

fn collect_sc_nodes(v: &Value, out: &mut Vec<PartNode>) {
    match v {
        Value::Array(items) => {
            for item in items {
                collect_sc_nodes(item, out);
            }
        }
        Value::Object(map) => {
            let name = map.get("name").or_else(|| map.get("label")).and_then(|x| x.as_str()).unwrap_or("").trim();
            let kids_val = map.get("children").or_else(|| map.get("parts")).or_else(|| map.get("subparts"));
            let mut kids = Vec::new();
            if let Some(k) = kids_val {
                collect_sc_nodes(k, &mut kids);
            }
            let looks = !name.is_empty() && (map.contains_key("blob") || map.contains_key("bodies") || map.contains_key("color") || !kids.is_empty() || map.get("kind").and_then(|k| k.as_str()) == Some("part"));
            if looks {
                let id = map.get("id").and_then(|x| x.as_str()).unwrap_or(name).to_string();
                let mut node = PartNode::branch(id, name);
                node.children = kids;
                out.push(node);
                return;
            }
            for key in ["document", "model", "bodies", "features"] {
                if let Some(child) = map.get(key) {
                    collect_sc_nodes(child, out);
                }
            }
        }
        _ => {}
    }
}

fn parse_step_entities(text: &str) -> Vec<(u32, String, String)> {
    let mut out = Vec::new();
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'#' {
            let start = i + 1;
            let mut j = start;
            while j < bytes.len() && bytes[j].is_ascii_digit() {
                j += 1;
            }
            if j > start && j < bytes.len() && bytes[j] == b'=' {
                if let Ok(id) = text[start..j].parse::<u32>() {
                    let mut k = j + 1;
                    while k < bytes.len() && bytes[k].is_ascii_whitespace() {
                        k += 1;
                    }
                    let name_start = k;
                    while k < bytes.len() && (bytes[k].is_ascii_alphanumeric() || bytes[k] == b'_') {
                        k += 1;
                    }
                    if k > name_start && k < bytes.len() && bytes[k] == b'(' {
                        let kind = text[name_start..k].to_ascii_uppercase();
                        if let Some(end) = matching_paren(text, k) {
                            out.push((id, kind, text[k + 1..end].to_string()));
                            i = end + 1;
                            continue;
                        }
                    }
                }
            }
        }
        i += 1;
    }
    out
}

fn matching_paren(text: &str, open: usize) -> Option<usize> {
    let b = text.as_bytes();
    let mut depth = 0i32;
    let mut in_str = false;
    let mut i = open;
    while i < b.len() {
        let c = b[i];
        if in_str {
            if c == b'\'' {
                if i + 1 < b.len() && b[i + 1] == b'\'' {
                    i += 2;
                    continue;
                }
                in_str = false;
            }
        } else if c == b'\'' {
            in_str = true;
        } else if c == b'(' {
            depth += 1;
        } else if c == b')' {
            depth -= 1;
            if depth == 0 {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

fn first_string(args: &str) -> Option<String> {
    let start = args.find('\'')?;
    let rest = &args[start + 1..];
    let mut out = String::new();
    let chars: Vec<char> = rest.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '\'' {
            if i + 1 < chars.len() && chars[i + 1] == '\'' {
                out.push('\'');
                i += 2;
                continue;
            }
            break;
        }
        out.push(chars[i]);
        i += 1;
    }
    let name = out.trim().to_string();
    if name.is_empty() { None } else { Some(name) }
}

fn refs(args: &str) -> Vec<u32> {
    let mut out = Vec::new();
    let b = args.as_bytes();
    let mut i = 0;
    let mut in_str = false;
    while i < b.len() {
        if b[i] == b'\'' {
            in_str = !in_str;
            i += 1;
            continue;
        }
        if !in_str && b[i] == b'#' {
            let start = i + 1;
            let mut j = start;
            while j < b.len() && b[j].is_ascii_digit() {
                j += 1;
            }
            if j > start {
                if let Ok(n) = args[start..j].parse::<u32>() {
                    out.push(n);
                }
            }
            i = j;
            continue;
        }
        i += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const NESTED_STEP: &str = r#"
ISO-10303-21;
DATA;
#10=PRODUCT('Car','Car','',(#1));
#11=PRODUCT_DEFINITION_FORMATION('','',#10);
#12=PRODUCT_DEFINITION('design','',#11,#2);
#20=PRODUCT('Wheel','Wheel','',(#1));
#21=PRODUCT_DEFINITION_FORMATION('','',#20);
#22=PRODUCT_DEFINITION('design','',#21,#2);
#30=PRODUCT('Hub','Hub','',(#1));
#31=PRODUCT_DEFINITION_FORMATION('','',#30);
#32=PRODUCT_DEFINITION('design','',#31,#2);
#40=PRODUCT('Bolt','Bolt','',(#1));
#41=PRODUCT_DEFINITION_FORMATION('','',#40);
#42=PRODUCT_DEFINITION('design','',#41,#2);
#50=NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','','',#12,#22,$);
#51=NEXT_ASSEMBLY_USAGE_OCCURRENCE('2','','',#22,#32,$);
#52=NEXT_ASSEMBLY_USAGE_OCCURRENCE('3','','',#32,#42,$);
ENDSEC;
END-ISO-10303-21;
"#;

    #[test]
    fn step_hierarchy_is_recursive_to_any_depth() {
        let tree = step_hierarchy(NESTED_STEP).expect("assembly tree");
        assert_eq!(tree.name, "Car");
        assert_eq!(tree.depth(), 4);
        let wheel = &tree.children[0];
        assert_eq!(wheel.name, "Wheel");
        assert_eq!(wheel.parent_id.as_deref(), Some(tree.id.as_str()));
        let hub = &wheel.children[0];
        assert_eq!(hub.name, "Hub");
        let bolt = &hub.children[0];
        assert_eq!(bolt.name, "Bolt");
        assert_eq!(bolt.parent_id.as_deref(), Some(hub.id.as_str()));
    }

    #[test]
    fn nested_parent_subtree_includes_every_descendant_part() {
        let mut tree = step_hierarchy(NESTED_STEP).unwrap();
        bind_parts(&mut tree, &[
            ("p-wheel".into(), "Wheel".into()),
            ("p-hub".into(), "Hub".into()),
            ("p-bolt".into(), "Bolt".into()),
        ]);
        let wheel = tree.find(&tree.children[0].id).unwrap();
        let ids = wheel.subtree_part_ids();
        assert!(ids.contains(&"p-wheel".into()));
        assert!(ids.contains(&"p-hub".into()));
        assert!(ids.contains(&"p-bolt".into()));
        let json = hierarchy_json(&tree);
        assert_eq!(json["tree"]["children"][0]["children"][0]["name"], "Hub");
    }

    #[test]
    fn sc_json_keeps_nested_children() {
        let tree = tree_from_sc_json(r#"{
            "name":"Car",
            "children":[{"name":"Wheel","children":[{"name":"Hub","children":[{"name":"Bolt","blob":"blobs/bolt.step"}]}]}]
        }"#).unwrap();
        assert_eq!(tree.depth(), 4);
        assert_eq!(tree.children[0].children[0].children[0].name, "Bolt");
    }
}
