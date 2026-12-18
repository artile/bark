//! What CSS says with a pseudo-element, a sibling selector or the state of a part's row. The
//! style recipes choose every value, as for `dress.rs`, so nothing here names a class.
//!
//! - `before`, `after`: a box out of flow, `left top right bottom width height radius fill`,
//!   `-` for a free edge or size; two more words, a width and a colour, give it a border, and
//!   one more names the shadow it casts (an elevation, as `shadow` does).
//! - `metal`: `outset radius width colour`, a band out from the part's edge, `radius` round at
//!   its outside, in a polished-metal sweep of the colour that turns (`metal.rs` paints it).
//! - `between`: the same box, on every such part but the first in its parent (`a + a::before`).
//! - `groupBox`: the same box, drawn only while the pointer is on the hover group the part is
//!   in (`a:hover b { box-shadow }`).
//! - `dash`: `width colour dash gap`, a dashed border.
//! - `scale`: the part drawn that many times its size, springing there.
//! - `hoverColor` on a text: its colour while the pointer is on the hover group it is in.
//! - `groupFill`: a part's fill while the pointer is on the hover group it is in, a part
//!   above it (`a:hover b { background }`). `hoverFill` is for the part's own hover.
//! - `hot`: a row whose `collapse` children take room only while the pointer is on it or the
//!   keyboard is in it (`:hover, :focus-within`), and never while a drag is carried over it;
//!   until then such a child has no width and the right margin `collapse` gives.
//! - `hotPose`: `scale degrees`, how a child of a `hot` part is drawn while the pointer is on
//!   that part (`a:hover b { transform }`), in place of its own `scale` and `turn`.
//! - `leans`: a part whose `hoverTurn` glyph leans that many degrees while the pointer is on
//!   the part, turning there and back on a 240ms ease-out (`a:hover b { rotate }`).
//! - `reveal`: a part drawn only while the pointer is on the hover group it is in, or while
//!   the keyboard shows on it (`a:hover b, b:focus-visible { opacity: 1 }`). Its value is the
//!   opacity it is drawn at then: less than 1 for a part that is only offered.
//! - `yields`: a line that fades out over its last points while its hover group is pointed at,
//!   when a part follows it there (`mask-image` on the line under a button that appears).
use super::contract::cls;
use super::contract::rows::{self as forms, Format};
use super::{Id, Item, Tree, paint, rows};
use rune::{Color, El, Spring, col};
use std::sync::LazyLock;

// `scale 200ms cubic-bezier(0.34, 1.56, 0.64, 1)`: a spring 0.6 as long with a quarter bounce.
const POP: Spring = Spring::new(0.12, 0.24);
// The mask is whole until 1.4 times the room it leaves, as the rule's two stops.
const RAMP: f32 = 1.4;
// What a shut `collapse` part keeps of its width. Tab skips a part with none, and on the web
// it stops on a button no wider than this: the row opens around it.
const SLIVER: f32 = 0.01;
// `BARK_RUNE_TRACE_FOCUS` prints where the keyboard goes, for the headless input harness: in a
// build with the offscreen tools only (the `offscreen` feature), never in the app Bark ships.
static TRACED: LazyLock<bool> = LazyLock::new(|| {
    cfg!(feature = "offscreen") && std::env::var_os("BARK_RUNE_TRACE_FOCUS").is_some()
});

/// Where the keyboard is, and what of the tree is drawn for it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct Keyed {
    /// The part it is on.
    pub at: Option<Id>,
    /// The `hot` row that holds it.
    pub row: Option<Id>,
    /// The `reveal` part that holds it while its ring shows.
    pub shown: Option<Id>,
    /// Whether its ring shows: the keyboard put it there, not a press.
    pub ring: bool,
    /// Whether its ring shows inside the address, which then reads as it does under the pointer.
    pub address: bool,
}

/// A hover group as `:hover` has it: the pointer lights it and the keyboard does not. Rune's
/// own `hover_group` lights for focus inside it as well, which only `:focus-within` rules ask
/// for. A part with a hover fill follows the pointer alone, so one with none takes a fill
/// too faint to draw.
pub(super) fn pointer_group(el: El, hover: Option<Color>) -> El {
    el.hover(hover.unwrap_or(Color::BLACK.alpha(1. / 4096.)))
}

