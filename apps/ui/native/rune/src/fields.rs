use super::{Id, Item, Tree, a11y, paint, utf16_end, utf16_start};
use rune::{Color, Cursor, El, Key, KeyEvent, ScrollSpec, TextEdit, col, row, text_input};
use rune_kit::{ScrollBar, ScrollBarStyle};
use serde_json::json;
use std::borrow::Cow;
use std::collections::VecDeque;
use std::hash::{BuildHasher, RandomState};
use std::time::{Duration, Instant};

// Effect can acknowledge a keystroke after Rune has already drawn the next
// one. Ignore echoes without keeping copies of text (including passwords).
#[derive(Default)]
pub(super) struct Echoes {
    hash: RandomState,
    pending: VecDeque<u64>,
}

impl Echoes {
    pub fn record(&mut self, value: &str) {
        if self.pending.len() == 32 {
            self.pending.pop_front();
        }
        self.pending.push_back(self.hash.hash_one(value));
    }

    pub fn accept(&mut self, value: &str) -> bool {
        let key = self.hash.hash_one(value);
        while let Some(pending) = self.pending.pop_front() {
            if pending == key {
                return true;
            }
        }
        false
    }

    /// The host sent back the value it already had, and the field shows it: typing that went
    /// there and back ("a", then "") was coalesced into no change at all. Its echoes are spent,
    /// or a later real "a" would pass for one. A value never typed leaves the rest waiting.
    pub fn settle(&mut self, value: &str) {
        let key = self.hash.hash_one(value);
        if let Some(at) = self.pending.iter().position(|pending| *pending == key) {
            self.pending.drain(..=at);
        }
    }
}

pub(super) fn handled(node: &Item, edit: &TextEdit, e: &KeyEvent) -> Option<&'static str> {
    let plain = !e.mods.shift && !e.mods.cmd && !e.mods.ctrl && !e.mods.alt;
    let complete = plain && node.attrs.contains_key("completion");
    let navigate = plain && node.attrs.contains_key("navigate");
    // A Tab can follow its keyword before the document has echoed the last edit.
    let site_tab = plain
        && (node.attrs.contains_key("siteTab")
            || (node.attrs.contains_key("siteKeys")
                && !edit.text.is_empty()
                && node.attrs.get("value") != Some(&edit.text)));
    match e.key {
        Key::Up if navigate => Some("ArrowUp"),
        Key::Down if navigate => Some("ArrowDown"),
        Key::Tab if complete || site_tab => Some("Tab"),
        Key::Backspace
            if plain && edit.text.is_empty() && node.attrs.contains_key("siteSearch") =>
        {
            Some("Backspace")
        }
        Key::Right if complete && edit.focus == edit.text.len() && edit.anchor == edit.focus => {
            Some("ArrowRight")
        }
        Key::Enter if node.tag != "textarea" || e.mods.cmd || e.mods.ctrl => Some("Enter"),
        Key::Escape => Some("Escape"),
        _ => None,
    }
}

/// Whether Tab reaches a pressable part, as HTML decides it: native controls in document
/// order, `tabindex` as given, and nothing else. `None` can be pressed but never focused.
pub(super) fn tab_stop(tag: &str, tabindex: Option<&str>, option: bool) -> Option<i32> {
    match tabindex.and_then(|order| order.parse::<i32>().ok()) {
        Some(order) => Some(order),
        None if option || matches!(tag, "button" | "a" | "summary" | "input") => Some(0),
        None => None,
    }
}

fn named(key: &Key) -> Option<&'static str> {
    Some(match key {
        Key::Enter => "Enter",
        Key::Escape => "Escape",
        Key::Up => "ArrowUp",
        Key::Down => "ArrowDown",
        Key::Left => "ArrowLeft",
        Key::Right => "ArrowRight",
        Key::Home => "Home",
        Key::End => "End",
        Key::Text(text) if text == " " => " ",
        _ => return None,
    })
}

/// The keys a focused control reports to its own handlers. Return always goes, so the host
/// can run the HTML default. Space stays with Rune, which presses the control.
pub(super) fn control_key(e: &KeyEvent, listens: bool) -> Option<&'static str> {
    match e.key {
        Key::Enter => Some("Enter"),
        Key::Text(_) => None,
        _ if listens => named(&e.key),
        _ => None,
    }
}

/// The keys a document listener can be waiting for once nothing in the tree took them. A
/// character is one: an open menu jumps to the row it starts. What a focused field typed never
/// comes this far, as its editor took it.
pub(super) fn document_key(e: &KeyEvent) -> Option<&str> {
    match &e.key {
        Key::Text(typed) => Some(typed),
        key => named(key),
    }
}

/// The part that took a roving group's Tab stop while `focused` sat beside it.
pub(super) fn follows<'a>(
    roved: &[u64],
    focused: u64,
    mut groups: impl Iterator<Item = &'a [u64]>,
) -> Option<u64> {
    if roved.is_empty() {
        return None;
    }
    let group = groups.find(|children| children.contains(&focused))?;
    roved
        .iter()
        .copied()
        .find(|id| *id != focused && group.contains(id))
}

/// Whether a press on `node` is its own to answer: a control, or a part that listens for one.
pub(super) fn pressable(node: &Item) -> bool {
    let hears = node.tokens("events");
    node.tag == "button"
        || node.attrs.contains_key("option")
        || node.attrs.contains_key("toggle")
        || hears("click")
        || hears("pointerdown")
}

/// A part laid over the whole of its parent to hear presses outside what is drawn above
/// it: the backdrop a sheet, popover or menu closes on.
pub(super) fn backdrop(node: &Item) -> bool {
    let whole = |side: &str| node.attrs.get(side).is_some_and(|size| size == "100%");
    let hears = node.tokens("events");
    node.attrs.contains_key("absolute")
        && whole("width")
        && whole("height")
        && (hears("click") || hears("pointerdown"))
}

/// How far the wheel scrolls, in points, to turn a dial all the way round. The web's.
const DIAL_WHEEL_RANGE: f32 = 600.;
/// A pause in scrolling this long ends a turn: the next starts from the dial's value again.
const DIAL_IDLE: Duration = Duration::from_millis(400);

