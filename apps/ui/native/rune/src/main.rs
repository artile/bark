mod a11y;
mod backdrop;
mod cards;
#[cfg(not(target_os = "macos"))]
mod desktop;
#[cfg(not(target_os = "macos"))]
mod desktop_images;
mod drag;
mod dress;
mod fields;
mod foot;
mod images;
mod intro;
mod metal;
mod motion;
mod paint;
mod pseudo;
mod rate;
#[cfg(target_os = "macos")]
mod reader;
mod select;
mod shell;
#[cfg(target_os = "macos")]
mod surface;
mod widget;
use backdrop::{Gradients, TILE};
#[cfg(target_os = "macos")]
use raw_window_handle::RawWindowHandle;
use rune::Live;
use rune::{
    App, AppSpec, Chrome, Cx, El, GrowthSpec, ScrollSpec, TextStyle, WindowOptions, col,
    color::hex, row, text,
};
use rune::{Cursor, ImageCache, Phase};
use rune::{Key, Pixels, TextEdit};
use serde::Deserialize;
use serde_json::json;
use std::cell::RefCell;
#[cfg(target_os = "macos")]
use std::ffi::{c_char, c_void};
// All keys are generated host IDs or a closed set of style and event names.
use rustc_hash::FxHashMap as HashMap;
type Rect = Live<[f32; 4]>;

use std::{
    ffi::CString,
    io::{self, BufRead},
};

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn bark_click(surface: i32, x: f32, y: f32);
    fn bark_attach(view: *mut c_void, driver: surface::Driver, reader: reader::Read);
    fn bark_command(json: *const c_char);
    fn bark_ask_now(json: *const c_char) -> i32;
    fn bark_listen_links();
}

/// What a line from the host asks of the window.
enum Line {
    /// A patch of the window's own tree, and whether it is a whole snapshot of it.
    Patch(Patch, bool),
    /// A patch of a surface's tree, and whether it is a whole snapshot of it.
    Surface(i32, Patch, bool),
    /// A patch that could not be read, so the tree it was for has fallen behind the host's: the
    /// line that asks the host for a snapshot of it (`patch-lost`, `surface-lost <id>`).
    Lost(String),
    Sidebar(Option<f32>),
    Click(Id),
    Command(CString),
    Skip,
}

/// Reads a line of the host's. A patch that does not decode is left out rather than ending the
/// browser: the host is told, and sends the whole tree again.
fn read(line: String, gradients: &mut Gradients) -> Line {
    let (json, snapshot) = match (line.strip_prefix("patch "), line.strip_prefix("snapshot ")) {
        (Some(json), _) => (Some(json), false),
        (_, Some(json)) => (Some(json), true),
        _ => (None, false),
    };
    if let Some(json) = json {
        return match gradients.decode(json) {
            Ok(patch) => Line::Patch(patch, snapshot),
            Err(error) => {
                eprintln!("Invalid Rune patch, asking for a snapshot: {error}");
                Line::Lost("patch-lost".into())
            }
        };
    }
    let surface = match (
        line.strip_prefix("surface "),
        line.strip_prefix("surface-snapshot "),
    ) {
        (Some(payload), _) => Some((payload, false)),
        (_, Some(payload)) => Some((payload, true)),
        _ => None,
    };
    if let Some((payload, snapshot)) = surface {
        let Some((id, data)) = payload.split_once(' ') else {
            eprintln!("Invalid Rune surface line");
            return Line::Skip;
        };
        let Ok(id) = id.parse::<i32>() else {
            eprintln!("Invalid Rune surface id");
            return Line::Skip;
        };
        return match gradients.decode(data) {
            Ok(patch) => Line::Surface(id, patch, snapshot),
            Err(error) => {
                eprintln!("Invalid Rune surface patch, asking for a snapshot: {error}");
                Line::Lost(format!("surface-lost {id}"))
            }
        };
    }
    if let Some(value) = line.strip_prefix("sidebar ") {
        return Line::Sidebar(value.parse::<f32>().ok());
    }
    if let Some(id) = line.strip_prefix("click ").and_then(|v| v.parse().ok()) {
        return Line::Click(id);
    }
    CString::new(line).map_or(Line::Skip, Line::Command)
}

include!(concat!(env!("OUT_DIR"), "/glyphs.rs"));
// The web renderer sets `system-ui` with `-webkit-font-smoothing: antialiased`. Draw the same
// face without the smoothing dilation, keeping Inter where the system font is missing.
const FAMILIES: (&str, &str) = ("System Font, Inter", "ui-monospace, Inter");
const SMOOTHING: rune::FontSmoothing = rune::FontSmoothing::Off;
type Id = u64;
fn utf16_start(edit: &TextEdit) -> usize {
    edit.text[..edit.anchor.min(edit.focus)]
        .encode_utf16()
        .count()
}
fn utf16_end(edit: &TextEdit) -> usize {
    edit.text[..edit.anchor.max(edit.focus)]
        .encode_utf16()
        .count()
}

#[derive(Deserialize)]
struct Item {
    id: Id,
    tag: String,
    text: Option<String>,
    attrs: HashMap<String, String>,
    children: Vec<Id>,
    #[serde(skip)]
    version: usize,
    #[serde(skip)]
    gradient: Option<backdrop::Picture>,
}

#[derive(Deserialize)]
struct Patch {
    put: Vec<Item>,
    drop: Vec<Id>,
}

#[derive(Clone, Copy)]
struct DrawEnv {
    tiles: (usize, usize),
    grain_scale: f32,
    reduced_motion: bool,
}

// Keep each bundled glyph's recent renderings, one for each ink and size it is drawn in.
// Looking up the pixels avoids allocating, recoloring and hashing the same SVG for every
// visible row, and a glyph drawn in two inks at once (at rest and under the pointer) keeps both.
struct Glyph {
    ink: String,
    line: Option<String>,
    width: f32,
    pixels: Pixels,
}

#[derive(Default)]
struct Tree {
    surface: i32,
    intro: Option<intro::Scene>,
    probe: Option<(String, bool)>,
    nodes: HashMap<Id, Item>,
    click: std::cell::Cell<Option<Id>>,
    patch_ms: std::cell::Cell<f64>,
    images: Option<ImageCache>,
    pictures: HashMap<Id, rune::Image>,
    sources: images::Sources,
    echoes: HashMap<Id, fields::Echoes>,
    // Each field's length when its last change settled: `maxlength` cuts only what is added.
    lengths: HashMap<Id, usize>,
    caret: std::cell::Cell<[f32; 4]>,
    caret_of: std::cell::Cell<fields::Caret>,
    glyphs: RefCell<HashMap<String, Vec<Glyph>>>,
    palette: HashMap<String, String>,
    ink_version: usize,
    grain: Option<Pixels>,
    pad: Option<(bool, Pixels)>,
    address_hover: bool,
    sidebar_left: Option<f32>,
    pointer: [f32; 2],
    pointed_row: Option<Id>,
    dial: Option<(f32, Option<f32>)>,
    edits: HashMap<Id, TextEdit>,
    scratch: TextEdit,
    roved: Vec<Id>,
    closed: Vec<Id>,
    turn: fields::Turn,
    // What a test reads back: the events a tree reported, in order.
    #[cfg(test)]
    sent: RefCell<Vec<String>>,
    #[cfg(test)]
    values: RefCell<Vec<String>>,
    removal: Option<(&'static str, usize)>,
    focused: std::cell::Cell<Option<Id>>,
    // A surface's keys pressed after the document moved focus (`focus`, `select`, `blur`) and
    // before a frame applied the move: they go where focus went, as a DOM's `focus()` is at once.
    refocusing: bool,
    held: Vec<(String, u32)>,
    anchors: HashMap<Id, Rect>,
    dragging: bool,
    suppress_click: Option<Id>,
    // The field that had the keyboard when the pointer last moved over a `holdFocus` part.
    kept: Option<Id>,
    targets: RefCell<Vec<(Id, Rect)>>,
    revision: usize,
    replay: std::collections::VecDeque<(f64, Patch)>,
    moving: Option<motion::Pace>,
    turning: Vec<Id>,
    // How many of `turning` have been drawn turned back, and go round on the next frame.
    turned: usize,
    // The `hot` row the pointer is on.
    hot: Option<Id>,
    // The `leans` part the pointer is on, whose `hoverTurn` glyph is turned.
    leaning: Option<Id>,
    // Where the keyboard is, and the row or hidden part drawn open for it.
    keyed: pseudo::Keyed,
    // What a part draws over the whole window while it is open: a select's menu.
    floats: RefCell<Vec<El>>,
}

impl Tree {
    /// A snapshot is the whole tree: what it leaves out is gone, as the patches that were lost
    /// would have said.
    fn snapshot(&mut self, mut patch: Patch) {
        let kept: std::collections::HashSet<Id> = patch.put.iter().map(|item| item.id).collect();
        patch
            .drop
            .extend(self.nodes.keys().filter(|id| !kept.contains(id)));
        self.receive(patch)
    }