impl Tree {
    /// `round`: the part it belongs to keeps circular arcs, and so does this.
    /// `None` for a `spec` that is not the row `form` says (`rows.rs`).
    fn pseudo_box(&self, form: Format<7>, spec: &str, round: bool) -> Option<El> {
        let row = rows::attr::<f32, 7>(form, Some(spec))?;
        let [left, top, right, bottom, width, height, radius] = row.numbers;
        let mut words = row.words.iter().copied();
        let mut el = col().pin(left, top, right, bottom).inert().a11y_hidden();
        if let Some(w) = width {
            el = el.w(w)
        }
        if let Some(h) = height {
            el = el.h(h)
        }
        if let Some(r) = radius {
            let side = match (width, height) {
                (Some(w), Some(h)) => Some(w.min(h)),
                (w, h) => w.or(h),
            };
            el = paint::Corner::of(r, side, round).on(el)
        }
        let fill = words.next().and_then(|v| self.tint(v));
        if let Some(fill) = fill {
            el = el.fill(fill)
        }
        if let (Some(width), Some(color)) = (
            words.next().and_then(|v| v.parse::<f32>().ok()),
            words.next().and_then(|v| self.tint(v)),
        ) {
            el = el.border(width, color)
        }
        if let Some(token) = words.next() {
            let dark = self.palette.get("scheme").is_some_and(|scheme| scheme == "dark");
            // A frame that is all shadow keeps its middle clear, as CSS does.
            if fill.is_none() {
                el = el.fill(paint::CLEAR)
            }
            el = self.elevate(el, token, dark)
        }
        Some(el)
    }

    pub(super) fn pseudo(&self, mut el: El, item: &Item, id: Id, reduced: bool) -> El {
        let attr = |key: &str| item.attrs.get(key).map(String::as_str);
        let number = |key: &str| attr(key).and_then(|v| v.parse::<f32>().ok());
        let boxes =
            [("before", forms::BEFORE), ("after", forms::AFTER), ("groupBox", forms::GROUP_BOX)];
        for (key, form) in boxes {
            // A ring round a circle is a circle, whatever its own size.
            let round = || item.round() || item.corner().is_some_and(|corner| !corner.continuous);
            if let Some(spec) = attr(key)
                && let Some(drawn) = self.pseudo_box(form, spec, round())
            {
                let mut drawn = drawn.key(format!("{id}-{key}"));
                if key == "groupBox" {
                    drawn = drawn.group_opacity(0., 1.);
                }
                el = el.child(drawn);
            }
        }
        if let Some(row) = rows::attr::<f32, 3>(forms::METAL, attr("metal")) {
            let [outset, radius, width] = row.numbers;
            if let (Some(outset), Some(radius), Some(width), Some(color)) = (
                outset,
                radius,
                width,
                row.words.first().and_then(|v| self.tint(v)),
            ) {
                let edge = Some(-outset);
                let ring = col()
                    .key(format!("{id}-metal"))
                    .pin(edge, edge, edge, edge)
                    .effect(super::metal::RING)
                    .effect_bleed(super::metal::BLOOM)
                    .effect_data(super::metal::data(color, radius, width))
                    .cycle(super::metal::turn())
                    .inert()
                    .a11y_hidden();
                // A tile that may be flying in (a tab dropped on Favorites) is cut to its box as it
                // flies, and so would its ring be: the ring comes once it has landed.
                el = el.child(if self.arrivals.borrow().contains(&id) && !reduced {
                    super::motion::after_flight(ring)
                } else {
                    ring
                });
            }
        }
        if let Some(spec) = attr("dash") {
            let mut words = spec.split(' ');
            let width = words.next().and_then(|v| v.parse::<f32>().ok());
            let color = words.next().and_then(|v| self.tint(v));
            let mut size = || words.next().and_then(|v| v.parse::<f32>().ok());
            let (dash, gap) = (size(), size());
            if let (Some(width), Some(color)) = (width, color) {
                el = el
                    .border(width, color)
                    .border_dash(dash.unwrap_or(4.), gap.unwrap_or(3.));
            }
        }
        if let Some(scale) = number("scale") {
            el = el.scale(scale);
            if !reduced {
                el = el.scale_motion(POP);
            }
        }
        if item.text.is_some()
            && let Some(color) = attr("hoverColor").and_then(|v| self.tint(v))
        {
            el = el.group_color(color);
        }
        if let Some(color) = attr("groupFill").and_then(|v| self.tint(v)) {
            // Over the part's own fill and under what is in it.
            let mut wash = col()
                .key(format!("{id}-group-fill"))
                .pin(Some(0.), Some(0.), Some(0.), Some(0.))
                .fill(color)
                .group_opacity(0., 1.)
                .paint_order(-1)
                .inert()
                .a11y_hidden();
            if let Some(corner) = item.corner() {
                wash = corner.on(wash);
            }
            el = el.child(wash);
        }
        if attr("hot").is_some() {
            el = el.on_hover_change(move |tree: &mut Tree, over, tx| {
                let next = if over {
                    Some(id)
                } else if tree.hot == Some(id) {
                    None
                } else {
                    tree.hot
                };
                if next == tree.hot {
                    return tx.live_only();
                }
                tree.hot = next;
                tx.instant()
            });
        }
        if attr("leans").is_some() {
            el = el.on_hover_change(move |tree: &mut Tree, over, tx| {
                let next = if over {
                    Some(id)
                } else if tree.leaning == Some(id) {
                    None
                } else {
                    tree.leaning
                };
                if next == tree.leaning {
                    return tx.live_only();
                }
                tree.leaning = next;
                tx.animated()
            });
        }
        el
    }