/// A dial being turned by the wheel. The turn keeps its own value, as the one the host
/// sends back trails it: deltas that arrive before their echo would otherwise be lost.
#[derive(Default)]
pub(super) struct Turn {
    value: f32,
    last: Option<Instant>,
}

impl Turn {
    /// The dial's new value in percent after `dy` points of wheel, or `None` at an end.
    pub fn wheel(&mut self, shown: f32, dy: f32, minimum: f32, now: Instant) -> Option<f32> {
        if self.last.is_none_or(|last| now.duration_since(last) > DIAL_IDLE) {
            self.value = shown
        }
        self.last = Some(now);
        let next = (self.value + dy * 100. / DIAL_WHEEL_RANGE).clamp(minimum, 100.);
        (next != self.value).then(|| {
            self.value = next;
            next
        })
    }
}

/// The pointer's shape over the parts the stylesheet gives one. The rest keep the arrow,
/// as the web shell's buttons do. `held` is a dial or pad being dragged.
pub(super) fn cursor(class: impl Fn(&str) -> bool, held: bool) -> Option<Cursor> {
    if class("te-pad") {
        Some(if held || class("dragging") {
            Cursor::Grabbing
        } else {
            Cursor::Crosshair
        })
    } else if class("te-dial") {
        Some(if held { Cursor::Grabbing } else { Cursor::Grab })
    } else if ["te-pad-button", "te-swatch", "ob-link", "ob-swatch"]
        .into_iter()
        .any(class)
    {
        Some(Cursor::Pointer)
    } else {
        None
    }
}

/// The option an arrow key moves to in an open list. The ends hold, as in a menu.
pub(super) fn neighbour(shown: &[u64], focused: u64, forward: bool) -> Option<u64> {
    let at = shown.iter().position(|id| *id == focused)?;
    let next = if forward { at + 1 } else { at.checked_sub(1)? };
    shown.get(next).copied()
}

/// The DOM `inputType` of the change a key is about to make, when it removes text.
pub(super) fn removal(e: &KeyEvent) -> Option<&'static str> {
    match e.key {
        Key::Backspace => Some("deleteContentBackward"),
        Key::Delete => Some("deleteContentForward"),
        Key::Command('x') => Some("deleteByCut"),
        _ => None,
    }
}

/// Typing over a selection or pasting a shorter text also shortens a field, so
/// length cannot tell a removal from an insertion. Only the key that caused it can.
pub(super) fn input_type(removal: Option<(&'static str, usize)>, length: usize) -> &'static str {
    match removal {
        Some((kind, before)) if length < before => kind,
        _ => "insertText",
    }
}

/// Text as HTML sets it where its rule leaves `white-space` alone: a run of spaces, tabs and
/// line breaks is one space. `pre` keeps them all (`white-space: pre`, `pre-wrap`), and `line`
/// keeps the line breaks alone (`pre-line`).
pub(super) fn collapsed<'a>(text: &'a str, keep: Option<&str>) -> Cow<'a, str> {
    let lines = match keep {
        Some("line") => true,
        Some(_) => return Cow::Borrowed(text),
        None => false,
    };
    let space = |c: char| matches!(c, ' ' | '\t' | '\n' | '\r' | '\x0c');
    let mut runs = text.chars().zip(text.chars().skip(1));
    if !text.chars().any(|c| space(c) && c != ' ') && !runs.any(|pair| pair == (' ', ' ')) {
        return Cow::Borrowed(text);
    }
    let mut out = String::with_capacity(text.len());
    let mut run: Option<bool> = None;
    for c in text.chars() {
        if space(c) {
            run = Some(run.unwrap_or(false) || (lines && c == '\n'));
            continue;
        }
        if let Some(broke) = run.take() {
            out.push(if broke { '\n' } else { ' ' });
        }
        out.push(c);
    }
    if let Some(broke) = run {
        out.push(if broke { '\n' } else { ' ' });
    }
    Cow::Owned(out)
}

/// `text-wrap`: a text whose rule says `pretty` breaks as Chromium breaks it, keeping a lone
/// last word company. The rest break greedily, as `text-wrap: wrap` does.
pub(super) fn breaks(item: &Item, text: El) -> El {
    if item.attrs.contains_key("pretty") {
        text
    } else {
        text.wrap_greedy()
    }
}

/// The focused field's caret line as Rune last laid it out, in window points, and the scale
/// it is drawn at.
#[derive(Clone, Copy, Default)]
pub(super) struct Caret {
    pub field: Option<Id>,
    pub scale: f32,
}

// The system face's ascent and descent in ems. Chromium rounds each to a whole pixel.
const ASCENT: f32 = 0.952;
const DESCENT: f32 = 0.241;

/// The caret as Chromium and AppKit draw it in a line `[x, y, width, height]` of a face
/// `size` points tall: one point wide, as tall as the face and in the middle of the line,
/// on whole device pixels. Rune's own is half as wide again and four fifths of the line.
pub(super) fn caret_box(line: [f32; 4], size: f32, scale: f32) -> [f32; 4] {
    let tall = (size * ASCENT).round() + (size * DESCENT).round();
    let snap = |v: f32| (v * scale).round() / scale;
    [
        snap(line[0]),
        snap(line[1] + (line[3] - tall) / 2.),
        1.,
        tall,
    ]
}

/// A field's length as `maxlength` counts it, in UTF-16 units.
pub(super) fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

/// The start of the last `units` UTF-16 units before byte `end` of `text`, on a character.
fn back_by(text: &str, end: usize, units: usize) -> usize {
    let mut left = units;
    for (at, c) in text[..end].char_indices().rev() {
        if left == 0 {
            return at + c.len_utf8();
        }
        left = left.saturating_sub(c.len_utf16());
    }
    0
}