    fn apply(&mut self, patch: Patch) {
        self.revision += 1;
        for id in patch.drop {
            if self.intro.as_ref().is_some_and(|s| s.id == id) {
                self.intro = None;
            }
            if self.pointed_row == Some(id) {
                self.pointed_row = None;
            }
            self.nodes.remove(&id);
            self.pictures.remove(&id);
            self.sources.remove(&id);
            self.edits.remove(&id);
            self.echoes.remove(&id);
            self.lengths.remove(&id);
            self.anchors.remove(&id);
        }
        for mut item in patch.put {
            if item.class("intro") && item.attrs.contains_key("hidden") {
                self.intro = None;
            } else if item.class("intro") && self.intro.as_ref().is_none_or(|s| s.id != item.id) {
                self.intro = Some(intro::Scene::new(&item, self.images.as_ref()))
            }
            if let Some(scene) = &mut self.intro {
                scene.observe(&item, self.images.as_ref())
            }
            if item.class("app")
                || item.class("overlay")
                || item.class("little-arc")
                || item.class("mod-window")
            {
                // Grain changes the window texture only. Tabs depend on the
                // colour roles, including those used for hover and selection.
                if item.attrs.len() != self.palette.len()
                    || item
                        .attrs
                        .iter()
                        .any(|(k, v)| k != "grain" && self.palette.get(k) != Some(v))
                {
                    self.ink_version = self.revision;
                }
                self.palette.clone_from(&item.attrs);
            }
            if item.class("te-pad") {
                let dark = item.class("dark");
                if self.pad.as_ref().is_none_or(|(was, _)| *was != dark) {
                    self.pad = Some((dark, backdrop::color_pad(dark)))
                }
            }
            if matches!(item.tag.as_str(), "input" | "textarea")
                && !item.attrs.contains_key("range")
                && !item.attrs.contains_key("toggle")
            {
                let edit = self.edits.entry(item.id).or_insert_with(|| {
                    let text = item.attrs.get("value").cloned().unwrap_or_default();
                    self.lengths.insert(item.id, fields::units(&text));
                    let mut edit = TextEdit::new(text);
                    edit.anchor = 0;
                    edit
                });
                let value = item.attrs.get("value");
                // A pasted shortcut or two coalesced edits can switch to a site with the
                // same empty value the document last sent. Discard the consumed keyword.
                let entered_site = item.attrs.contains_key("siteSearch")
                    && self
                        .nodes
                        .get(&item.id)
                        .is_some_and(|n| !n.attrs.contains_key("siteSearch"));
                if entered_site {
                    self.echoes.remove(&item.id);
                }
                let unchanged = !entered_site
                    && self.nodes.get(&item.id).and_then(|n| n.attrs.get("value")) == value;
                if unchanged
                    && let Some(value) = value
                    && edit.text == *value
                    && let Some(queue) = self.echoes.get_mut(&item.id)
                {
                    queue.settle(value)
                } else if !unchanged
                    && let Some(value) = value
                    && !self
                        .echoes
                        .get_mut(&item.id)
                        .is_some_and(|queue| queue.accept(value))
                    && edit.text != *value
                    && !edit.is_composing()
                {
                    edit.replace_text(value);
                    self.lengths.insert(item.id, fields::units(&edit.text));
                }
                // The host has no direct line to this window's focus, so a request to
                // focus or select a field arrives as a counter that changes on each ask.
                let previous = self.nodes.get(&item.id);
                let asked = |name: &str| {
                    item.attrs
                        .get(name)
                        .is_some_and(|ask| previous.and_then(|n| n.attrs.get(name)) != Some(ask))
                };
                if asked("takeFocus") {
                    edit.focused = true;
                }
                if asked("takeSelection") {
                    edit.set_selection(0, edit.text.len());
                }
            }
            if item.attrs.contains_key("anchor")
                || item.attrs.contains_key("range")
                || item.class("te-pad")
                || item.class("new-button")
                || item.class("bucket")
                || item.class("address-button")
                || item.class("app-menu")
                || item.class("profile-header")
                || item.class("split-panes")
            {
                self.anchors
                    .entry(item.id)
                    .or_insert_with(|| Live::new([0.; 4]));
            }
            if item.tag == "img" {
                let was = self.nodes.get(&item.id);
                let kept = |key: &str| was.is_some_and(|n| n.attrs.get(key) == item.attrs.get(key));
                let (same, tone) = (kept("src"), kept("invert") && kept("saturate"));
                if !self.pictures.contains_key(&item.id) || !same || !tone {
                    images::update(
                        &mut item,
                        self.images.as_ref(),
                        &mut self.pictures,
                        &mut self.sources,
                        same,
                    );
                }
                images::forget(&mut item);
            }
            if item.attrs.get("tabindex").is_some_and(|order| order == "0")
                && self
                    .nodes
                    .get(&item.id)
                    .and_then(|was| was.attrs.get("tabindex"))
                    .is_some_and(|order| order.starts_with('-'))
            {
                self.roved.push(item.id);
            }
            if item.attrs.contains_key("option")
                && item.attrs.contains_key("hidden")
                && self
                    .nodes
                    .get(&item.id)
                    .is_some_and(|was| !was.attrs.contains_key("hidden"))
            {
                self.closed.push(item.id);
            }
            item.version = self.revision;
            self.nodes.insert(item.id, item);
        }
    }

    // A roving group keeps its one Tab stop on the selected part. When the keyboard is
    // in the group it goes with the stop, as the web's FollowSelection moves it.
    // A closing select hides all but its choice: the keyboard goes to what is left.
    fn follow_focus(&mut self, tx: &mut rune::Tx) {
        let roved = std::mem::take(&mut self.roved);
        let closed = std::mem::take(&mut self.closed);
        let focused = tx.focused().and_then(|key| key.parse::<Id>().ok());
        let groups = self.nodes.values().map(|node| node.children.as_slice());
        let next = focused.and_then(|at| {
            fields::follows(&roved, at, groups).or_else(|| {
                closed
                    .contains(&at)
                    .then(|| self.options(at).first().copied())?
            })
        });
        if let Some(next) = next {
            tx.focus(next.to_string(), tx.focus_visible());
        }
    }

    // The options a select shows beside `id`: all of them when open, its choice when closed.
    fn options(&self, id: Id) -> Vec<Id> {
        let shown = |option: &&Id| {
            self.nodes.get(option).is_some_and(|node| {
                node.attrs.contains_key("option") && !node.attrs.contains_key("hidden")
            })
        };
        self.nodes
            .values()
            .find(|node| node.children.contains(&id))
            .map(|select| select.children.iter().filter(shown).copied().collect())
            .unwrap_or_default()
    }

    // Report a field's new text, and remember it to tell its echo from a real change.
    fn edited(&mut self, id: Id) {
        let Some(edit) = self.edits.get(&id) else {
            return;
        };
        let kind = fields::input_type(self.removal.take(), edit.text.len());
        self.echoes.entry(id).or_default().record(&edit.text);
        println!(
            "event {}",
            json!({"surface":self.surface,"id":id,"kind":"input","value":edit.text,"inputType":kind,
                "start":utf16_start(edit),"end":utf16_end(edit)})
        );
    }
    // A handler can outlive its node by one patch, so look the node up again.
    fn activate(&self, id: Id) {
        let Some(node) = self.nodes.get(&id) else {
            return;
        };
        self.event(
            id,
            if node.attrs.contains_key("toggle") {
                "change"
            } else {
                "click"
            },
        );
    }

    // What a component asks of one of its parts: focus, select, reveal or blur it.
    // A part reached while the keyboard is driving keeps its ring, as :focus-visible does.
    fn control(&mut self, tx: &mut rune::Tx, op: &str, key: &str) {
        match op {
            "scroll" => tx.scroll_into_view(key),
            "blur" => tx.blur(),
            _ => {
                if op == "select"
                    && let Ok(node) = key.parse::<Id>()
                    && let Some(edit) = self.edits.get_mut(&node)
                {
                    edit.set_selection(0, edit.text.len())
                }
                tx.focus(key, tx.focus_visible());
            }
        }
    }

    // A key as the DOM reports it: to the focused part, or to the document (0)
    // when nothing in the tree took it. The host runs handlers, then defaults.
    fn key(&self, id: Id, name: &str, mods: rune::Mods) {
        let mut event = json!({"surface":self.surface,"id":id,"kind":"keydown","value":name,"shift":mods.shift,"meta":mods.cmd,"alt":mods.alt,"ctrl":mods.ctrl});
        #[cfg(test)]
        self.values
            .borrow_mut()
            .push(format!("keydown {id} {name}"));
        if let Some(rect) = self.anchors.get(&id) {
            event["rect"] = json!(rect.get())
        }
        println!("event {event}");
    }

    fn event_value(&self, id: Id, kind: &str, value: &str) {
        #[cfg(test)]
        self.values
            .borrow_mut()
            .push(format!("{kind} {id} {value}"));
        println!(
            "event {}",
            json!({"surface":self.surface,"id":id,"kind":kind,"value":value})
        );
    }
    fn event(&self, id: Id, kind: &str) {
        let rect = self.anchors.get(&id).map(Live::get);
        let mut event = json!({"surface":self.surface,"id":id,"kind":kind});
        if kind == "mouseenter" {
            event["x"] = json!(self.pointer[0]);
            event["y"] = json!(self.pointer[1]);
        }
        if let Some(rect) = rect {
            event["rect"] = json!(rect)
        }
        #[cfg(test)]
        self.sent.borrow_mut().push(format!("{kind} {id}"));
        println!("event {event}");
    }