    /// Whether `bob`'s arrow goes round: once as it is first drawn, and while the pointer is on the
    /// `leans` part it is in, a few levels down.
    pub(super) fn bobbing(&self, id: Id) -> bool {
        fn holds(tree: &Tree, at: Id, id: Id, levels: u8) -> bool {
            levels > 0
                && tree.nodes.get(&at).is_some_and(|part| {
                    part.children
                        .iter()
                        .any(|&child| child == id || holds(tree, child, id, levels - 1))
                })
        }
        self.bobbing.contains_key(&id) || self.leaning.is_some_and(|part| holds(self, part, id, 5))
    }

    /// Whether the pointer is on the `leans` part that `glyph` is drawn in.
    pub(super) fn leans(&self, glyph: Id) -> bool {
        self.leaning
            .and_then(|part| self.nodes.get(&part))
            .is_some_and(|part| part.children.contains(&glyph))
    }

    /// `child` as it is drawn among the children of `parent`: what depends on its place there
    /// and on where the pointer is.
    pub(super) fn among(&self, mut el: El, child: &Item, parent: Id) -> El {
        let attr = |key: &str| child.attrs.get(key).map(String::as_str);
        let siblings = self.nodes.get(&parent).map(|node| node.children.as_slice());
        if let Some(spec) = attr("between")
            && siblings.and_then(<[Id]>::first) != Some(&child.id)
            && let Some(drawn) = self.pseudo_box(forms::BETWEEN, spec, child.round())
        {
            el = el.child(drawn.key(format!("{}-between", child.id)));
        }
        if let Some(room) = attr("yields").and_then(|v| v.parse::<f32>().ok())
            && siblings.and_then(<[Id]>::last) != Some(&child.id)
            && let Some(line) = attr("fill").and_then(|v| self.tint(v))
        {
            let ramp = room * RAMP;
            // `:has(b:focus-visible)`: it gives way to the keyboard on that part as to the pointer.
            let keyed = siblings.zip(self.keyed.shown).is_some_and(|(all, shown)| all.contains(&shown));
            let tail = |rest: f32, hovered: f32| {
                col()
                    .pin(None, Some(0.), Some(0.), Some(0.))
                    .w(ramp)
                    .group_opacity(if keyed { hovered } else { rest }, hovered)
                    .inert()
                    .a11y_hidden()
            };
            el = el
                .fill(paint::CLEAR)
                .child(
                    col()
                        .key("line")
                        .pin(Some(0.), Some(0.), Some(ramp), Some(0.))
                        .fill(line)
                        .inert()
                        .a11y_hidden(),
                )
                .child(tail(1., 0.).key("whole").fill(line))
                .child(tail(0., 1.).key("faded").linear_gradient(
                    std::f32::consts::FRAC_PI_2,
                    [(0., line), (1. - 1. / RAMP, line.alpha(0.))],
                ));
        }
        if let Some([scale, degrees]) =
            rows::attr::<f32, 2>(forms::HOT_POSE, attr("hotPose")).map(|row| row.all())
            && self.hot == Some(parent)
            && !self.dragging
        {
            el = el.scale(scale).rotate(degrees.to_radians());
        }
        // The page does not see the pointer move while it carries a drag, so a row keeps its rest.
        let keyed = self.keyed.row == Some(parent);
        let open = !self.dragging && (self.hot == Some(parent) || keyed);
        match attr("collapse").and_then(|v| v.parse::<f32>().ok()) {
            Some(margin) if !open => el.w(SLIVER).mr(margin).clip_rounded(0.),
            // `reveal` shows it under the pointer only; the keyboard has to see where it is too.
            Some(_) if keyed => el.group_opacity(1., 1.),
            _ => el,
        }
    }

    /// A `reveal` part: there for the pointer on its group, and for the keyboard on the part.
    pub(super) fn revealed(&self, el: El, id: Id, shown: f32) -> El {
        let keyed = self.keyed.shown == Some(id);
        el.group_opacity(if keyed { shown } else { 0. }, shown)
    }