/// Cuts what was just typed or pasted into `edit` back to `limit` UTF-16 units, as an HTML
/// field does: the end of the insertion goes, and the text after the caret stays. `before` is
/// the length the change started from. A value the host set past the limit is never cut,
/// only kept from growing, so at most what this change added goes.
pub(super) fn limit(edit: &mut TextEdit, limit: usize, before: usize) -> bool {
    let over = units(&edit.text).saturating_sub(limit.max(before));
    if over == 0 || edit.is_composing() {
        return false;
    }
    let end = edit.anchor.max(edit.focus);
    let start = back_by(&edit.text, end, over);
    edit.set_selection(start, end);
    edit.insert("");
    true
}

/// Whether a field that cannot be edited (`readonly`) still takes `e`: the keys that move
/// the caret, select and copy. The rest would change its text.
pub(super) fn reads(e: &KeyEvent) -> bool {
    matches!(
        e.key,
        Key::Left
            | Key::Right
            | Key::Up
            | Key::Down
            | Key::Home
            | Key::End
            | Key::PageUp
            | Key::PageDown
            | Key::Tab
            | Key::Escape
            | Key::Command('a' | 'c')
    )
}

impl Tree {
    /// A text field. Its box is the part's own (fill, corners, size); the editor fills it and
    /// carries the padding, so a press anywhere in the box lands in the text. A `textarea`
    /// scrolls inside its box: with the caret, by the wheel, and under a scroll bar.
    ///
    /// The inks are the stylesheet's for every field (`input::placeholder`, `::selection`, and
    /// a caret in the field's own colour) unless the part names its own with `placeholderInk`,
    /// `caret`, `selection` or `selectionInk`.
    pub(super) fn field(&self, id: Id, item: &Item, edit: &TextEdit) -> El {
        let attr = |key: &str| item.attrs.get(key).map(String::as_str);
        let number = |key: &str| attr(key).and_then(|v| v.parse::<f32>().ok());
        let color = |key: &str| attr(key).and_then(|value| self.tint(value));
        let area = item.tag == "textarea";
        let fixed = attr("readonly").is_some() || attr("disabled").is_some();
        let font = paint::font(item);
        let size = number("size").unwrap_or(13.);
        let ink = color("color")
            .or_else(|| self.tint("ink-text"))
            .unwrap_or(Color::BLACK);
        let hint = color("placeholderInk")
            .or_else(|| self.tint("ink-muted"))
            .unwrap_or(ink.alpha(0.5));
        let highlight = color("selection")
            .or_else(|| self.tint("ink-accent"))
            .unwrap_or(ink.alpha(0.25));
        let selected = color("selectionInk").or_else(|| self.tint("ink-palette"));
        let mut field = text_input(edit, font);
        if !area {
            field = field.single_line();
        }
        if attr("type") == Some("password") {
            field = field.secure();
        }
        if (self.surface == 0 && attr("widgetField").is_none()) || attr("autofocus").is_some() {
            field = field.autofocus();
        }
        if area {
            // Rune submits on Return, a textarea breaks the line. ⌘Return is the form's.
            field = field.on_submit(move |s: &mut Tree, _| {
                let Some(edit) = s.edits.get_mut(&id).filter(|_| !fixed) else {
                    return;
                };
                edit.insert("\n");
                edit.mark_edited();
                s.changed(id)
            });
        }
        // The caret is drawn here, so Rune's own is clear: only its place is used.
        let mut field = paint::marks(field, Some(paint::CLEAR), Some(highlight), selected)
            .placeholder(attr("placeholder").unwrap_or_default(), hint)
            .label(attr("label").unwrap_or_default())
            .color(ink)
            .read_only(fixed)
            .w_full()
            // A handler can outlive its field by one patch: edit a scratch copy then.
            .on_edit(move |s: &mut Tree| {
                if s.edits.contains_key(&id) {
                    s.edits.get_mut(&id).unwrap()
                } else {
                    &mut s.scratch
                }
            })
            .on_input_change(move |s: &mut Tree, _| s.changed(id))
            .on_input_key(move |s: &mut Tree, e, _| {
                let (Some(edit), Some(node)) = (s.edits.get(&id), s.nodes.get(&id)) else {
                    return false;
                };
                s.removal = removal(e).map(|kind| (kind, edit.text.len()));
                if edit.is_composing() {
                    return false;
                }
                let Some(key) = handled(node, edit, e) else {
                    return fixed && !reads(e);
                };
                #[cfg(test)]
                s.values.borrow_mut().push(format!("keydown {id} {key}"));
                println!(
                    "event {}",
                    json!({"surface":s.surface,"id":id,"kind":"keydown","value":key,
                        "shift":e.mods.shift,"meta":e.mods.cmd,"alt":e.mods.alt,"ctrl":e.mods.ctrl,
                        "start":utf16_start(edit),"end":utf16_end(edit)})
                );
                true
            });
        if fixed {
            // Nothing pasted goes in either.
            field = field.on_input_paste(|_: &mut Tree, _, _| true);
        }
        if let Some(order) = attr("tabindex").and_then(|v| v.parse::<i32>().ok()) {
            field = field.tab_index(order);
        }
        let frame = format!("{id}-box");
        let page = format!("{id}-page");
        let [left, mut top, right, bottom] = [
            "padding-left",
            "padding-top",
            "padding-right",
            "padding-bottom",
        ]
        .map(|side| number(side).unwrap_or(0.));
        let line = size * number("leading").unwrap_or(1.3);
        if !area && let Some([_, tall]) = rune::memo::layout_size(&frame) {
            // An input's one line sits in the middle of a box taller than it, as HTML sets it.
            top += ((tall - line - top - bottom) / 2.).max(0.);
        }
        let field = field.pl(left).pt(top).pr(right).pb(bottom);
        let kind = a11y::Kind {
            field: true,
            ..a11y::Kind::default()
        };
        let field = a11y::describe(field, item, kind).key(id.to_string());
        let caret = self.caret_mark(id, edit, if area { &page } else { &frame }, size);
        let caret = caret.map(|[x, y, w, h]| {
            col()
                .key(format!("{id}-caret"))
                .absolute(x, y)
                .w(w)
                .h(h)
                .fill(color("caret").unwrap_or(ink))
                .instant_changes()
                .inert()
                .a11y_hidden()
        });
        if !area {
            // The editor is as tall as its box, and an unsized box as tall as the editor.
            let frame = row().key(frame).role("none");
            return frame.child(field.self_stretch()).children(caret);
        }
        let mut frame = col().key(frame).role("none");
        if attr("height").is_none() {
            // With no height of its own a text area is two lines tall, as `rows` defaults to.
            frame = frame.min_h(2. * line + top + bottom);
        }
        let dark = self
            .palette
            .get("scheme")
            .is_some_and(|scheme| scheme == "dark");
        let lines = col()
            .key(format!("{id}-lines"))
            .w_full()
            .grow(1.)
            .min_h(0.)
            .scroll(ScrollSpec {
                stick_bottom: false,
            })
            .child(col().key(page).child(field).children(caret))
            .scroll_bar_styled(
                ScrollBarStyle::neutral(dark)
                    .thumb(ink.alpha(0.3))
                    .thumb_hover(ink.alpha(0.5)),
            );
        // Under its last line a text area is still the field: the caret goes to the end.
        let key = id.to_string();
        frame.child(lines).on_press_tx(move |s: &mut Tree, tx| {
            if let Some(edit) = s.edits.get_mut(&id) {
                edit.set_caret(edit.text.len());
            }
            tx.focus(key.clone(), false)
        })
    }