    // Effect can patch a title, favicon or close button without patching
    // its row. Inspect only mounted descendants, never the entire tab list.
    fn row_version(&self, id: Id) -> usize {
        let item = &self.nodes[&id];
        item.children.iter().fold(item.version, |latest, &child| {
            latest.max(self.row_version(child))
        })
    }

    fn element(&self, id: Id, env: DrawEnv) -> El {
        let item = &self.nodes[&id];
        let attr = |k: &str| item.attrs.get(k).map(String::as_str);
        let class = item.tokens("class");
        let handles = item.tokens("events");
        let number = |k: &str| attr(k).and_then(|v| v.parse::<f32>().ok());
        let ink = |k: &str| {
            attr(k).map(|name| self.palette.get(name).map(String::as_str).unwrap_or(name))
        };
        let color = |k: &str| attr(k).and_then(|value| self.tint(value));
        // The grain over the theme, where this part draws it.
        let film = item.film(env.grain_scale);
        // Text and glyphs with no colour of their own take the theme's ink, never a fixed grey.
        let ink_text = || {
            self.palette
                .get("ink-text")
                .map_or("#222222", String::as_str)
        };
        let target = if self.dragging && item.drop_value().is_some() {
            let bounds = self
                .anchors
                .get(&id)
                .cloned()
                .unwrap_or_else(|| Live::new([0.; 4]));
            self.targets.borrow_mut().push((id, bounds.clone()));
            Some(bounds)
        } else {
            None
        };
        if class("intro")
            && let Some(scene) = &self.intro
        {
            return scene.view(self, item, env);
        }
        if class("spark") {
            return motion::burst(
                color("color").unwrap_or(rune::Color::BLACK),
                env.reduced_motion,
            )
            .key(id.to_string());
        }
        // Set when the part is drawn as a plain box, with no content of its own.
        let boxed = std::cell::Cell::new(false);
        // Set when the part is a text field: a box round an editor that has the padding.
        let fielded = std::cell::Cell::new(false);
        let children = || {
            // A DOM press lands on what is drawn on top, never on a sibling beneath. Rune looks
            // for a handler under the pointer instead, so a sheet with none of its own let the
            // backdrop behind it hear the press and close. What covers a backdrop takes it.
            let covered = std::cell::Cell::new(false);
            let (seen, size) = (std::cell::Cell::new(0), a11y::set_size(item, &self.nodes));
            item.children
                .iter()
                .filter(|n| {
                    let child = &self.nodes[n];
                    !(item.attrs.contains_key("layer") && attr("hidden").is_some())
                        // A paragraph set as one text (`words`) is its children, links and all.
                        && !item.attrs.contains_key("words")
                        && (!child.attrs.contains_key("hidden")
                            || child.attrs.contains_key("layer")
                            || (self.sidebar_left.is_some() && child.class("sidebar")))
                        && !self.swapped_out(child)
                })
                .map(move |&n| {
                    let node = &self.nodes[&n];
                    let child = a11y::placed(self.element(n, env), item, node, &seen, size);
                    let child = self.among(child, node, id);
                    let child = self.piled(child, item, n);
                    let over = covered.replace(covered.get() || fields::backdrop(node));
                    if over && !fields::pressable(node) {
                        child
                            .on_press_tx(|_: &mut Tree, tx| tx.live_only())
                            .on_secondary_press(|_: &mut Tree, _, tx| tx.live_only())
                    } else {
                        child
                    }
                })
        };
        let picture = self
            .pictures
            .get(&id)
            .filter(|image| image.error().is_none());
        let scrolls = class("tab-scroll") || attr("scroll").is_some();
        let end_room = std::cell::Cell::new(false);
        let mut el = if let Some(image) = picture {
            images::element(item, image)
        } else if let Some(initial) = attr("monogram") {
            col().child(
                text(initial.to_owned())
                    .font(TextStyle::new(10., 700.))
                    .color(color("color").unwrap_or(rune::Color::WHITE)),
            )
        } else if attr("rich").is_some() {
            fields::breaks(item, paint::paragraph(self, item))
                .shrink()
                .color(
                    color("color")
                        .or_else(|| hex(ink_text()))
                        .unwrap_or(rune::Color::BLACK),
                )
                .font(paint::font(item))
        } else if let Some(value) = &item.text {
            let label = text(fields::collapsed(value, attr("pre")).into_owned());
            let label = if attr("wrap").is_some() {
                fields::breaks(item, label.wrap())
            } else if let Some(fade) = number("fade") {
                label.truncate_fade_width(fade / number("size").unwrap_or(13.))
            } else {
                label.truncate()
            };
            let label = if attr("centerText").is_some() {
                label.align(rune::Align::Center)
            } else {
                label
            };
            let label = item.text_layout(label);
            label
                .shrink()
                .color(
                    color("color")
                        .or_else(|| hex(ink_text()))
                        .unwrap_or(rune::Color::BLACK),
                )
                .font(paint::font(item))
        } else if let Some(edit) = self.edits.get(&id) {
            fielded.set(true);
            self.field(id, item, edit)
        } else if let Some(svg) = attr("glyph")
            && let Some(cache) = &self.images
        {
            let line = ink("line");
            let rest = ink("color").unwrap_or_else(ink_text);
            let width = number("width").unwrap_or(16.);
            let drawn = self.glyph(cache, svg, width, rest, line);
            // `:hover { color }` reaches a glyph as its other ink, shown while its group is hovered.
            let inked = match ink("hoverColor").filter(|over| *over != rest) {
                Some(over) => shell::crossfade(&drawn, &self.glyph(cache, svg, width, over, line)),
                None => col().pixels(&drawn),
            };
            // `hoverTurn`: it leans so many degrees while the pointer is on the `leans` part it
            // is in (`a:hover b { rotate; transition }`). An inner layer leans, so a turn the
            // part itself takes (`reload`) goes round on top of it.
            match number("hoverTurn").filter(|_| !env.reduced_motion) {
                Some(turn) => col().child(motion::lean(inked, self.leans(id).then_some(turn))),
                None => inked,
            }
        } else if attr("line").is_some() {
            self.line(item, env)
        } else if let Some(image) = &item.gradient
            && (class("ob-window") || class("ob-swatch"))
        {
            col().pixels(image.at(1.))
        } else if attr("select").is_some() {
            self.select(id, item, env)
        } else if class("profile-track")
            && !env.reduced_motion
            && let Some(span) = number("span")
        {
            self.sliding_track(item, env, span)
        } else if attr("virtual").is_some() && item.children.len() > 40 {
            col()
                .w_full()
                .growth(GrowthSpec::default())
                // The list's own gap parts the rows: a row's margin is left out of its measure.
                .gap(number("gap").unwrap_or_default())
                .virtual_rows(
                    item.children.len(),
                    36.,
                    move |tree: &Tree, i| tree.nodes[&id].children[i].to_string().into(),
                    move |tree: &Tree, i| {
                        let row = tree.nodes[&id].children[i];
                        let build = || tree.element(row, env);
                        // Drag targets are collected during the build and text edits
                        // can update locally before the next Effect patch arrives.
                        if tree.dragging || !tree.edits.is_empty() {
                            build()
                        } else {
                            let version = (
                                tree.row_version(row),
                                tree.ink_version,
                                env.reduced_motion,
                                tree.address_hover,
                                tree.holds_pointer(row),
                            );
                            rune::memo(row.to_string(), version, build)
                        }
                    },
                )
                .virtual_rows_version(item.version)
        } else {
            boxed.set(true);
            let mut wrap = if attr("axis") == Some("row") {
                row()
            } else {
                col()
            };
            if let Some(n) = number("columns") {
                wrap = wrap.equal_columns(n as usize)
            } else if attr("columns") == Some("each") {
                // One column for each child, all as wide (`flex: 1 1 0` on every one).
                wrap = wrap.equal_columns(item.children.len().max(1))
            }
            if scrolls {
                wrap = wrap
                    .scroll(ScrollSpec {
                        stick_bottom: false,
                    })
                    .min_h(0.);
                // CSS `scroll-padding`: the room a row scrolled into view keeps from the edge.
                if let Some(margin) = number("scrollMargin") {
                    wrap = wrap.scroll_margin(margin)
                }
            }
            // `grainTile`: the side of one noise tile in points (`background-size`), 180 unless
            // the part says. A surface holds four, and enough of them cover what the window's do.
            let side = number("grainTile").map_or(TILE, |tile| tile * 2.);
            let tiled = |name: &'static str, noise: Option<Pixels>, opacity: f32| {
                let fit = |count: usize| (count as f32 * TILE / side).ceil() as usize;
                let (columns, rows) = (fit(env.tiles.0), fit(env.tiles.1));
                noise.into_iter().flat_map(move |noise| {
                    (0..rows * columns).map(move |i| {
                        let (x, y) = (i % columns, i / columns);
                        col()
                            .key(format!("{name}-{x}-{y}"))
                            .absolute(x as f32 * side, y as f32 * side)
                            .w(side)
                            .h(side)
                            .pixels(&noise)
                            .opacity(opacity)
                            .a11y_hidden()
                    })
                })
            };
            let veil = tiled(
                "grain",
                film.map(|film| film.tile()),
                film.map_or(0., |film| film.layer()),
            );
            if let Some(image) = item.wash(env.grain_scale) {
                // `backdrop` under 1: the theme washed over what is behind the part, then its
                // grain, both cut to the part's own box. The web keeps such a part apart from
                // what is behind it (`isolation: isolate`), so its noise is overlaid on the wash
                // only as far as the wash covers and laid as it is over the rest: here the noise
                // itself over what is behind, then the theme under its film, faded as one.
                let pinned = || col().pin(Some(0.), Some(0.), Some(0.), Some(0.));
                let specks = tiled(
                    "speck",
                    film.map(|_| backdrop::specks()),
                    film.map_or(0., |film| film.opacity()),
                );
                let theme = pinned()
                    .clip_rounded(0.)
                    .child(pinned().pixels(image))
                    .children(veil)
                    .layer_opacity(item.strength().unwrap_or(1.));
                wrap = wrap.child(
                    pinned()
                        .key("wash")
                        .clip_rounded(0.)
                        .inert()
                        .a11y_hidden()
                        .children(specks)
                        .child(theme),
                );
            } else {
                wrap = wrap.children(veil);
            }
            let gap = number("gap").unwrap_or_default();
            wrap = wrap.children(children()).gap(gap);
            // CSS scrolls a viewport's bottom padding into view after its last child. Rune's
            // viewport ends at that child, so the room follows it as a child of its own.
            if let Some(room) = number("padding-bottom").filter(|_| scrolls) {
                end_room.set(true);
                wrap = wrap.child(
                    col()
                        .key("scroll-end")
                        .h(room)
                        .mt(-gap)
                        .inert()
                        .a11y_hidden(),
                );
            }
            wrap
        };
        // A field's editor keeps the part's key, for focus and for a reader: its box has its own.
        let fielded = fielded.get();
        if !fielded {
            el = el.key(id.to_string());
        }
        if let Some(bounds) = target.as_ref().or_else(|| self.anchors.get(&id)) {
            el = el.drawn_rect_into(bounds);
        }
        if let Some(image) = &item.gradient {
            if !class("ob-window") && !class("ob-swatch") && item.wash(1.).is_none() {
                el = el.pixels(image.at(env.grain_scale))
            }
        } else if let Some(fill) = color("fill")
            && !(picture.is_some() && class("favicon"))
        {
            // Under grain a flat colour is drawn as the theme's picture is.
            let fill = film.map_or(fill, |film| film.beneath(fill));
            // The popover surface runs from one colour at the top to another at the bottom. A
            // gradient is painted over the fill, so a translucent surface takes it alone.
            el = match color("fillEnd") {
                Some(end) => el.gradient(fill, end),
                None => el.fill(fill),
            };
        }
        if class("te-pad")
            && let Some((_, pad)) = &self.pad
        {
            el = el.pixels(pad)
        }
        el = item.with_motion(el, env.reduced_motion);
        if attr("clip").is_some() {
            // Children are cut to the part's own corners, so a picture never pokes past them.
            // With none it is cut square, as `overflow: hidden` cuts a box.
            el = el.clip_rounded(item.corner().map_or(0., |corner| corner.radius));
        }
        if attr("spinner").is_some() {
            let ink = color("color").unwrap_or(rune::Color::BLACK);
            // As large as its part, where the rule sizes that (`.live-folder-spinner` is 12). A
            // ring at `spinnerTrack` of the ink, and the arc CSS draws with `border-top-color`.
            let side = number("width").unwrap_or(14.);
            let ring = || col().w(side).h(side).radius(side / 2.);
            let mut spinner = ring()
                .border(1.5, ink.alpha(number("spinnerTrack").unwrap_or(0.25)))
                .child(ring().absolute(0., 0.).border_sides([1.5, 0., 0., 0.], ink));
            if !env.reduced_motion {
                spinner = spinner.looping(rune::LoopSpec::rotation(0.8));
            }
            el = el.child(spinner);
        }
        if let Some(caption) = attr("caption").filter(|c| !c.is_empty()) {
            el = el.child(
                text(caption.to_owned())
                    .truncate()
                    .shrink()
                    .color(color("color").unwrap_or(rune::Color::BLACK))
                    .font(TextStyle::new(
                        number("size").unwrap_or(12.),
                        number("weight").unwrap_or(500.),
                    )),
            );
        }
        let token = |name: &str| {
            self.palette
                .get(name)
                .and_then(|v| hex(v))
                .unwrap_or(rune::Color::BLACK)
        };
        if let Some(progress) = number("progress") {
            let waiting = attr("waiting").is_some();
            let mut fill = col()
                .key("progress-fill")
                .a11y_hidden()
                .w_frac(if waiting {
                    0.4
                } else {
                    (progress / 100.).clamp(0., 1.)
                })
                .h_full()
                .radius(3.)
                .fill(token("ink-accent"));
            if waiting && !env.reduced_motion {
                fill = fill.looping(rune::LoopSpec::slide(1.25, [-1., 0.], [2.5, 0.]));
            } else if !env.reduced_motion {
                fill = fill.animate_layout().motion(motion::PROGRESS);
            }
            el = el
                .role("progressbar")
                .label(attr("label").unwrap_or_default())
                .clip_rounded(3.)
                .child(fill);
        }
        if let Some(mode) = attr("switch") {
            // A mod's switch spaces its own label and track, with one gap between them.
            if attr("widgetButton").is_none() {
                el = el.child(col().grow(1.));
            }
            el = el.child(item.switch_track(self, mode == "on"));
        }
        if let Some(w) = number("width") {
            el = el.w(w)
        }
        if let Some(h) = number("height") {
            el = el.h(h)
        }
        if attr("width") == Some("100%") {
            el = el.w_full()
        }
        if attr("height") == Some("100%") {
            el = el.h_full()
        }
        if attr("absolute").is_some() {
            el = el.absolute(number("left").unwrap_or(0.), number("top").unwrap_or(0.))
        }
        if let Some(h) = number("maxHeight") {
            el = el.max_h(h)
        }
        if let Some(h) = number("minHeight") {
            el = el.min_h(h)
        }
        if let Some(w) = number("maxWidth") {
            el = el.max_w(w)
        }
        if item.tag == "root" || class("app") {
            el = el.w_full().h_full()
        }
        if let Some(g) = number("grow") {
            el = el.grow(g);
            // `rigid`: it takes the room left over and is never smaller than what is in it
            // (`flex: 1 0 auto`), where a grown part otherwise gives way (`flex: 1`).
            if attr("rigid").is_none() {
                el = el.min_w(0.).min_h(0.)
            }
        }
        if let Some(w) = number("minWidth") {
            el = el.min_w(w)
        }
        if attr("shrink").is_some()
            || class("tab-title")
            || class("profile-header-name")
            || class("pinned-folder-name")
            || class("media-text")
        {
            el = el.shrink().min_w(0.)
        }
        if class("top-bar") || class("sidebar-edge") || class("unified-bar") {
            let left = match self.sidebar_left {
                Some(x) if class("top-bar") => Some(x),
                Some(x) if class("sidebar-edge") => Some(x - 6.),
                _ => number("left"),
            };
            el = el.pin(left, number("top"), number("right"), None);
        }
        if let Some(opacity) = number("opacity") {
            // `hoverOpacity`: what it is drawn at while the pointer is on the hover group it
            // is in (`a:hover b { opacity }`).
            el = match number("hoverOpacity") {
                Some(over) => el.group_opacity(opacity, over),
                None => el.opacity(opacity),
            }
        }
        // CSS `filter: blur()`, by its standard deviation in points.
        if let Some(sigma) = number("blur") {
            el = el.blur(sigma)
        }
        // One rule for every part: a squircle as the web draws it, a circle or a pill round.
        if let Some(corner) = item.corner() {
            el = corner.on(el);
        }
        if let Some(radii) = attr("radii") {
            el = paint::corners(el, radii, item.round());
        }
        el = item.outlined(self, el);
        if let Some(token) = attr("shadow") {
            // `shadowScheme`: the palette's scheme a part on a page's colour casts its shadow in.
            let scheme = attr("shadowScheme").unwrap_or("scheme");
            let dark = self.palette.get(scheme).is_some_and(|s| s == "dark");
            el = self.elevate(el, token, dark);
        }
        // A part that is all shadow (the page's place) keeps its middle clear, as CSS does.
        if attr("fill").is_none() && item.gradient.is_none() && item.casts() {
            el = el.fill(paint::CLEAR);
        }
        if let Some(c) = color("ring") {
            el = paint::hairline(el, number("ringWidth").unwrap_or(0.5), c);
        }
        if let Some(c) = color("lip") {
            el = paint::lip(el, c);
        }
        if let (Some(at), Some(fill)) = (attr("arrow"), color("fill")) {
            el = paint::arrow(el, at, fill);
        }
        el = item.dressed(self, el, env.reduced_motion);
        el = self.pseudo(el, item, id, env.reduced_motion);
        el = item.carded(self, id, el, env);
        el = self.footed(el, item, env.reduced_motion);
        // The page sees no pointer while it carries a drag: nothing lights or gives under it
        // until the drag ends (`.sidebar.dragging .tab:hover`).
        let hover = color("hover").filter(|_| !self.dragging);
        if let Some(c) = hover {
            el = el.hover(c)
        }
        if let Some(c) = color("press").filter(|_| !self.dragging) {
            el = el.press(c)
        }
        if class("address") {
            // `.address:is(:hover, :focus-within)`: the keyboard inside it lights it as the pointer does.
            el = el.hover_group()
        } else if class("tab")
            || class("tab-scroll")
            || class("media-player")
            || class("tab-group-header")
            || class("split-part")
            || attr("hoverGroup").is_some()
        {
            el = pseudo::pointer_group(el, hover)
        }
        // CSS `z-index` among siblings: a key's label shows over the section under its row.
        if let Some(order) = number("order") {
            el = el.paint_order(order as i16)
        }
        // "width offset" of a ring while the keyboard is in the part, as `:focus` draws a field's.
        if let Some((width, offset)) = attr("focusRing").and_then(|ring| ring.split_once(' '))
            && let (Ok(width), Ok(offset)) = (width.parse(), offset.parse())
            && let Some(focus) = self.palette.get("focus").and_then(|v| hex(v))
        {
            el = el.focus_within_ring(width, offset, focus)
        }
        if let Some(label) = attr("hint") {
            el = el.child(motion::tip(self, label, number("height").unwrap_or(0.)))
        }
        if let Some(shown) = number("reveal") {
            el = self.revealed(el, id, shown)
        }
        // `-webkit-app-region`: a bar that moves the window, and a part of one that does not.
        el = match attr("drag") {
            Some("drag") => el.window_drag(),
            Some("none") => el.no_window_drag(),
            _ => el,
        };
        if !env.reduced_motion && attr("reload").is_some() {
            el = motion::turned(el, self.turning.contains(&id));
        }
        if attr("glyph").is_some() {
            el = el.a11y_hidden()
        }
        if let Some(title) = attr("title") {
            el = el.help(title)
        }
        if let Some(cursor) = fields::cursor(&class, class("te-dial") && self.dial.is_some()) {
            el = el.cursor(cursor)
        }
        if handles("pointerdown") && !class("te-pad") {
            el = el.press_on_down().on_press_tx(move |s: &mut Tree, tx| {
                s.event(id, "pointerdown");
                tx.live_only()
            })
        } else if item.tag == "button"
            || attr("option").is_some()
            || handles("click")
            || attr("toggle").is_some()
        {
            el = el
                .role(a11y::control(item))
                .disabled(attr("disabled").is_some())
                .label(attr("label").unwrap_or_default())
                .no_window_drag();
            if let Some(mode) = attr("switch") {
                el = el.checked(mode == "on");
            }
            if attr("disabled").is_none() {
                let focus_key = id.to_string();
                let listens = handles("keydown");
                let option = attr("option").is_some();
                let hold = attr("holdFocus").is_some();
                // A row that only listens for clicks is not a Tab stop in HTML either.
                let stop = fields::tab_stop(&item.tag, attr("tabindex"), attr("option").is_some());
                el = el
                    .focusable(stop.is_some())
                    .tab_index(stop.unwrap_or_default())
                    .on_press_tx(move |s: &mut Tree, tx| {
                        if s.suppress_click.take() != Some(id) {
                            s.activate(id)
                        }
                        // The web cancelled this press's `mousedown`, so the field kept the
                        // keyboard. A Tab stop here took it at the press: hand it back.
                        if hold
                            && !tx.focus_visible()
                            && let Some(field) = s.kept.filter(|field| s.edits.contains_key(field))
                        {
                            tx.focus(field.to_string(), false)
                        }
                        tx.live_only()
                    })
                    // Rune follows AppKit, where Return belongs to a default button. Report
                    // the key instead: the host presses an HTML button unless a handler took it.
                    .on_key(move |s: &mut Tree, e, tx| {
                        if tx.focused() != Some(focus_key.as_str()) {
                            return false;
                        }
                        if option
                            && e.mods == rune::Mods::default()
                            && matches!(e.key, Key::Up | Key::Down)
                        {
                            let shown = s.options(id);
                            // A closed select shows only its choice: an arrow opens the list.
                            if shown.len() < 2 {
                                s.activate(id)
                            } else if let Some(next) =
                                fields::neighbour(&shown, id, e.key == Key::Down)
                            {
                                tx.focus(next.to_string(), true)
                            }
                            return true;
                        }
                        let Some(name) = fields::control_key(e, listens) else {
                            return false;
                        };
                        s.key(id, name, e.mods);
                        tx.live_only();
                        true
                    });
                if !env.reduced_motion
                    && (class("favorite-select") || attr("widgetButton").is_some())
                {
                    el = el.press_scale(0.96)
                }
                if hold {
                    // Rune has no hook for a press going down, so note who has the keyboard
                    // while the pointer is on the way to it.
                    el = el.preserve_focus_on_press(true).on_pointer_move_local(
                        move |s: &mut Tree, _, tx| {
                            let focused = tx.focused().and_then(|key| key.parse::<Id>().ok());
                            if focused != Some(id) {
                                s.kept = focused.filter(|field| s.edits.contains_key(field));
                            }
                            tx.live_only()
                        },
                    )
                }
            }
        }
        // A part the component focuses without it being a control: a sheet, a step.
        if !(fields::pressable(item) || attr("range").is_some() || fielded)
            && let Some(order) = attr("tabindex").and_then(|v| v.parse::<i32>().ok())
        {
            el = el.focusable(true).tab_index(order);
        }
        if handles("dblclick") {
            el = el.on_double_press_tx(move |s: &mut Tree, tx| {
                s.event(id, "dblclick");
                tx.live_only()
            })
        }
        if handles("contextmenu") {
            el = el.on_secondary_press(move |s: &mut Tree, p, tx| {
                println!(
                    "event {}",
                    json!({"surface":s.surface,"id":id,"kind":"contextmenu","x":p.x,"y":p.y})
                );
                tx.live_only()
            })
        }
        if handles("mouseup") {
            el = el.on_middle_press(move |s: &mut Tree, tx| {
                s.event(id, "mouseup");
                tx.live_only()
            })
        }
        if class("address") {
            el = el.on_hover_change(|s: &mut Tree, over, tx| {
                s.address_hover = over;
                // The title and the path trade places at once. Only a part with a motion of
                // its own, the buttons gliding in, takes time.
                tx.animated();
                tx.motion(rune::Spring::NONE)
            })
        }
        // The menu moves under a stationary pointer as it springs into place.
        // Only actual movement takes the selection back from the keyboard.
        if class("new-menu-row") || class("bark-menu-row") {
            // A row that cannot be chosen takes no highlight: the row the pointer came from
            // stays the pointed one until it reports that the pointer left it.
            let idle = attr("disabled").is_some();
            el = el
                .on_pointer_move_local(move |s: &mut Tree, _, tx| {
                    if !idle && s.pointed_row != Some(id) {
                        s.pointed_row = Some(id);
                        s.event(id, "mouseenter");
                    }
                    tx.live_only();
                })
                .on_hover_change(move |s: &mut Tree, over, tx| {
                    if !over && s.pointed_row == Some(id) {
                        s.pointed_row = None;
                        s.event(id, "mouseleave");
                    }
                    tx.live_only();
                })
        } else if handles("mouseenter") || handles("mouseleave") {
            el = el.on_hover_change(move |s: &mut Tree, over, tx| {
                s.event(id, if over { "mouseenter" } else { "mouseleave" });
                tx.live_only()
            })
        }
        let minimum = number("min").unwrap_or(0.).clamp(0., 99.);
        let step = number("step").unwrap_or(5.).max(1.);
        if let Some(value) = number("range")
            && attr("disabled").is_some()
            && let Some(track) = item.slider_track(self, (value - minimum) / (100. - minimum))
        {
            // A disabled slider still shows where it is set.
            el = el.child(track);
        }
        if let Some(value) = number("range")
            && attr("disabled").is_none()
        {
            let percent = ((value - minimum) * 100. / (100. - minimum)).clamp(0., 100.);
            let ink = self
                .palette
                .get("ink-accent")
                .and_then(|v| hex(v))
                .unwrap_or(rune::Color::BLACK);
            let text = hex(ink_text()).unwrap_or(rune::Color::BLACK);
            let track = if let Some(scheme) = attr("dial") {
                cards::dial(
                    percent / 100.,
                    text,
                    scheme == "dark",
                    number("knobGrain").map(|opacity| opacity * env.grain_scale),
                )
            } else if let Some(width) = number("wave") {
                cards::wave(percent / 100., width, text)
            } else if let Some(track) = item.slider_track(self, percent / 100.) {
                track
            } else {
                row()
                    .h(5.)
                    .w_full()
                    .radius(3.)
                    .fill(ink.alpha(0.18))
                    .child(col().h(5.).grow(percent.max(0.01)).radius(3.).fill(ink))
                    .child(col().w(9.).h(9.).radius(4.5).mt(-2.).fill(ink))
                    .child(col().grow((100. - percent).max(0.01)))
            };
            el = el
                .label(attr("label").unwrap_or_default())
                // The arrow keys, and a reader's increment and decrement: a step each way.
                .range_value(f64::from(value), f64::from(minimum), 100.)
                .range_step(f64::from(step))
                .on_step(move |s: &mut Tree, steps, tx| {
                    let next = (value + steps as f32 * step).clamp(minimum, 100.);
                    s.event_value(id, "input", &next.to_string());
                    tx.live_only();
                })
                // Home and End: its ends, as a range input's.
                .on_step_limit(move |s: &mut Tree, end, tx| {
                    let next = if end { 100. } else { minimum };
                    if next != value {
                        s.event_value(id, "input", &next.to_string());
                    }
                    tx.live_only();
                })
                .child(track)
                .focusable(true);
            // The dial turns with the wheel. A slider leaves it to the page around it,
            // as a range input does: scrolling past one must not change it.
            if class("te-dial") {
                el = el.on_wheel(move |s: &mut Tree, w, tx| {
                    let now = std::time::Instant::now();
                    if let Some(next) = s.turn.wheel(value, w.dy, minimum, now) {
                        s.event_value(id, "input", &next.to_string());
                    }
                    tx.live_only();
                    true
                });
            }
        }
        if class("profile-viewport") || class("tab-scroll") {
            el = el.on_wheel(move |_: &mut Tree, w, tx| {
                tx.live_only();
                if w.dx.abs() <= w.dy.abs() {
                    return false;
                }
                println!(
                    "event {}",
                    json!({"id":id,"kind":"swipe","x":-w.dx,"y":-w.dy})
                );
                true
            });
        }
        if class("split-divider")
            && let Some(panes) = attr("panes").and_then(|v| v.parse::<Id>().ok())
        {
            el = el.cursor(Cursor::ResizeColumn).no_window_drag().on_drag(
                move |tree: &mut Tree, d, tx| {
                    let kind = match d.phase {
                        Phase::Down => "splitStart",
                        Phase::Move => "split",
                        Phase::Up => "splitEnd",
                    };
                    if let Some(bounds) = tree.anchors.get(&panes) {
                        println!(
                            "event {}",
                            json!({"id":id,"kind":kind,"x":d.dx,"width":bounds.get()[2]})
                        )
                    }
                    tx.live_only()
                },
            )
        } else if (attr("range").is_some() && attr("disabled").is_none()) || class("te-pad") {
            let pad = class("te-pad");
            let dial = class("te-dial");
            let initial = number("range").unwrap_or_default();
            let wave = attr("wave").is_some();
            let thumb = item.slider_thumb();
            el = el.on_drag(move |s: &mut Tree, d, tx| {
                let [x, y] = d.window_point();
                // A patch can drop the part while it is held: the rest of the drag is nobody's.
                let Some(anchor) = s.anchors.get(&id) else {
                    if dial {
                        s.dial = None
                    }
                    return;
                };
                let [left, top, w, h] = anchor.get();
                // The wave's handle is a pill whose middle marks the value, as a range input's is.
                let a = if wave {
                    cards::wave_value(x - left, w)
                } else {
                    widget::slider_share(x - left, w, thumb)
                };
                let b = ((y - top) / h.max(1.)).clamp(0., 1.);
                if dial {
                    let dx = x - left - w / 2.;
                    let dy = y - top - h / 2.;
                    let angle = (dx.hypot(dy) >= 6.).then(|| dy.atan2(dx).to_degrees());
                    match d.phase {
                        Phase::Down => s.dial = Some((initial, angle)),
                        Phase::Move => {
                            if let Some((mut value, last)) = s.dial
                                && let Some(next) = angle
                            {
                                if let Some(prev) = last {
                                    let delta = (next - prev + 540.) % 360. - 180.;
                                    value = (value + 100. * delta / 270.).clamp(0., 100.);
                                    s.event_value(id, "input", &value.to_string());
                                }
                                s.dial = Some((value, angle));
                            }
                        }
                        Phase::Up => s.dial = None,
                    }
                } else if pad {
                    let kind = match d.phase {
                        Phase::Down => "padStart",
                        Phase::Move => "padMove",
                        Phase::Up => "padEnd",
                    };
                    println!(
                        "event {}",
                        json!({"surface":s.surface,"id":id,"kind":kind,"x":a,"y":b})
                    );
                } else {
                    let value = minimum + (((100. - minimum) * a) / step).round() * step;
                    s.event_value(id, "input", &value.min(100.).to_string())
                }
                tx.live_only()
            })
        } else if class("sidebar-edge") {
            el = el.cursor(Cursor::ResizeColumn).no_window_drag().on_drag(
                move |_: &mut Tree, d, tx| {
                    let kind = match d.phase {
                        Phase::Down => "resizeStart",
                        Phase::Move => "resize",
                        Phase::Up => "resizeEnd",
                    };
                    println!("event {}", json!({"id":id,"kind":kind,"x":d.dx}));
                    tx.live_only()
                },
            )
        } else if let Some(source) = attr("dragSource")
            .and_then(|id| id.parse().ok())
            .or_else(|| handles("dragstart").then_some(id))
        {
            // Rune captures the innermost press target. Forward a real drag to the row
            // that owns it, keeping short movements as clicks on its button.
            el = el.on_drag(move |s: &mut Tree, d, tx| match d.phase {
                Phase::Down => {
                    s.suppress_click = None;
                    tx.live_only()
                }
                Phase::Move if !s.dragging && d.dx.hypot(d.dy) < 4. => tx.live_only(),
                Phase::Move => {
                    if !s.dragging {
                        s.dragging = true;
                        s.event(source, "dragstart");
                        tx.instant()
                    } else {
                        s.drop_at("dragover", d.window_point());
                        tx.live_only()
                    }
                }
                Phase::Up if s.dragging => {
                    s.suppress_click = Some(id);
                    if !d.cancelled() {
                        s.drop_at("drop", d.window_point())
                    }
                    s.dragging = false;
                    s.event(source, "dragend");
                    tx.instant()
                }
                Phase::Up => tx.live_only(),
            })
        }
        el = match attr("align") {
            Some("center") => el.items_center(),
            Some("flex-start") => el.items_start(),
            Some("end") => el.items_end(),
            _ => el.items_stretch(),
        };
        el = match attr("justify") {
            Some("center") => el.justify_center(),
            Some("between") => el.justify_between(),
            Some("end") => el.justify_end(),
            _ => el,
        };
        if let Some(left) = self.sidebar_left
            && class("sidebar")
        {
            el = el
                .absolute(left - number("width").unwrap_or(left), 0.)
                .h_full();
        }
        // A field's padding is its editor's (`fields.rs`), so a press there lands in the text.
        let pad = |key: &str| number(key).filter(|_| !fielded);
        if let Some(left) = self.sidebar_left
            && class("content")
        {
            el = el.pl(left)
        } else if let Some(x) = pad("padding-left") {
            el = el.pl(x)
        }
        if let Some(x) = pad("padding-right") {
            el = el.pr(x)
        }
        if let Some(x) = pad("padding-top") {
            el = el.pt(x)
        }
        if let Some(x) = pad("padding-bottom").filter(|_| !end_room.get()) {
            el = el.pb(x)
        }
        if let Some(x) = number("margin-left") {
            el = el.ml(x)
        }
        if let Some(x) = number("margin-right") {
            el = el.mr(x)
        }
        if let Some(x) = number("margin-top") {
            el = el.mt(x)
        }
        if let Some(x) = number("margin-bottom") {
            el = el.mb(x)
        }
        if attr("inert").is_some() {
            el = el.inert().a11y_hidden();
        }
        let control = !(handles("pointerdown") && !class("te-pad")) && fields::pressable(item);
        let painted = item.gradient.is_some() || class("te-pad");
        let kind = a11y::Kind {
            plain: boxed.get() && !control,
            container: control || painted,
            field: self.edits.contains_key(&id),
            spoken: self.surface != 0,
        };
        // A select says what its chosen option does, or its list once open (`select.rs`).
        if attr("select").is_none() && !fielded {
            el = a11y::describe(el, item, kind);
        }
        el = shell::decorate(el, item, self, env);
        if let Some(scene) = &self.intro {
            el = scene.dress(item, el, env.reduced_motion)
        }
        // `scrollBar`: the system's scroll bar over the viewport's edge, in the part's ink, as
        // a page's own `overflow: auto` shows one. Last: its area takes the part's place.
        if scrolls && attr("scrollBar").is_some() {
            use rune_kit::{ScrollBar, ScrollBarStyle};
            let ink = color("color")
                .or_else(|| hex(ink_text()))
                .unwrap_or(rune::Color::BLACK);
            let dark = self
                .palette
                .get("scheme")
                .is_some_and(|scheme| scheme == "dark");
            el = el.scroll_bar_styled(
                ScrollBarStyle::neutral(dark)
                    .thumb(ink.alpha(0.3))
                    .thumb_hover(ink.alpha(0.5)),
            );
        }
        el
    }
}