    /// Whether the pointer or the keyboard is on `row` or on a `hot` part inside it.
    pub(super) fn holds_pointer(&self, row: Id) -> bool {
        fn within(tree: &Tree, at: Id, hot: Id) -> bool {
            at == hot
                || tree
                    .nodes
                    .get(&at)
                    .is_some_and(|node| node.children.iter().any(|&child| within(tree, child, hot)))
        }
        [self.hot, self.keyed.row, self.keyed.shown]
            .into_iter()
            .flatten()
            .any(|hot| within(self, row, hot))
    }

    /// Notes where the keyboard is, and whether its ring shows. True when it went into or out
    /// of a `hot` row or a `reveal` part, which then has to be drawn again.
    pub(super) fn refocus(&mut self, focused: Option<Id>, ring: bool) -> bool {
        if (self.keyed.at, self.keyed.ring) == (focused, ring) {
            return false;
        }
        // The nearest part that `is` so from the focused one up, itself included.
        let holder = |is: &dyn Fn(&Item) -> bool| {
            let mut found = focused;
            while let Some(at) = found
                && !self.nodes.get(&at).is_some_and(is)
            {
                found = self
                    .nodes
                    .values()
                    .find(|node| node.children.contains(&at))
                    .map(|node| node.id);
            }
            found
        };
        let next = Keyed {
            at: focused,
            row: holder(&|node| node.attrs.contains_key("hot")),
            shown: if ring { holder(&|node| node.attrs.contains_key("reveal")) } else { None },
            ring,
            address: ring && holder(&|node| node.class(cls::ADDRESS)).is_some(),
        };
        if *TRACED && (next.at, next.ring) != (self.keyed.at, self.keyed.ring) {
            super::write_line(&format!(
                "focus {} {}",
                focused.map_or("none".into(), |id| id.to_string()),
                if ring { "ring" } else { "plain" }
            ));
        }
        let drawn = |keyed: &Keyed| (keyed.row, keyed.shown, keyed.address);
        let changed = drawn(&self.keyed) != drawn(&next);
        self.keyed = next;
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: Id, attrs: &[(&str, &str)], children: &[Id]) -> Item {
        serde_json::from_value(serde_json::json!({
            "id": id,
            "tag": "div",
            "attrs": attrs.iter().copied().collect::<std::collections::HashMap<_, _>>(),
            "children": children,
        }))
        .unwrap()
    }

    #[test]
    fn the_keyboard_in_a_row_opens_it_as_the_pointer_does() {
        let mut tree = Tree::default();
        for node in [
            item(1, &[], &[2, 5]),
            item(2, &[("hot", "1")], &[3, 4]),
            item(3, &[], &[]),
            item(4, &[("collapse", "4")], &[]),
            item(5, &[], &[]),
        ] {
            tree.nodes.insert(node.id, node);
        }
        assert!(!tree.holds_pointer(2));
        // Focus on the row's button opens the row, and moving on to its close button keeps it.
        assert!(tree.refocus(Some(3), true));
        assert!(tree.holds_pointer(2) && tree.holds_pointer(1));
        assert!(!tree.refocus(Some(4), true));
        assert_eq!((tree.keyed.at, tree.keyed.row), (Some(4), Some(2)));
        // Out of the row, it shuts again.
        assert!(tree.refocus(Some(5), true));
        assert!(!tree.holds_pointer(2));
        assert!(!tree.refocus(None, true));
    }

    #[test]
    fn the_keyboard_s_ring_on_a_hidden_part_shows_it_and_a_press_does_not() {
        let mut tree = Tree::default();
        for node in [
            item(1, &[], &[2, 4]),
            item(2, &[("reveal", "1")], &[3]),
            item(3, &[], &[]),
            item(4, &[], &[]),
        ] {
            tree.nodes.insert(node.id, node);
        }
        // On the part or inside it, with the ring: it is drawn again, shown.
        assert!(tree.refocus(Some(3), true));
        assert_eq!(tree.keyed.shown, Some(2));
        assert!(tree.holds_pointer(1));
        // A press focuses without a ring, and `:focus-visible` does not match.
        assert!(tree.refocus(Some(3), false));
        assert_eq!(tree.keyed.shown, None);
        assert!(tree.refocus(Some(2), true));
        assert!(tree.refocus(Some(4), true));
        assert_eq!(tree.keyed.shown, None);
    }