    /// Where the caret of the field `id` is drawn inside the part keyed `base`, once both
    /// have been laid out. A selection hides it, as in a native field.
    fn caret_mark(&self, id: Id, edit: &TextEdit, base: &str, size: f32) -> Option<[f32; 4]> {
        let at = self.caret_of.get();
        let ranged = edit.anchor != edit.focus && !edit.is_composing();
        if at.field != Some(id) || !edit.focused || ranged {
            return None;
        }
        let [left, top, ..] = rune::memo::window_layout(base)?;
        let [x, y, w, h] = caret_box(self.caret.get(), size, at.scale);
        Some([x - left, y - top, w, h])
    }

    // Report a field's new text, and remember it to tell its echo from a real change.
    pub(super) fn changed(&mut self, id: Id) {
        let most = self
            .nodes
            .get(&id)
            .and_then(|node| node.attrs.get("maxlength")?.parse::<usize>().ok());
        if let Some(edit) = self.edits.get_mut(&id) {
            // A composition is measured once it is committed, against where it started.
            if !edit.is_composing() {
                let before = self.lengths.get(&id).copied().unwrap_or(0);
                if let Some(most) = most {
                    limit(edit, most, before);
                }
                self.lengths.insert(id, units(&edit.text));
            }
        }
        self.edited(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rune::Mods;

    fn key(key: Key) -> KeyEvent {
        KeyEvent {
            key,
            mods: Mods::default(),
        }
    }

    fn command(letter: char) -> KeyEvent {
        KeyEvent {
            key: Key::Command(letter),
            mods: Mods {
                cmd: true,
                ..Mods::default()
            },
        }
    }

    /// A window holding one field, pressed at `at` of its box so the keyboard is in it.
    fn planted(tag: &str, attrs: serde_json::Value, at: (f32, f32)) -> rune::Runtime<Tree> {
        let node = |value: serde_json::Value| serde_json::from_value::<Item>(value).unwrap();
        let mut tree = Tree::default();
        tree.apply(super::super::Patch {
            put: vec![
                node(json!({"id":0,"tag":"root","attrs":{},"children":[1]})),
                node(json!({"id":1,"tag":tag,"children":[],"attrs":attrs})),
            ],
            drop: vec![],
        });
        let env = rune::Env::new(false, 2.);
        let mut rt = rune::Runtime::new(tree, super::super::view, (320., 240.), env);
        settle(&mut rt);
        let [left, top, width, height] = rect(&rt, "1-box");
        let (x, y) = (left + width * at.0, top + height * at.1);
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        settle(&mut rt);
        assert!(rt.state.edits[&1].focused);
        rt
    }

    fn rect(rt: &rune::Runtime<Tree>, key: &str) -> [f32; 4] {
        rt.presented(key).unwrap().0
    }

    fn settle(rt: &mut rune::Runtime<Tree>) {
        for _ in 0..4 {
            rt.frame(1. / 60.);
        }
    }

    fn press(rt: &mut rune::Runtime<Tree>, event: KeyEvent) {
        rt.key(event);
        settle(rt);
    }

    #[test]
    fn text_collapses_as_html_does_unless_its_rule_keeps_it() {
        assert_eq!(collapsed("one  two\n\tthree ", None), "one two three ");
        assert_eq!(collapsed(" a b", None), " a b");
        assert!(matches!(collapsed("plain text", None), Cow::Borrowed(_)));
        // `white-space: pre-line` keeps the breaks and still folds the spaces round them.
        assert_eq!(
            collapsed("one  two \n three", Some("line")),
            "one two\nthree"
        );
        assert_eq!(collapsed("one  two\n", Some("1")), "one  two\n");
    }

    #[test]
    fn the_caret_is_a_point_wide_as_tall_as_the_face_and_on_whole_pixels() {
        // A 13 point face in a 20 point line: 12 + 3 points of ascent and descent.
        assert_eq!(
            caret_box([10.3, 40., 1.5, 20.], 13., 1.),
            [10., 43., 1., 15.]
        );
        assert_eq!(
            caret_box([10.3, 40., 1.5, 20.], 13., 2.),
            [10.5, 42.5, 1., 15.]
        );
        assert_eq!(caret_box([0., 0., 1.5, 32.], 22., 2.), [0., 3., 1., 26.]);
    }

    #[test]
    fn a_field_cuts_what_was_put_in_past_its_limit_and_keeps_the_text_after_the_caret() {
        let mut edit = TextEdit::new("ab");
        edit.set_caret(1);
        edit.insert("12345");
        assert!(limit(&mut edit, 5, 2));
        assert_eq!((&*edit.text, edit.focus), ("a123b", 4));
        assert!(!limit(&mut edit, 5, 5));
        // `maxlength` counts UTF-16 units, and a pair is never cut in half.
        let mut edit = TextEdit::new("");
        edit.insert("a🙂🙂");
        assert!(limit(&mut edit, 4, 0));
        assert_eq!(edit.text, "a🙂");
    }

    #[test]
    fn a_value_set_past_the_limit_keeps_its_text_and_only_refuses_more() {
        // Typed in the middle: what was typed goes, and nothing that was there.
        let mut edit = TextEdit::new("abcdefgh");
        edit.set_caret(1);
        edit.insert("x");
        assert!(limit(&mut edit, 6, 8));
        assert_eq!((&*edit.text, edit.focus), ("abcdefgh", 1));
        // A deletion shortens it and is never cut, even while it is still too long.
        edit.set_selection(3, 4);
        edit.insert("");
        assert!(!limit(&mut edit, 6, 8));
        assert_eq!(edit.text, "abcefgh");
    }

    #[test]
    fn a_field_the_host_filled_past_its_limit_takes_deletions_and_refuses_typing() {
        let attrs = json!({"value":"abcdefgh","maxlength":"6","width":"200","height":"24"});
        let mut rt = planted("input", attrs, (0.9, 0.5));
        rt.state.edits.get_mut(&1).unwrap().set_caret(1);
        press(&mut rt, key(Key::Text("x".into())));
        assert_eq!(rt.state.edits[&1].text, "abcdefgh");
        rt.state.edits.get_mut(&1).unwrap().set_caret(4);
        press(&mut rt, key(Key::Backspace));
        assert_eq!(rt.state.edits[&1].text, "abcefgh");
        // Under the limit, typing goes in again up to it.
        for _ in 0..2 {
            press(&mut rt, key(Key::Backspace));
        }
        assert_eq!(rt.state.edits[&1].text, "aefgh");
        rt.paste("yz");
        settle(&mut rt);
        assert_eq!(rt.state.edits[&1].text, "ayefgh");
    }

    #[test]
    fn a_limit_holds_for_typing_and_for_a_paste() {
        let attrs = json!({"value":"bark","maxlength":"6","width":"200","height":"24"});
        let mut rt = planted("input", attrs, (0.9, 0.5));
        assert_eq!(rt.state.edits[&1].focus, 4);
        for letter in ["i", "n", "g"] {
            press(&mut rt, key(Key::Text(letter.into())));
        }
        assert_eq!(rt.state.edits[&1].text, "barkin");
        press(&mut rt, command('a'));
        rt.paste("a longer name");
        settle(&mut rt);
        assert_eq!(rt.state.edits[&1].text, "a long");
    }

    #[test]
    fn a_field_that_cannot_be_edited_still_selects_and_copies() {
        let attrs = json!({"value":"fixed","readonly":"1","width":"200","height":"24"});
        let mut rt = planted("input", attrs, (0.9, 0.5));
        for event in [
            key(Key::Text("x".into())),
            key(Key::Backspace),
            key(Key::Delete),
            command('x'),
        ] {
            press(&mut rt, event);
        }
        rt.paste("pasted");
        settle(&mut rt);
        assert_eq!(rt.state.edits[&1].text, "fixed");
        press(&mut rt, command('a'));
        press(&mut rt, command('c'));
        assert_eq!(rt.copy_request.take().as_deref(), Some("fixed"));
    }

    #[test]
    fn a_password_is_never_copied_or_cut() {
        let attrs = json!({"value":"hunter2","type":"password","width":"200","height":"24"});
        let mut rt = planted("input", attrs, (0.5, 0.5));
        press(&mut rt, command('a'));
        for letter in ['c', 'x'] {
            press(&mut rt, command(letter));
            assert!(rt.copy_request.is_none());
        }
        assert_eq!(rt.state.edits[&1].text, "hunter2");
    }

    #[test]
    fn the_caret_is_drawn_in_the_focused_field_until_a_selection_takes_its_place() {
        let attrs = json!({"value":"bark.sh","width":"200","height":"24",
            "padding-left":"8","padding-right":"8"});
        let mut rt = planted("input", attrs, (0.9, 0.5));
        let [left, top, width, height] = rect(&rt, "1-box");
        let (x, y) = rt.find("1-caret").unwrap();
        // After the last glyph, inside the padding, and in the middle of the line.
        assert!(x > left + 8. && x < left + width - 8.);
        assert!((y - (top + height / 2.)).abs() <= 0.5);
        press(&mut rt, command('a'));
        assert!(rt.find("1-caret").is_none());
        press(&mut rt, key(Key::Right));
        assert!(rt.find("1-caret").is_some());
    }

    #[test]
    fn a_site_keyword_takes_tab_and_an_empty_site_field_takes_backspace() {
        let input = |attrs: serde_json::Value| {
            serde_json::from_value::<Item>(
                json!({"id":1,"tag":"input","children":[],"attrs":attrs}),
            )
            .unwrap()
        };
        let text = TextEdit::new("y");
        let blank = TextEdit::new("");
        let tab = key(Key::Tab);
        let back = key(Key::Backspace);
        let plain = input(json!({"value":"y","siteKeys":"1"}));
        assert_eq!(handled(&plain, &text, &tab), None);
        let typing = input(json!({"value":"","siteKeys":"1"}));
        assert_eq!(handled(&typing, &text, &tab), Some("Tab"));
        let ready = input(json!({"value":"y","siteTab":"1"}));
        assert_eq!(handled(&ready, &text, &tab), Some("Tab"));
        let site = input(json!({"siteSearch":"1"}));
        assert_eq!(handled(&site, &text, &back), None);
        assert_eq!(handled(&site, &blank, &back), Some("Backspace"));
        assert_eq!(handled(&plain, &blank, &back), None);
    }

    #[test]
    fn a_field_keeps_its_caret_through_a_patch_and_takes_a_value_it_did_not_type() {
        let attrs = json!({"value":"bark","width":"200","height":"24"});
        let mut rt = planted("input", attrs, (0.9, 0.5));
        let again = |value: &str, title: &str| super::super::Patch {
            put: vec![
                serde_json::from_value::<Item>(json!({"id":1,"tag":"input","children":[],
                    "attrs":{"value":value,"title":title,"width":"200","height":"24"}}))
                .unwrap(),
            ],
            drop: vec![],
        };
        for _ in 0..2 {
            press(&mut rt, key(Key::Left));
        }
        // The document is drawn again round the field: nothing about its text has changed.
        rt.state.apply(again("bark", "Renamed"));
        settle(&mut rt);
        assert_eq!(
            (&*rt.state.edits[&1].text, rt.state.edits[&1].focus),
            ("bark", 2)
        );
        // What was typed comes back from the host as the field's value: the caret stays.
        press(&mut rt, key(Key::Text("X".into())));
        rt.state.apply(again("baXrk", "Renamed"));
        settle(&mut rt);
        assert_eq!(
            (&*rt.state.edits[&1].text, rt.state.edits[&1].focus),
            ("baXrk", 3)
        );
        // A value the field did not type (a completion taken, a name reset) replaces it.
        rt.state.apply(again("example.org", "Renamed"));
        settle(&mut rt);
        assert_eq!(rt.state.edits[&1].text, "example.org");
    }

    #[test]
    fn a_text_area_with_no_height_of_its_own_is_two_lines_tall() {
        let attrs = json!({"value":"","width":"200","padding-top":"8","padding-bottom":"8"});
        let rt = planted("textarea", attrs, (0.5, 0.5));
        assert!((rect(&rt, "1-box")[3] - (2. * 13. * 1.3 + 16.)).abs() < 0.1);
    }

    #[test]
    fn a_text_area_scrolls_inside_its_box_with_the_caret_and_with_the_wheel() {
        let lines = (0..30)
            .map(|line| format!("line {line}"))
            .collect::<Vec<_>>()
            .join("\n");
        let attrs = json!({"value":lines,"width":"200","height":"80"});
        let mut rt = planted("textarea", attrs, (0.5, 0.2));
        let [_, top, _, height] = rect(&rt, "1-box");
        let rest = rect(&rt, "1-page")[1];
        // The page is as tall as its thirty lines, and the box is not.
        assert!(rect(&rt, "1-page")[3] > 300.);
        assert_eq!(height, 80.);
        let end = rt.state.edits[&1].text.len();
        rt.state.edits.get_mut(&1).unwrap().set_caret(end);
        press(&mut rt, key(Key::Enter));
        assert!(rt.state.edits[&1].text.ends_with("line 29\n"));
        let caret = rt.find("1-caret").unwrap().1;
        assert!(caret > top && caret < top + height);
        assert!(rect(&rt, "1-page")[1] < rest - 200.);
        let (x, y) = (rt.find("1-box").unwrap().0, top + height / 2.);
        rt.wheel(x, y, 2000.);
        settle(&mut rt);
        assert_eq!(rect(&rt, "1-page")[1], rest);
    }

    #[test]
    fn only_a_removing_key_that_shortened_the_field_reports_a_deletion() {
        let typed = removal(&key(Key::Text("e".into()))).map(|kind| (kind, 11));
        assert_eq!(input_type(typed, 1), "insertText");
        let erased = removal(&key(Key::Backspace)).map(|kind| (kind, 4));
        assert_eq!(input_type(erased, 3), "deleteContentBackward");
        let cut = removal(&key(Key::Command('x'))).map(|kind| (kind, 4));
        assert_eq!(input_type(cut, 0), "deleteByCut");
        // Backspace in an empty field changes nothing. A paste that follows inserts.
        let stale = removal(&key(Key::Backspace)).map(|kind| (kind, 0));
        assert_eq!(input_type(stale, 5), "insertText");
        assert_eq!(input_type(None, 2), "insertText");
    }

    #[test]
    fn focus_follows_a_roving_stop_only_inside_its_own_group() {
        let groups: [&[u64]; 2] = [&[1, 2, 3], &[7, 8]];
        assert_eq!(follows(&[3], 1, groups.into_iter()), Some(3));
        // The keyboard is in another group, or already on the new stop.
        assert_eq!(follows(&[3], 7, groups.into_iter()), None);
        assert_eq!(follows(&[3], 3, groups.into_iter()), None);
        assert_eq!(follows(&[], 1, groups.into_iter()), None);
    }

    #[test]
    fn the_wheel_turns_a_dial_by_how_far_it_scrolled_and_keeps_its_place_between_echoes() {
        let mut turn = Turn::default();
        let start = Instant::now();
        let after = |ms| start + Duration::from_millis(ms);
        assert_eq!(turn.wheel(20., 60., 0., start), Some(30.));
        // The host still shows 20: the turn goes on from where it is.
        assert_eq!(turn.wheel(20., 60., 0., after(50)), Some(40.));
        assert_eq!(turn.wheel(20., 600., 0., after(100)), Some(100.));
        assert_eq!(turn.wheel(20., 60., 0., after(150)), None);
        // After a pause the dial's own value is the start again.
        assert_eq!(turn.wheel(20., -60., 0., after(700)), Some(10.));
    }

    #[test]
    fn the_pointer_takes_the_shape_the_stylesheet_gives_a_part() {
        let part = |classes: &'static str, held: bool| {
            cursor(|name| classes.split(' ').any(|class| class == name), held)
        };
        assert_eq!(part("te-pad dark", false), Some(Cursor::Crosshair));
        assert_eq!(part("te-pad dragging", false), Some(Cursor::Grabbing));
        assert_eq!(part("te-dial", false), Some(Cursor::Grab));
        assert_eq!(part("te-dial", true), Some(Cursor::Grabbing));
        assert_eq!(part("te-swatch", false), Some(Cursor::Pointer));
        assert_eq!(part("ob-link", false), Some(Cursor::Pointer));
        // Buttons keep the arrow, as they do on the web.
        assert_eq!(part("icon-button", false), None);
    }

    #[test]
    fn arrows_walk_an_open_list_of_options_and_stop_at_its_ends() {
        assert_eq!(neighbour(&[4, 6, 8], 4, true), Some(6));
        assert_eq!(neighbour(&[4, 6, 8], 8, false), Some(6));
        assert_eq!(neighbour(&[4, 6, 8], 8, true), None);
        assert_eq!(neighbour(&[4, 6, 8], 4, false), None);
        assert_eq!(neighbour(&[4, 6, 8], 5, true), None);
    }

    #[test]
    fn only_html_controls_and_explicit_tabindex_take_focus() {
        assert_eq!(tab_stop("button", None, false), Some(0));
        assert_eq!(tab_stop("div", None, true), Some(0));
        // A palette row listens for clicks but the query keeps the keyboard.
        assert_eq!(tab_stop("li", None, false), None);
        // Roving groups keep one stop. The rest stay focusable for the arrow keys.
        assert_eq!(tab_stop("button", Some("-1"), false), Some(-1));
        assert_eq!(tab_stop("div", Some("0"), false), Some(0));
    }

    #[test]
    fn a_focused_control_reports_return_and_only_the_keys_it_listens_for() {
        assert_eq!(control_key(&key(Key::Enter), false), Some("Enter"));
        assert_eq!(control_key(&key(Key::Down), false), None);
        assert_eq!(control_key(&key(Key::Down), true), Some("ArrowDown"));
        assert_eq!(control_key(&key(Key::Text(" ".into())), true), None);
        assert_eq!(control_key(&key(Key::Tab), true), None);
        assert_eq!(document_key(&key(Key::Text(" ".into()))), Some(" "));
        // A letter is for the document too: a menu's type-ahead.
        assert_eq!(document_key(&key(Key::Text("a".into()))), Some("a"));
        assert_eq!(document_key(&key(Key::Tab)), None);
    }

    #[test]
    fn return_breaks_the_line_in_a_textarea_and_leaves_command_return_to_the_form() {
        use super::super::{Patch, Tree, view};
        use rune::{Env, Runtime};
        let node = |value: serde_json::Value| serde_json::from_value::<Item>(value).unwrap();
        let mut tree = Tree::default();
        tree.apply(Patch {
            put: vec![
                node(serde_json::json!({"id":0,"tag":"root","attrs":{},"children":[1]})),
                node(serde_json::json!({"id":1,"tag":"textarea","children":[],
                    "attrs":{"value":"","width":"200","height":"80"}})),
            ],
            drop: vec![],
        });
        let mut rt = Runtime::new(tree, view, (320., 240.), Env::new(false, 2.));
        rt.frame(1. / 60.);
        rt.update(|tree, tx| tree.control(tx, "focus", "1"));
        rt.frame(1. / 60.);
        rt.key(key(Key::Enter));
        rt.frame(1. / 60.);
        assert_eq!(rt.state.edits[&1].text, "\n");
        let mods = Mods {
            cmd: true,
            logo: true,
            ..Mods::default()
        };
        rt.key(KeyEvent {
            key: Key::Enter,
            mods,
        });
        rt.frame(1. / 60.);
        assert_eq!(rt.state.edits[&1].text, "\n");
    }

    #[test]
    fn a_press_on_a_sheet_stays_out_of_the_backdrop_behind_it() {
        use super::super::{Patch, Tree, view};
        use rune::{Env, Runtime};
        let node = |value: serde_json::Value| serde_json::from_value::<Item>(value).unwrap();
        let mut tree = Tree::default();
        tree.apply(Patch {
            put: vec![
                node(serde_json::json!({"id":0,"tag":"root","attrs":{},"children":[1,2]})),
                node(serde_json::json!({"id":1,"tag":"div","children":[],"attrs":{"events":"pointerdown",
                    "absolute":"1","left":"0","top":"0","width":"100%","height":"100%"}})),
                node(serde_json::json!({"id":2,"tag":"div","children":[3],"attrs":{"fill":"#ffffff",
                    "absolute":"1","left":"50","top":"50","width":"100","height":"100"}})),
                node(serde_json::json!({"id":3,"tag":"button","children":[],
                    "attrs":{"events":"click","width":"40","height":"20"}})),
            ],
            drop: vec![],
        });
        let mut rt = Runtime::new(tree, view, (320., 240.), Env::new(false, 2.));
        rt.frame(1. / 60.);
        let mut press = |x: f32, y: f32| {
            rt.pointer_move(x, y);
            rt.pointer_down(x, y);
            rt.frame(1. / 60.);
            rt.pointer_up(x, y);
            rt.frame(1. / 60.);
            std::mem::take(&mut *rt.state.sent.borrow_mut())
        };
        // The sheet's own surface, its button, then outside it.
        assert_eq!(press(100., 120.), Vec::<String>::new());
        assert_eq!(press(60., 60.), ["click 3"]);
        assert_eq!(press(10., 10.), ["pointerdown 1"]);
    }

    #[test]
    fn a_press_the_web_cancels_leaves_the_keyboard_in_the_field() {
        use super::super::{Patch, Tree, view};
        use rune::{Env, Runtime};
        let node = |value: serde_json::Value| serde_json::from_value::<Item>(value).unwrap();
        let button = |id: u64, left: &str, hold: bool| {
            let mut item = node(serde_json::json!({"id":id,"tag":"button","children":[],
                "attrs":{"events":"click","absolute":"1","left":left,"top":"60","width":"40","height":"20"}}));
            if hold {
                item.attrs.insert("holdFocus".into(), "1".into());
            }
            item
        };
        let mut tree = Tree::default();
        tree.apply(Patch {
            put: vec![
                node(serde_json::json!({"id":0,"tag":"root","attrs":{},"children":[1,2,3]})),
                node(serde_json::json!({"id":1,"tag":"input","children":[],
                    "attrs":{"value":"bark","width":"200","height":"24"}})),
                button(2, "10", true),
                button(3, "100", false),
            ],
            drop: vec![],
        });
        let mut rt = Runtime::new(tree, view, (320., 240.), Env::new(false, 2.));
        rt.frame(1. / 60.);
        fn press(rt: &mut Runtime<Tree>, x: f32, y: f32, moved: bool) -> Vec<String> {
            if moved {
                rt.pointer_move(x, y);
                rt.frame(1. / 60.);
            }
            rt.pointer_down(x, y);
            rt.frame(1. / 60.);
            rt.pointer_up(x, y);
            for _ in 0..4 {
                rt.frame(1. / 60.);
            }
            std::mem::take(&mut *rt.state.sent.borrow_mut())
        }
        let (x, y) = rt.find("1").unwrap();
        press(&mut rt, x, y, true);
        assert!(rt.state.edits[&1].focused);
        // The press is heard and the field has the keyboard again when it is over.
        assert!(press(&mut rt, 30., 70., true).contains(&"click 2".to_owned()));
        assert!(rt.state.edits[&1].focused);
        // Again where the pointer rests, as on the next row's button once this one's row is gone.
        assert!(press(&mut rt, 30., 70., false).contains(&"click 2".to_owned()));
        assert!(rt.state.edits[&1].focused);
        // Any other button takes the keyboard, as a `<button>` does.
        assert!(press(&mut rt, 120., 70., true).contains(&"click 3".to_owned()));
        assert!(!rt.state.edits[&1].focused);
    }

    #[test]
    fn a_slider_dropped_while_it_is_dragged_lets_the_drag_end_quietly() {
        use super::super::{Patch, Tree, view};
        use rune::{Env, Runtime};
        let node = |value: serde_json::Value| serde_json::from_value::<Item>(value).unwrap();
        for class in ["settings-slider", "te-dial", "te-pad"] {
            let mut tree = Tree::default();
            tree.apply(Patch {
                put: vec![
                    node(json!({"id":0,"tag":"root","attrs":{},"children":[1]})),
                    node(json!({"id":1,"tag":"input","children":[],
                        "attrs":{"class":class,"range":"50","width":"200","height":"40"}})),
                ],
                drop: vec![],
            });
            let mut rt = Runtime::new(tree, view, (320., 240.), Env::new(false, 2.));
            rt.frame(1. / 60.);
            rt.pointer_move(100., 20.);
            rt.pointer_down(100., 20.);
            rt.frame(1. / 60.);
            rt.pointer_move(120., 20.);
            rt.frame(1. / 60.);
            rt.state.apply(Patch {
                put: vec![node(json!({"id":0,"tag":"root","attrs":{},"children":[]}))],
                drop: vec![1],
            });
            rt.pointer_move(140., 24.);
            rt.frame(1. / 60.);
            rt.pointer_up(140., 24.);
            rt.frame(1. / 60.);
            assert!(rt.state.dial.is_none(), "{class}");
        }
    }

    #[test]
    fn the_wheel_over_a_slider_scrolls_the_page_and_turns_only_a_dial() {
        use super::super::{Patch, Tree, view};
        use rune::{Env, Runtime};
        let node = |value: serde_json::Value| serde_json::from_value::<Item>(value).unwrap();
        let scrolled = |class: &str| {
            let mut tree = Tree::default();
            tree.apply(Patch {
                put: vec![
                    node(serde_json::json!({"id":0,"tag":"root","attrs":{},"children":[1]})),
                    node(serde_json::json!({"id":1,"tag":"div","children":[2,3],
                        "attrs":{"scroll":"1","width":"200","height":"100"}})),
                    node(serde_json::json!({"id":2,"tag":"input","children":[],
                        "attrs":{"class":class,"range":"50","width":"200","height":"40"}})),
                    node(serde_json::json!({"id":3,"tag":"div","children":[],
                        "attrs":{"width":"200","height":"400"}})),
                ],
                drop: vec![],
            });
            let mut rt = Runtime::new(tree, view, (320., 240.), Env::new(false, 2.));
            rt.frame(1. / 60.);
            let before = rt.find("2").unwrap().1;
            rt.pointer_move(100., 20.);
            rt.wheel_event(rune::WheelEvent::new(0., -60.).at(100., 20.));
            for _ in 0..30 {
                rt.frame(1. / 60.);
            }
            rt.find("2").map(|at| at.1) != Some(before)
        };
        assert!(scrolled("settings-slider"));
        assert!(!scrolled("te-dial"));
    }

    #[test]
    fn native_edits_can_outrun_or_coalesce_their_acknowledgements() {
        let mut echoes = Echoes::default();
        for word in ["a", "ap", "app"] {
            echoes.record(word)
        }
        assert!(echoes.accept("a"));
        assert!(echoes.accept("app"));
        assert!(!echoes.accept("ap"));
        echoes.record("appl");
        assert!(!echoes.accept("apple.com"));
        assert!(!echoes.accept("appl"));
        // There and back again, acknowledged as no change at all: both echoes are spent.
        for word in ["a", ""] {
            echoes.record(word)
        }
        echoes.settle("");
        assert!(!echoes.accept("a"));
        // A value never typed leaves what is still waiting alone.
        echoes.record("b");
        echoes.settle("z");
        assert!(echoes.accept("b"));
    }

    #[test]
    fn a_value_the_host_sets_after_typing_went_there_and_back_is_taken() {
        let attrs = json!({"value":"","width":"200","height":"24"});
        let mut rt = planted("input", attrs, (0.5, 0.5));
        let again = |value: &str| super::super::Patch {
            put: vec![
                serde_json::from_value::<Item>(json!({"id":1,"tag":"input","children":[],
                    "attrs":{"value":value,"width":"200","height":"24"}}))
                .unwrap(),
            ],
            drop: vec![],
        };
        press(&mut rt, key(Key::Text("a".into())));
        press(&mut rt, key(Key::Backspace));
        // The host coalesced both keystrokes into its old value, then sets "a" itself.
        rt.state.apply(again(""));
        settle(&mut rt);
        rt.state.apply(again("a"));
        settle(&mut rt);
        assert_eq!(rt.state.edits[&1].text, "a");
    }
}