impl Item {
    // Resolve each attribute once for the many presence and event checks in
    // element(). Most nodes have one class, which needs no tokenization.
    fn tokens(&self, key: &'static str) -> impl Fn(&str) -> bool + '_ {
        let value = self.attrs.get(key).map_or("", String::as_str);
        move |name| {
            value == name
                || (value.len() > name.len()
                    && value.split_ascii_whitespace().any(|token| token == name))
        }
    }
    fn class(&self, c: &str) -> bool {
        self.tokens("class")(c)
    }
    // How strongly the part shows its theme: a part's `backdrop`, or the window's own opacity
    // (`windowOpacity`, Settings ▸ Appearance), under which the desktop shows through the
    // window's clear Metal layer.
    fn strength(&self) -> Option<f32> {
        let named = |key: &str| self.attrs.get(key)?.parse::<f32>().ok();
        named("backdrop").or_else(|| named("windowOpacity").filter(|_| self.class("app")))
    }
    // The theme's picture when the part shows it as a wash (its `strength` under 1) over what
    // is behind it, and not as its own opaque fill.
    fn wash(&self, grain_scale: f32) -> Option<&Pixels> {
        let strength = self.strength()?;
        let picture = self.gradient.as_ref().filter(|_| strength < 1.)?;
        Some(picture.at(grain_scale))
    }
}

// A DOM keydown bubbles to the document whatever has focus. Report the keys nothing
// in the tree took and leave them unconsumed, so Rune still scrolls and moves focus.
fn unhandled_key(tree: &mut Tree, e: &rune::KeyEvent, _: &mut rune::Tx) -> bool {
    if let Some(name) = fields::document_key(e) {
        #[cfg(not(target_os = "macos"))]
        if bark_desktop::shortcut(name, e.mods.ctrl, e.mods.shift, e.mods.alt) {
            return true;
        }
        tree.key(0, name, e.mods);
    }
    false
}

fn view(tree: &Tree, cx: &mut Cx<Tree>) -> El {
    // The field with the keyboard as its model says now: `focused` is set once a frame is
    // drawn, a frame too late for the caret this view draws.
    let caret = tree
        .edits
        .iter()
        .filter(|(_, edit)| edit.focused)
        .find_map(|(&id, _)| Some((id, cx.caret(&id.to_string())?)));
    if let Some((_, line)) = caret {
        tree.caret.set(line);
    }
    tree.caret_of.set(fields::Caret {
        field: caret.map(|(id, _)| id),
        scale: cx.env().scale,
    });
    tree.targets.borrow_mut().clear();
    tree.floats.borrow_mut().clear();
    if let Some(root) = tree.nodes.get(&0) {
        if let Some(color) = root
            .children
            .first()
            .and_then(|id| tree.nodes[id].attrs.get("focus"))
            .and_then(|s| hex(s))
        {
            cx.focus_ring(2., -2., color)
        }
        let tiles = if tree.palette.get("grain").is_some_and(|v| v != "0") {
            cx.layout_with("0", |[_, _, w, h]| {
                ((w / TILE).ceil() as usize, (h / TILE).ceil() as usize)
            })
            .unwrap_or((4, 3))
        } else {
            (0, 0)
        };
        let root = tree.element(
            0,
            DrawEnv {
                tiles,
                grain_scale: if cx.env().scale < 1.5 { 0.5 } else { 1. },
                reduced_motion: cx.is_reduced_motion(),
            },
        );
        // After everything else, so a float draws over the window and takes its presses first.
        root.children(tree.floats.borrow_mut().drain(..))
    } else {
        col()
    }
}

fn main() {
    // Chromium runs its helper processes from this executable (`bark_chromium::child`).
    #[cfg(feature = "chromium")]
    if let Some(code) = bark_chromium::child() {
        std::process::exit(code);
    }
    // `--ask <message>`: an alert that blocks its asker until it is answered (`askNow` in
    // `rune/Desktop.ts`), shown by a process of its own. It prints the button pressed.
    #[cfg(target_os = "macos")]
    if std::env::args().nth(1).as_deref() == Some("--ask") {
        let message = CString::new(std::env::args().nth(2).unwrap_or_default()).unwrap_or_default();
        // SAFETY: Swift reads the string synchronously, on this, the main thread.
        println!("{}", unsafe { bark_ask_now(message.as_ptr()) });
        return;
    }
    // Rune ends the process without unwinding (`fast_exit`): Chromium closes its pages and shuts down
    // last, when it was started.
    #[cfg(feature = "chromium")]
    rune::fast_exit(bark_chromium::shutdown);
    if std::env::args()
        .nth(1)
        .is_some_and(|s| !s.starts_with("--"))
    {
        // Generate the shared noise and both immutable colour wheels while
        // Metal starts up, never during a live switch between theme modes.
        std::thread::spawn(|| {
            backdrop::grain();
            backdrop::color_pad(false);
            backdrop::color_pad(true);
        });
        #[cfg(target_os = "macos")]
        rune::embed::prewarm();
        // Before the app runs, so the link or web page that launched Bark reaches the browser.
        // SAFETY: it only registers an observer, on the main thread, before AppKit starts.
        #[cfg(target_os = "macos")]
        unsafe {
            bark_listen_links()
        };
    }
    // Before any text is laid out: the parts whose rule sets `text-wrap: pretty` break as
    // Chromium breaks them, and the rest opt out (`fields::breaks`).
    rune::text::set_pretty_wrap(true);
    let mut spec = AppSpec::new("Bark", (1440., 900.), Tree::default, view);
    spec.families = FAMILIES;
    spec.on_key = Some(unhandled_key);
    spec.setup = Some(|tree, wake| {
        tree.images = Some(ImageCache::new(wake));
        tree.grain = Some(backdrop::grain());
        if std::env::args().nth(1).as_deref() == Some("--fixture") {
            let mut gradients = Gradients::default();
            let mut at = None;
            for line in io::stdin().lock().lines().map_while(Result::ok) {
                // `at <seconds>` schedules the patches after it on the virtual clock.
                if let Some(seconds) = line.strip_prefix("at ") {
                    at = seconds.trim().parse::<f64>().ok();
                    continue;
                }
                let patch = gradients.decode(&line).expect("fixture patch");
                match at {
                    Some(at) => tree.replay.push_back((at, patch)),
                    None => tree.apply(patch),
                }
            }
            if let Some(scene) = &mut tree.intro {
                // `--intro-at` is the time since the build began. A phase that began later,
                // after a skip, says how far in it is with `--intro-phase-at`.
                let seconds = |name: &str| {
                    std::env::args()
                        .skip_while(|a| a != name)
                        .nth(1)
                        .and_then(|v| v.parse::<f32>().ok())
                };
                let build = seconds("--intro-at").unwrap_or(4.);
                scene.sample_at(build, seconds("--intro-phase-at").unwrap_or(build));
                scene.reduced = std::env::args().any(|a| a == "--reduced-motion");
            }
        }
    });
    spec.poll = Some(motion::poll);
    let args = std::env::args().skip(1);
    let stream = std::env::args().nth(1).as_deref() == Some("--stream");
    let args = if stream || std::env::args().nth(1).as_deref() == Some("--fixture") {
        args.skip(1).collect()
    } else {
        Vec::new()
    };
    let app = App::new(spec)
        .args(args)
        // A clear window, so a theme drawn under full strength (`windowOpacity`) lets the
        // desktop through, blurred by the vibrancy `Window.swift` puts behind Rune's layer.
        .window_options(WindowOptions {
            transparent: cfg!(target_os = "macos"),
            ..WindowOptions::default()
        })
        .font_smoothing(SMOOTHING)
        .compositor(metal::Metal::default())
        .chrome(Chrome {
            full_size_content: cfg!(target_os = "macos"),
            traffic_lights: Some((18., 18.)),
            drag_regions: true,
            ..Chrome::DEFAULT
        });
    #[cfg(not(target_os = "macos"))]
    let app = app
        .keep_running()
        .on_focus(|_, active, _| {
            if active {
                desktop::activate_main()
            }
        })
        .on_close(|_, _| {
            // The browser drains writes and checks outstanding downloads before sending terminate.
            println!("quit");
        });
    let handle = app.handle();
    let bench = std::env::args().nth(1).as_deref() == Some("--bench");
    let mut drawn = 0;
    let timings = std::rc::Rc::new(std::cell::Cell::new((0., 0., 0.)));
    let replay = std::env::var_os("BARK_RUNE_REPLAY").is_some();
    // A real-time headless run has no NSWindow or on_frame_drawn hook. Stamp each
    // submission with the last input applied on Rune's own thread.
    let revision = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let app = if stream {
        let handle = handle.clone();
        let latest = revision.clone();
        app.on_ready(move |_| {
            let handle = handle.clone();
            let latest = latest.clone();
            std::thread::spawn(move || {
                let mut gradients = Gradients::default();
                let intro_at = std::env::args()
                    .skip_while(|a| a != "--intro-at")
                    .nth(1)
                    .and_then(|v| v.parse::<f32>().ok());
                for line in io::stdin().lock().lines().map_while(Result::ok) {
                    // A headless document has no AppKit view to carry its requests.
                    if let Some((op, key)) = line
                        .strip_prefix("control ")
                        .and_then(|request| request.split_once(' '))
                    {
                        let (op, key) = (op.to_owned(), key.to_owned());
                        handle.update(move |tree, tx| tree.control(tx, &op, &key));
                        continue;
                    }
                    // A line that is not a patch is left out, as the window's own loop does.
                    let Ok(patch) = gradients.decode(&line) else {
                        eprintln!("Invalid Rune stream patch");
                        continue;
                    };
                    let latest = latest.clone();
                    handle.update(move |tree, tx| {
                        tree.receive(patch);
                        // No display link advances the intro here: `--intro-at` shows each
                        // patch that long into the build, so a script meets its steps settled.
                        if let (Some(scene), Some(at)) = (&mut tree.intro, intro_at) {
                            scene.sample_at(at, at);
                        }
                        tree.follow_focus(tx);
                        latest.store(tree.revision, std::sync::atomic::Ordering::Relaxed);
                    });
                }
            });
        })
    } else {
        app
    };
    let mut previous = None;
    let app = if bench || replay || stream {
        let timings = timings.clone();
        app.on_frame_encoded(move |frame| {
            if let (Some(update), Some(encode)) = (frame.update_ms(), frame.encode_ms()) {
                timings.set((update, encode, frame.refresh_hz().unwrap_or_default()));
                if replay || stream {
                    let now = frame.at();
                    let gap = previous
                        .replace(now)
                        .map_or(0., |last| now.duration_since(last).as_secs_f64() * 1000.);
                    println!(
                        "frame {update} {encode} {gap} {}",
                        revision.load(std::sync::atomic::Ordering::Relaxed)
                    );
                }
            }
        })
    } else {
        app
    };
    app.on_frame_drawn(move |rt| {
        rate::window();
        #[cfg(not(target_os = "macos"))]
        desktop::frame(rt);
        let focused = rt
            .state
            .edits
            .iter()
            .find_map(|(&id, edit)| edit.focused.then_some(id));
        if let Some(previous) = rt.state.focused.replace(focused)
            && Some(previous) != focused
            && rt.state.edits.contains_key(&previous)
        {
            rt.state.event(previous, "blur")
        }
        if bench && drawn != rt.state.revision {
            drawn = rt.state.revision;
            let (update, encode, hz) = timings.get();
            println!(
                "drawn {drawn} {update} {encode} {hz} {}",
                rt.state.patch_ms.take()
            );
        }
        #[cfg(target_os = "macos")]
        if let Some(id) = rt.state.click.get()
            && let Some((x, y)) = rt.find(&id.to_string())
        {
            rt.state.click.set(None);
            // SAFETY: this hook runs on the main thread, with the window still alive.
            unsafe { bark_click(0, x, y) }
        }
    })
    .on_window(move |window| {
        #[cfg(target_os = "macos")]
        window
            .with_raw_handle(|raw| {
                let RawWindowHandle::AppKit(mac) = raw.as_raw() else {
                    unreachable!()
                };
                // SAFETY: Rune lends its live AppKit content view on the main thread.
                unsafe { bark_attach(mac.ns_view.as_ptr(), surface::drive, reader::read) };
            })
            .unwrap();
        #[cfg(all(feature = "chromium", target_os = "macos"))]
        bark_chromium::install();
        #[cfg(not(target_os = "macos"))]
        desktop::attach(window, handle.clone());
        let handle = handle.clone();
        std::thread::spawn(move || {
            let mut gradients = Gradients::default();
            for line in io::stdin().lock().lines().map_while(Result::ok) {
                let start = bench.then(std::time::Instant::now);
                match read(line, &mut gradients) {
                    Line::Patch(patch, snapshot) => {
                        let decode = start.map(|t| t.elapsed());
                        handle.update(move |tree, tx| {
                            let start = bench.then(std::time::Instant::now);
                            if snapshot {
                                tree.snapshot(patch)
                            } else {
                                tree.receive(patch)
                            }
                            tree.follow_focus(tx);
                            if let (Some(decode), Some(start)) = (decode, start) {
                                tree.patch_ms.set(
                                    tree.patch_ms.get()
                                        + (decode + start.elapsed()).as_secs_f64() * 1000.,
                                );
                            }
                        });
                    }
                    Line::Surface(id, patch, snapshot) => handle.update_if(move |_, _| {
                        #[cfg(target_os = "macos")]
                        surface::patch(id, patch, snapshot);
                        #[cfg(not(target_os = "macos"))]
                        desktop::patch(id, patch, snapshot);
                        false
                    }),
                    Line::Lost(report) => println!("{report}"),
                    Line::Sidebar(left) => handle.update(move |tree, tx| {
                        tx.instant();
                        tree.sidebar_left = left;
                    }),
                    Line::Click(id) => handle.update(move |tree, _| tree.click.set(Some(id))),
                    Line::Command(cmd) => handle.update_if(move |_, _tx| {
                        // SAFETY: AppHandle runs on the main thread. Swift reads this string synchronously.
                        #[cfg(target_os = "macos")]
                        unsafe {
                            bark_command(cmd.as_ptr())
                        };
                        #[cfg(not(target_os = "macos"))]
                        desktop::command(&cmd, _tx);
                        false
                    }),
                    Line::Skip => {}
                }
            }
            handle.quit();
        });
    })
    .run();
}

#[cfg(test)]
mod tests {
    use super::{Gradients, Line, Patch, Tree, read};
    use serde_json::json;