    #[test]
    fn the_keyboard_s_ring_inside_the_address_opens_it_as_the_pointer_does() {
        let mut tree = Tree::default();
        for node in [
            item(1, &[], &[2, 4]),
            item(2, &[("class", "address")], &[3]),
            item(3, &[], &[]),
            item(4, &[], &[]),
        ] {
            tree.nodes.insert(node.id, node);
        }
        assert!(!tree.address_open());
        assert!(tree.refocus(Some(3), true));
        assert!(tree.address_open());
        // A press on it opens the palette and leaves no ring: it is at rest again behind it.
        assert!(tree.refocus(Some(3), false));
        assert!(!tree.address_open());
        assert!(!tree.refocus(Some(4), true));
        tree.address_hover = true;
        assert!(tree.address_open());
    }

    use super::super::{Patch, view};
    use rune::{Env, Key, KeyEvent, Mods, Runtime};

    fn node(value: serde_json::Value) -> Item {
        serde_json::from_value(value).unwrap()
    }

    fn window(put: Vec<Item>) -> Runtime<Tree> {
        let mut tree = Tree::default();
        tree.apply(Patch { put, drop: vec![] });
        let mut rt = Runtime::new(tree, view, (320., 240.), Env::new(false, 2.));
        rt.poll = Some(super::super::motion::poll);
        rt.frame(0.);
        rt
    }

    fn press(rt: &mut Runtime<Tree>, key: Key, shift: bool) {
        let mods = Mods {
            shift,
            ..Mods::default()
        };
        rt.key(KeyEvent { key, mods });
        // The frame that notes where the keyboard went, the one that draws for it, and the fade.
        for _ in 0..30 {
            rt.frame(1. / 60.);
        }
    }

    fn part(rt: &Runtime<Tree>, key: &str) -> rune::ElementInfo {
        rt.elements()
            .into_iter()
            .find(|e| e.key.as_deref() == Some(key))
            .unwrap()
    }

    fn focused(rt: &Runtime<Tree>) -> Option<String> {
        rt.elements().into_iter().find(|e| e.focused)?.key
    }

    // Two rows, each a button and a close button that takes room only while its row is open.
    fn rows() -> Vec<Item> {
        let row = |id: u64| {
            node(serde_json::json!({"id":id,"tag":"li","children":[id + 1, id + 2],
                "attrs":{"class":"tab","hot":"1","axis":"row","hover":"#ff0000","width":"200","height":"30"}}))
        };
        let button = |id: u64, attrs: serde_json::Value| {
            node(serde_json::json!({"id":id,"tag":"button","children":[],"attrs":attrs}))
        };
        let select = serde_json::json!({"events":"click","grow":"1","height":"30"});
        let close = serde_json::json!({"events":"click","collapse":"4","reveal":"1","width":"24","height":"24"});
        vec![
            node(serde_json::json!({"id":0,"tag":"root","attrs":{},"children":[1]})),
            node(serde_json::json!({"id":1,"tag":"ul","attrs":{},"children":[10, 20]})),
            row(10),
            button(11, select.clone()),
            button(12, close.clone()),
            row(20),
            button(21, select),
            button(22, close),
        ]
    }

    #[test]
    fn tab_reaches_a_row_s_shut_close_button_from_either_side_and_opens_the_row() {
        let mut rt = window(rows());
        // Shut, it takes no room, and a reader is not told it is disabled.
        let shut = part(&rt, "12");
        assert!(shut.rect[2] < 1. && !shut.inert && shut.focusable);
        press(&mut rt, Key::Tab, false);
        assert_eq!(focused(&rt).as_deref(), Some("11"));
        let open = part(&rt, "12");
        assert_eq!((open.rect[2], open.opacity), (24., 1.));
        press(&mut rt, Key::Tab, false);
        assert_eq!(focused(&rt).as_deref(), Some("12"));
        press(&mut rt, Key::Tab, false);
        assert_eq!(focused(&rt).as_deref(), Some("21"));
        assert!(part(&rt, "12").rect[2] < 1.);
        // Back from the next row: the web stops on the button though it has no width.
        press(&mut rt, Key::Tab, true);
        assert_eq!(focused(&rt).as_deref(), Some("12"));
        assert_eq!(part(&rt, "12").rect[2], 24.);
    }

    #[test]
    fn the_keyboard_in_a_row_does_not_light_its_hover() {
        let mut rt = window(rows());
        press(&mut rt, Key::Tab, false);
        assert_eq!(focused(&rt).as_deref(), Some("11"));
        assert_eq!(part(&rt, "10").hover, 0.);
        // The pointer does.
        let (x, y) = rt.find("21").unwrap();
        rt.pointer_move(x, y);
        for _ in 0..30 {
            rt.frame(1. / 60.);
        }
        assert_eq!((part(&rt, "10").hover, part(&rt, "20").hover), (0., 1.));
    }

    #[test]
    fn a_part_shown_on_hover_shows_for_the_keyboard_on_it_alone() {
        let mut rt = window(vec![
            node(serde_json::json!({"id":0,"tag":"root","attrs":{},"children":[1]})),
            node(serde_json::json!({"id":1,"tag":"div","children":[2, 3],
                "attrs":{"hoverGroup":"1","axis":"row","width":"200","height":"30"}})),
            node(serde_json::json!({"id":2,"tag":"button","children":[],
                "attrs":{"events":"click","width":"100","height":"30"}})),
            node(serde_json::json!({"id":3,"tag":"button","children":[],
                "attrs":{"events":"click","reveal":"1","width":"24","height":"24"}})),
        ]);
        // On its neighbour, the group stays at rest: only `:hover` lights it.
        press(&mut rt, Key::Tab, false);
        assert_eq!(focused(&rt).as_deref(), Some("2"));
        assert_eq!(part(&rt, "3").opacity, 0.);
        press(&mut rt, Key::Tab, false);
        assert_eq!(focused(&rt).as_deref(), Some("3"));
        assert_eq!(part(&rt, "3").opacity, 1.);
        press(&mut rt, Key::Tab, true);
        assert_eq!(part(&rt, "3").opacity, 0.);
    }

    #[test]
    fn a_part_only_offered_on_hover_is_drawn_as_faintly_as_it_says() {
        let mut rt = window(vec![
            node(serde_json::json!({"id":0,"tag":"root","attrs":{},"children":[1]})),
            node(serde_json::json!({"id":1,"tag":"div","children":[2, 3],
                "attrs":{"hoverGroup":"1","axis":"row","width":"200","height":"30"}})),
            node(serde_json::json!({"id":2,"tag":"button","children":[],
                "attrs":{"events":"click","width":"100","height":"30"}})),
            node(serde_json::json!({"id":3,"tag":"button","children":[],
                "attrs":{"events":"click","reveal":"0.5","width":"24","height":"24"}})),
        ]);
        assert_eq!(part(&rt, "3").opacity, 0.);
        let (x, y) = rt.find("2").unwrap();
        rt.pointer_move(x, y);
        for _ in 0..30 {
            rt.frame(1. / 60.);
        }
        assert_eq!(part(&rt, "3").opacity, 0.5);
        rt.pointer_move(300., 200.);
        press(&mut rt, Key::Tab, false);
        press(&mut rt, Key::Tab, false);
        assert_eq!(focused(&rt).as_deref(), Some("3"));
        assert_eq!(part(&rt, "3").opacity, 0.5);
    }

    #[test]
    fn a_group_box_is_drawn_round_its_part_only_while_the_pointer_is_on_the_group() {
        let mut rt = window(vec![
            node(serde_json::json!({"id":0,"tag":"root","attrs":{},"children":[1]})),
            node(serde_json::json!({"id":1,"tag":"div","children":[2],
                "attrs":{"hoverGroup":"1","width":"200","height":"60","padding-left":"10","padding-top":"10"}})),
            node(serde_json::json!({"id":2,"tag":"div","children":[],
                "attrs":{"groupBox":"-2 -2 -2 -2 - - 11 #00000000 2 #ff0000","width":"86","height":"40"}})),
        ]);
        let ring = |rt: &Runtime<Tree>| part(rt, "2-groupBox");
        let [x, y, w, h] = part(&rt, "2").rect;
        assert_eq!(ring(&rt).rect, [x - 2., y - 2., w + 4., h + 4.]);
        assert_eq!(ring(&rt).opacity, 0.);
        let (x, y) = rt.find("1").unwrap();
        rt.pointer_move(x, y);
        for _ in 0..30 {
            rt.frame(1. / 60.);
        }
        assert_eq!(ring(&rt).opacity, 1.);
        rt.pointer_move(300., 200.);
        for _ in 0..30 {
            rt.frame(1. / 60.);
        }
        assert_eq!(ring(&rt).opacity, 0.);
    }