    #[cfg(target_os = "macos")]
    unsafe extern "C" {
        fn bark_pointer_check() -> i32;
    }

    // AppKit gives a mouse-moved event to the key window's first responder only: a page or a surface
    // once clicked, or nobody while a popup, a panel or another app is key. Rune's view then saw no
    // move, and nothing it drew followed the pointer.
    #[test]
    #[cfg(target_os = "macos")]
    fn rune_hears_the_pointer_while_a_page_or_a_surface_has_the_keyboard() {
        // SAFETY: the check builds its own views and touches no window or shared state.
        assert_eq!(unsafe { bark_pointer_check() }, 0);
    }

    fn put(nodes: serde_json::Value) -> Patch {
        Patch {
            put: serde_json::from_value(nodes).unwrap(),
            drop: vec![],
        }
    }

    #[test]
    fn a_patch_that_does_not_decode_is_skipped_and_reported() {
        let mut gradients = Gradients::default();
        let lost = |line: &str, gradients: &mut Gradients| match read(line.into(), gradients) {
            Line::Lost(report) => report,
            _ => String::new(),
        };
        assert_eq!(lost("patch {\"put\":[", &mut gradients), "patch-lost");
        assert_eq!(lost("snapshot nonsense", &mut gradients), "patch-lost");
        assert_eq!(
            lost("surface 7 {\"put\":1}", &mut gradients),
            "surface-lost 7"
        );
        assert!(matches!(
            read("surface x {}".into(), &mut gradients),
            Line::Skip
        ));
        // What follows a lost patch is still read.
        assert!(matches!(
            read(r#"patch {"put":[],"drop":[3]}"#.into(), &mut gradients),
            Line::Patch(patch, false) if patch.drop == [3]
        ));
        assert!(matches!(
            read(
                r#"surface-snapshot 4 {"put":[],"drop":[]}"#.into(),
                &mut gradients
            ),
            Line::Surface(4, _, true)
        ));
        assert!(matches!(
            read("sidebar 12".into(), &mut gradients),
            Line::Sidebar(Some(12.))
        ));
        assert!(matches!(
            read("click 9".into(), &mut gradients),
            Line::Click(9)
        ));
        assert!(matches!(
            read(r#"{"op":"show"}"#.into(), &mut gradients),
            Line::Command(_)
        ));
    }

    #[test]
    fn the_window_washes_its_theme_over_the_desktop_below_full_opacity() {
        let mut gradients = Gradients::default();
        let window = |class: &str, opacity: &str, gradients: &mut Gradients| {
            let patch = gradients
                .decode(
                    &json!({"put": [{"id": 1, "tag": "div", "children": [], "attrs": {
                        "class": class, "scheme": "light", "fill": "#f4e6d8", "end": "#ead2bf",
                        "windowOpacity": opacity,
                    }}], "drop": []})
                    .to_string(),
                )
                .unwrap();
            patch.put.into_iter().next().unwrap()
        };
        let clear = window("app", "0.4", &mut gradients);
        assert_eq!(clear.strength(), Some(0.4));
        assert!(clear.wash(1.).is_some());
        // Solid, it draws its picture as its own fill.
        assert!(window("app", "1", &mut gradients).wash(1.).is_none());
        // The opacity is the main window's: a Little Arc window takes the same table and stays solid.
        let little = window("little-arc", "0.4", &mut gradients);
        assert_eq!(little.strength(), None);
        assert!(little.wash(1.).is_none());
    }

    #[test]
    fn a_snapshot_drops_what_it_leaves_out() {
        let mut tree = Tree::default();
        tree.apply(put(json!([
            {"id":0,"tag":"root","attrs":{},"children":[1, 2]},
            {"id":1,"tag":"div","attrs":{},"children":[]},
            {"id":2,"tag":"div","attrs":{},"children":[]},
        ])));
        // The patch that dropped 2 and added 3 was lost: the snapshot says what is there.
        tree.snapshot(put(json!([
            {"id":0,"tag":"root","attrs":{},"children":[1, 3]},
            {"id":1,"tag":"div","attrs":{"class":"kept"},"children":[]},
            {"id":3,"tag":"div","attrs":{},"children":[]},
        ])));
        let mut ids: Vec<_> = tree.nodes.keys().copied().collect();
        ids.sort();
        assert_eq!(ids, [0, 1, 3]);
        assert!(tree.nodes[&1].class("kept"));
    }
}