    #[test]
    fn a_child_takes_its_hot_pose_while_the_pointer_is_on_the_hot_part_it_is_in() {
        let row = |id: u64| {
            node(serde_json::json!({"id":id,"tag":"button","children":[id + 1],
                "attrs":{"events":"click","hot":"1","axis":"row","width":"200","height":"40"}}))
        };
        let tile = |id: u64| {
            node(serde_json::json!({"id":id,"tag":"span","children":[],
                "attrs":{"hotPose":"1.5 -4","scale":"1","width":"28","height":"28"}}))
        };
        let mut rt = window(vec![
            node(serde_json::json!({"id":0,"tag":"root","attrs":{},"children":[1]})),
            node(serde_json::json!({"id":1,"tag":"div","attrs":{},"children":[10, 20]})),
            row(10),
            tile(11),
            row(20),
            tile(21),
        ]);
        let over = |rt: &mut Runtime<Tree>, at: (f32, f32)| {
            rt.pointer_move(at.0, at.1);
            for _ in 0..60 {
                rt.frame(1. / 60.);
            }
        };
        assert_eq!((part(&rt, "11").scale, part(&rt, "21").scale), (1., 1.));
        // Anywhere on the row, not only on the tile.
        let (x, y) = rt.find("20").unwrap();
        over(&mut rt, (x + 60., y));
        assert_eq!((part(&rt, "11").scale, part(&rt, "21").scale), (1., 1.5));
        let (x, y) = rt.find("10").unwrap();
        over(&mut rt, (x + 60., y));
        assert_eq!((part(&rt, "11").scale, part(&rt, "21").scale), (1.5, 1.));
        over(&mut rt, (300., 200.));
        assert_eq!((part(&rt, "11").scale, part(&rt, "21").scale), (1., 1.));
    }

    #[test]
    fn a_menu_row_that_cannot_be_chosen_takes_the_highlight_from_no_row() {
        let row = |id: u64, disabled: bool| {
            let mut attrs = serde_json::json!({"class":"bark-menu-row","width":"120","height":"32",
                "events":"pointerenter pointerleave click"});
            if disabled {
                attrs["disabled"] = "1".into();
            }
            node(serde_json::json!({"id":id,"tag":"button","children":[],"attrs":attrs}))
        };
        let mut rt = window(vec![
            node(serde_json::json!({"id":0,"tag":"root","attrs":{},"children":[1]})),
            node(serde_json::json!({"id":1,"tag":"div","attrs":{},"children":[2, 3]})),
            row(2, false),
            row(3, true),
        ]);
        let over = |rt: &mut Runtime<Tree>, key: &str| {
            let (x, y) = rt.find(key).unwrap();
            rt.pointer_move(x, y);
            rt.frame(1. / 60.);
            std::mem::take(&mut *rt.state.sent.borrow_mut())
        };
        assert_eq!(over(&mut rt, "2"), ["pointerenter 2"]);
        // Onto the disabled row: the row left says so, and the disabled one says nothing.
        assert_eq!(over(&mut rt, "3"), ["pointerleave 2"]);
        assert_eq!(rt.state.pointed_row, None);
        assert_eq!(over(&mut rt, "2"), ["pointerenter 2"]);
    }

    #[test]
    fn a_click_says_which_modifier_keys_were_held_for_picking_tabs() {
        let mut rt = window(vec![
            node(serde_json::json!({"id":0,"tag":"root","attrs":{},"children":[1]})),
            node(serde_json::json!({"id":1,"tag":"button","children":[],
                "attrs":{"events":"click","width":"120","height":"32"}})),
        ]);
        let click = |rt: &mut Runtime<Tree>, mods: Mods| {
            rt.physical_input(rune::PhysicalInput::Modifiers(mods));
            let (x, y) = rt.find("1").unwrap();
            rt.pointer_down(x, y);
            rt.pointer_up(x, y);
            rt.frame(1. / 60.);
            std::mem::take(&mut *rt.state.sent.borrow_mut())
        };
        assert_eq!(click(&mut rt, Mods::default()), ["click 1"]);
        let cmd = Mods { cmd: true, ..Mods::default() };
        assert_eq!(click(&mut rt, cmd), ["click 1 meta"]);
        let shift = Mods { shift: true, ..Mods::default() };
        assert_eq!(click(&mut rt, shift), ["click 1 shift"]);
    }

    #[test]
    fn a_typed_character_reaches_the_document_unless_a_field_takes_it() {
        let mut rt = window(vec![
            node(serde_json::json!({"id":0,"tag":"root","attrs":{},"children":[1, 2]})),
            node(serde_json::json!({"id":1,"tag":"button","children":[],
                "attrs":{"events":"click","width":"100","height":"30"}})),
            node(serde_json::json!({"id":2,"tag":"input","children":[],
                "attrs":{"value":"","width":"200","height":"24"}})),
        ]);
        rt.on_key = Some(super::super::unhandled_key);
        let typed = |rt: &mut Runtime<Tree>, text: &str| {
            press(rt, Key::Text(text.into()), false);
            std::mem::take(&mut *rt.state.values.borrow_mut())
        };
        // Nothing focused, then a button: a menu's type-ahead hears the letter.
        assert_eq!(typed(&mut rt, "c"), ["keydown 0 c"]);
        press(&mut rt, Key::Tab, false);
        assert_eq!(focused(&rt).as_deref(), Some("1"));
        assert_eq!(typed(&mut rt, "c"), ["keydown 0 c"]);
        // In a field it is text, and the document hears nothing.
        press(&mut rt, Key::Tab, false);
        assert_eq!(typed(&mut rt, "c"), Vec::<String>::new());
        assert_eq!(rt.state.edits[&2].text, "c");
    }

    #[test]
    fn an_inactive_space_text_glyph_keeps_its_opacity_across_frames() {
        // A monochrome Unicode glyph (such as ▲) in an inactive space button scales back from
        // 1.12 to 1 on its span while opacity/hoverOpacity live on the text leaf itself. Across
        // settled frames and hover, its glyph alpha must stay at 0.6 * ink-muted (0.9 on hover)
        // instead of decaying under repeated paint-keep copies of a folded layer.
        let make = |active: bool| {
            let btn = if active {
                serde_json::json!({
                    "class": "space active", "axis": "row", "align": "center", "justify": "center",
                    "color": "ink-accent", "hover": "ink-hover", "width": "28", "height": "28", "radius": "7"
                })
            } else {
                serde_json::json!({
                    "class": "space", "axis": "row", "align": "center", "justify": "center",
                    "color": "ink-muted", "hover": "ink-hover", "hoverColor": "ink-text",
                    "width": "28", "height": "28", "radius": "7"
                })
            };
            let span = if active {
                serde_json::json!({
                    "class": "profile-emoji", "color": "ink-accent", "size": "14", "leading": "1", "scale": "1.12"
                })
            } else {
                serde_json::json!({
                    "class": "profile-emoji", "color": "ink-muted", "hoverColor": "ink-text",
                    "size": "14", "leading": "1", "scale": "1"
                })
            };
            let txt = if active {
                serde_json::json!({"color": "ink-accent", "size": "14", "leading": "1"})
            } else {
                serde_json::json!({
                    "color": "ink-muted", "hoverColor": "ink-text", "size": "14", "leading": "1",
                    "opacity": "0.6", "hoverOpacity": "0.9"
                })
            };
            vec![
                node(serde_json::json!({
                    "id": 0, "tag": "root", "children": [1],
                    "attrs": {
                        "class": "app", "fill": "#0f1d16", "end": "#0f1d16",
                        "ink-text": "#eef6f2", "ink-muted": "#eef6f2e6",
                        "ink-accent": "#8a81e0", "ink-hover": "#ffffff0f"
                    }
                })),
                node(serde_json::json!({"id": 1, "tag": "div", "attrs": {"axis": "row", "width": "120", "height": "40"}, "children": [2]})),
                node(serde_json::json!({"id": 2, "tag": "button", "attrs": btn, "children": [3]})),
                node(serde_json::json!({"id": 3, "tag": "span", "attrs": span, "children": [4]})),
                node(serde_json::json!({"id": 4, "tag": "text", "text": "▲", "attrs": txt, "children": []})),
            ]
        };
        let mut rt = window(make(true));
        rt.text.set_families(crate::layout::FAMILIES.0, crate::layout::FAMILIES.1);
        rt.frame(1. / 60.);
        let glyph_alpha = |rt: &Runtime<Tree>| {
            rt.instances
                .iter()
                .find(|i| i.kind() == Some(rune::render::Kind::Glyph))
                .expect("triangle glyph instance")
                .fill[3]
        };
        assert!((glyph_alpha(&rt) - 1.0).abs() < 0.01);

        rt.state.replay.push_back((0., Patch { put: make(false), drop: vec![] }));
        for _ in 0..45 {
            rt.frame(1. / 60.);
        }
        // `#eef6f2e6` alpha (0xe6 / 255 ≈ 0.902) * 0.6 ≈ 0.541.
        let rest_expected = (0xe6 as f32 / 255.) * 0.6;
        assert!(
            (glyph_alpha(&rt) - rest_expected).abs() < 0.02,
            "inactive glyph alpha drifted to {}",
            glyph_alpha(&rt)
        );

        let (x, y) = rt.find("2").unwrap();
        rt.pointer_move(x, y);
        for _ in 0..20 {
            rt.frame(1. / 60.);
        }
        assert!(
            (glyph_alpha(&rt) - 0.9).abs() < 0.02,
            "hovered glyph alpha drifted to {}",
            glyph_alpha(&rt)
        );
    }
}
