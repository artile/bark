//! Chromium pages beside WebKit's, through the Chromium Embedded Framework (CEF), in a build with the
//! `chromium` feature.
//!
//! A Chromium page is a windowed CEF browser in a container owned by the native host.
//! AppKit, Win32 and X11 handle window placement and focus. The shell
//! speaks to it with the commands and events every page has (`transport.ts`). Every command meant for
//! Chromium names `engine: "chromium"`, and only those reach here; every line said from here names it
//! too, so the shell never takes an event, an answer or a download of Chromium's for WebKit's. A page's
//! id is the shell's, and a download's is Chromium's own. What a page is asked that only its renderer
//! knows (a script's value, a picture of it) goes through the DevTools protocol, which the browser
//! process speaks without code of ours in the renderer.
//!
//! Installed macOS builds use sandboxed helper apps beside the framework. Workspace builds
//! run helpers from the same executable (`child`). CEF shares Rune's main event thread.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::{DirectCommand, install, parse_direct, run_direct};
#[cfg(target_os = "macos")]
use macos::*;
#[cfg(not(target_os = "macos"))]
pub mod desktop;
#[cfg(not(target_os = "macos"))]
use desktop::*;

mod blocking;
mod command;
mod extensions;
mod popups;
mod sound;
mod tabs;

use cef::*;
use command::{Command, Envelope};
use serde_json::{Value, json};
use std::ffi::{CStr, CString, c_char};
use std::{
    cell::{Cell, RefCell},
    collections::{BTreeSet, HashMap, HashSet, VecDeque},
    ffi::c_void,
    path::PathBuf,
    rc::Rc,
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
    time::{Duration, Instant},
};

/// Whether this is the smoke run (`BARK_TRIAL_SMOKE=1`, which only its launcher sets): the one switch for
/// what the smoke run's checks need of the host, as `smokeRun` is in `Headless.swift`.
fn smoke_run() -> bool {
    static SMOKE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *SMOKE.get_or_init(|| std::env::var("BARK_TRIAL_SMOKE").as_deref() == Ok("1"))
}

#[cfg(not(target_os = "windows"))]
fn sandbox_info() -> *mut c_void {
    std::ptr::null_mut()
}

/// Runs Chromium's helper process this is, when it is one (`--type=…`), and gives its exit code.
pub fn child() -> Option<i32> {
    if !std::env::args().any(|arg| arg.starts_with("--type=")) {
        return None;
    }
    if !load() {
        return Some(1);
    }
    let args = args::Args::new();
    let mut app = BarkApp::new();
    Some(execute_process(
        Some(args.as_main_args()),
        Some(&mut app),
        sandbox_info().cast(),
    ))
}

/// Whether Chromium was shut down (`shutdown`): nothing of it is called after.
static SHUT: AtomicBool = AtomicBool::new(false);

extern "C" fn run_boxed(context: *mut c_void) {
    // SAFETY: `context` is the box `later` or `on_main` leaked, run once.
    let work = unsafe { Box::from_raw(context.cast::<Box<dyn FnOnce()>>()) };
    work();
}

/// Runs `work` on the main thread after `delay_ms`, asked from the main thread: what it holds never
/// crosses to another.
fn later(delay_ms: i64, work: Box<dyn FnOnce()>) {
    debug_assert!(
        on_main_thread(),
        "`later` is the main thread's; use `on_main`"
    );
    dispatch(delay_ms, Box::into_raw(Box::new(work)).cast(), run_boxed);
}

/// Runs `work` on the main thread, asked from any thread (CEF's network thread asks this way).
fn on_main(work: Box<dyn FnOnce() + Send>) {
    let work: Box<dyn FnOnce()> = work;
    dispatch(0, Box::into_raw(Box::new(work)).cast(), run_boxed);
}

/// The browser and callback of a server's sign-in, taken from Chromium's network thread, where it asks
/// (`auth_credentials`), to the main thread, where its page is.
struct SignInCrossing(Browser, AuthCallback);

// SAFETY: a `Browser` and an `AuthCallback` are CEF's reference-counted objects, whose counts are atomic
// and whose methods CEF lets any thread of the browser process call; nothing else crosses in this.
unsafe impl Send for SignInCrossing {}

impl SignInCrossing {
    /// What crossed. A closure that calls this holds the whole `SignInCrossing`, which is `Send`, rather
    /// than its fields alone, which are not.
    fn into_inner(self) -> (Browser, AuthCallback) {
        (self.0, self.1)
    }
}

/// The latest of the pumps CEF asked for: each ask replaces the one before, as `cefclient`'s timer does.
static PUMP_TICKET: AtomicU64 = AtomicU64::new(0);

/// Does CEF's work after `delay_ms`, in place of any pump asked for before, from any thread.
fn schedule_pump(delay_ms: i64) {
    extern "C" fn due(context: *mut c_void) {
        if context as u64 == PUMP_TICKET.load(Ordering::Acquire) {
            pump();
        }
    }
    let delay = delay_ms.clamp(0, PUMP_MS);
    let ticket = PUMP_TICKET.fetch_add(1, Ordering::AcqRel).wrapping_add(1);
    dispatch(delay, ticket as usize as *mut c_void, due);
    WORK.ask(delay);
}

/// When CEF last asked for its work to be done, for a wait on the main thread that does it itself
/// (`shutdown`), where the main queue `schedule_pump` dispatches to does not turn: CEF asks from whichever
/// of its threads finished something (a browser closed, cookies written), and the wait wakes for it.
struct WorkAsked {
    due: std::sync::Mutex<Option<Instant>>,
    asked: std::sync::Condvar,
}

static WORK: WorkAsked = WorkAsked {
    due: std::sync::Mutex::new(None),
    asked: std::sync::Condvar::new(),
};

impl WorkAsked {
    fn ask(&self, delay_ms: i64) {
        let due = Instant::now() + Duration::from_millis(delay_ms.max(0).unsigned_abs());
        if let Ok(mut held) = self.due.lock() {
            *held = Some(held.map_or(due, |earlier| earlier.min(due)));
            self.asked.notify_all();
        }
    }

    /// Waits until CEF's work is due, or `idle` passes with none asked for, or `until`: whichever is first.
    fn wait(&self, idle: Duration, until: Instant) {
        let Ok(mut held) = self.due.lock() else {
            return;
        };
        let give_up = (Instant::now() + idle).min(until);
        loop {
            let now = Instant::now();
            if held.is_some_and(|due| due <= now) {
                *held = None;
                return;
            }
            let wake = held.map_or(give_up, |due| due.min(give_up));
            if now >= wake {
                return;
            }
            match self.asked.wait_timeout(held, wake - now) {
                Ok((next, _)) => held = next,
                Err(_) => return,
            }
        }
    }
}

#[cfg(test)]
mod work_tests {
    use super::*;

    fn asked() -> WorkAsked {
        WorkAsked {
            due: std::sync::Mutex::new(None),
            asked: std::sync::Condvar::new(),
        }
    }

    #[test]
    fn wakes_as_soon_as_cef_asks_from_another_thread() {
        let work = std::sync::Arc::new(asked());
        let asking = work.clone();
        let start = Instant::now();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(20));
            asking.ask(0);
        });
        work.wait(Duration::from_secs(5), start + Duration::from_secs(5));
        let waited = start.elapsed();
        assert!(waited >= Duration::from_millis(20) && waited < Duration::from_secs(2), "{waited:?}");
    }

    #[test]
    fn waits_for_work_asked_later_and_no_longer_than_it_may() {
        let work = asked();
        let start = Instant::now();
        work.ask(30);
        work.wait(Duration::from_secs(5), start + Duration::from_secs(5));
        assert!(start.elapsed() >= Duration::from_millis(30));
        // Nothing asked: the idle fallback, or the deadline, whichever is first.
        let start = Instant::now();
        work.wait(Duration::from_millis(15), start + Duration::from_secs(5));
        let idle = start.elapsed();
        assert!(idle >= Duration::from_millis(15) && idle < Duration::from_secs(2), "{idle:?}");
        let start = Instant::now();
        work.wait(Duration::from_secs(5), start + Duration::from_millis(10));
        assert!(start.elapsed() < Duration::from_secs(2));
    }
}

/// Does CEF's work on the main thread, while nothing else does it (`shutdown`), whenever CEF asks for it,
/// until `done` or `until`. CEF says when it wants its work done (`on_schedule_message_pump_work`), but
/// not that what the wait is for happened: that is looked at after each turn of its work. `idle` is the
/// longest a turn waits without being asked, as the pump's own beat does work CEF never asked for.
fn work_until(until: Instant, idle: Duration, done: impl Fn() -> bool) {
    while !done() && Instant::now() < until {
        shutdown_work();
        if done() {
            return;
        }
        WORK.wait(idle, until);
    }
}

thread_local! {
    static PUMPING: Cell<bool> = const { Cell::new(false) };
    /// CEF asked for its work while it was being done: it is done again right after.
    static AGAIN: Cell<bool> = const { Cell::new(false) };
}

/// The work CEF asked for, done on the main thread, and never inside itself.
fn pump() {
    if SHUT.load(Ordering::Acquire) {
        return;
    }
    if PUMPING.with(|pumping| pumping.replace(true)) {
        AGAIN.with(|again| again.set(true));
        return;
    }
    // A press is said before the work that brings the page's click it begins.
    #[cfg(target_os = "linux")]
    bark_desktop::poll_presses();
    do_message_loop_work();
    #[cfg(target_os = "linux")]
    desktop::drain_events();
    PUMPING.with(|pumping| pumping.set(false));
    if AGAIN.with(|again| again.replace(false)) {
        schedule_pump(0);
    }
}

/// The longest CEF waits for its work while it has any, as `cefclient`'s pump does.
const PUMP_MS: i64 = 1000 / 30;

/// Whether Chromium has anything under way that its work moves along: a page, one being made or closed,
/// a download, or a request of the shell's.
fn busy() -> bool {
    PENDING.with(Cell::get) > 0
        || with(|state| {
            !state.pages.is_empty()
                || !state.making.is_empty()
                || !state.closing.is_empty()
                || !state.parked.is_empty()
                || !state.downloads.is_empty()
                || !state.held.is_empty()
                || !state.sweepers.is_empty()
        })
        .unwrap_or(false)
}

/// Keeps the pump going while Chromium is busy, at `PUMP_MS`, beside the work CEF schedules.
fn heartbeat() {
    if SHUT.load(Ordering::Acquire) || !busy() {
        BEATING.with(|beating| beating.set(false));
        return;
    }
    pump();
    later(PUMP_MS, Box::new(heartbeat));
}
thread_local!(static BEATING: Cell<bool> = const { Cell::new(false) });

/// Starts the heartbeat, when it is not going.
fn beat() {
    if !BEATING.with(|beating| beating.replace(true)) {
        later(0, Box::new(heartbeat));
    }
}

#[cfg(all(target_os = "macos", not(test)))]
unsafe extern "C" {
    fn bark_stdout_write_line(bytes: *const u8, len: usize);
}

fn emit(tag: &str, id: i64, mut fields: Value) {
    if let Value::Object(map) = &mut fields {
        map.insert("_tag".into(), tag.into());
        map.insert("id".into(), id.into());
        map.insert("engine".into(), "chromium".into());
    }
    #[cfg(all(target_os = "macos", not(test)))]
    {
        let line = fields.to_string();
        // SAFETY: `line` lives for the duration of the synchronous write under Swift's stdout lock.
        unsafe { bark_stdout_write_line(line.as_ptr(), line.len()) };
    }
    #[cfg(not(all(target_os = "macos", not(test))))]
    {
        use std::io::Write;
        let mut out = std::io::stdout().lock();
        let _ = writeln!(out, "{fields}");
        let _ = out.flush();
    }
}

fn reply(serial: i64, result: Result<Value, String>) {
    match result {
        Ok(value) => emit("Result", serial, json!({ "value": value })),
        Err(error) => emit("Result", serial, json!({ "value": null, "error": error })),
    }
}

thread_local!(static PENDING: Cell<usize> = const { Cell::new(0) });

/// A request of the shell's, answered exactly once: one let go unanswered answers that it failed.
pub(crate) struct Pending {
    pub(crate) serial: i64,
    answered: Cell<bool>,
}

impl Pending {
    fn new(serial: i64) -> Self {
        PENDING.with(|pending| pending.set(pending.get() + 1));
        beat();
        Pending {
            serial,
            answered: Cell::new(false),
        }
    }

    pub(crate) fn answer(&self, result: Result<Value, String>) {
        if !self.answered.replace(true) {
            PENDING.with(|pending| pending.set(pending.get().saturating_sub(1)));
            reply(self.serial, result);
        }
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        self.answer(Err("Chromium let the request go".into()));
    }
}

/// Work to do once, as soon as the queue gets to it, when CEF says it is done or lets go of what was to
/// say so.
struct Then(RefCell<Option<Box<dyn FnOnce()>>>);

impl Then {
    fn new(work: impl FnOnce() + 'static) -> Self {
        Then(RefCell::new(Some(Box::new(work))))
    }

    fn run(&self) {
        if let Some(work) = self.0.borrow_mut().take() {
            later(0, work);
        }
    }
}

impl Drop for Then {
    fn drop(&mut self) {
        self.run();
    }
}

/// The container the native host lent a page (Swift's `passRetained`, a reference of its own), which Rust
/// holds until Chromium is done with it and then gives back, exactly once: only `into_raw` lets go of it,
/// which `release` and a popup's `give_back` call, and it is neither `Clone` nor `Copy`, so nothing can give
/// it back twice (Swift's `takeRetainedValue` would then free a view still in use). What only reaches into
/// it (placing a browser there, taking Chromium's view out) takes its `View`. One dropped without being
/// given back stays retained, as it did before Chromium shut down.
pub(crate) struct Container(*mut c_void);

impl Container {
    /// Takes the container the host lent.
    ///
    /// # Safety
    /// `view` is a container the host lent with a reference of its own (`passRetained`), which no other
    /// `Container` holds: this one is the only one to give it back.
    pub(crate) unsafe fn lent(view: *mut c_void) -> Self {
        Container(view)
    }

    /// The container as a handle, which gives nothing back.
    pub(crate) fn view(&self) -> View {
        View(self.0)
    }

    /// Lets go of the container, for the host to take its reference back: the one place it is given back.
    pub(crate) fn into_raw(self) -> *mut c_void {
        self.0
    }
}

/// A page's container as a handle, while a `Container` holds it.
#[derive(Clone, Copy)]
pub(crate) struct View(*mut c_void);

impl View {
    pub(crate) fn child(self) -> WindowInfo {
        // Use the embedded browser style for native child windows. The Chrome
        // runtime expects a tab strip and a Chrome-owned top-level window.
        let info = WindowInfo {
            #[cfg(not(target_os = "macos"))]
            runtime_style: RuntimeStyle::ALLOY,
            ..Default::default()
        };
        info.set_as_child(
            self.handle(),
            &Rect {
                x: 0,
                y: 0,
                width: 1,
                height: 1,
            },
        )
    }

    pub(crate) fn handle(self) -> sys::cef_window_handle_t {
        #[cfg(target_os = "macos")]
        {
            self.0.cast()
        }
        #[cfg(target_os = "linux")]
        {
            self.0 as u64
        }
        #[cfg(target_os = "windows")]
        {
            sys::HWND(self.0.cast())
        }
    }

    pub(crate) fn as_ptr(self) -> *mut c_void {
        self.0
    }
}

/// Closes the browser `key`, which is closing: Chromium is told, and its view goes unless the close
/// already took it (CEF may close the browser, and Swift get its container back, before `close_browser`
/// returns).
fn close(browser: &Browser, key: i32, view: Option<View>) {
    if let Some(host) = browser.host() {
        host.close_browser(1);
    }
    let open = with(|state| state.closing.contains_key(&key)).unwrap_or(false);
    if let Some(view) = view.filter(|_| open) {
        teardown(view);
    }
}

/// How a page got where it is among its Back and Forward (`step` in `transport.ts`): where it is, and the
/// address of each entry, which tells a step along them from a new one.
#[derive(Default, Clone, Debug, PartialEq)]
struct Trail {
    index: i32,
    total: i32,
    urls: Vec<String>,
}

/// What to do with the DevTools protocol's answer to a message a page sent.
type Answer = Box<dyn FnOnce(i64, Result<Value, String>)>;

/// The search the shell last asked of a page: what it found is told under its request.
#[derive(Default)]
struct Search {
    text: String,
    request: i64,
    /// The match Chromium last said is the active one, counted from 1.
    active: i32,
    /// How many matches there are, once Chromium has finished counting.
    matches: Option<i32>,
    /// Whether it goes toward the end of the page.
    forward: bool,
    /// Whether it was stepped to its first match: Chromium counts a page that is not in the key window
    /// without making any match the active one.
    stepped: bool,
}

struct Page {
    browser: Browser,
    /// Its container, until the page goes (`dispose`) and the container waits with its closing browser.
    container: Option<Container>,
    /// Its Back and Forward as last told.
    trail: Trail,
    loading: bool,
    /// The load that failed: the end of it is said as that, not as a finish. A later document at another
    /// address clears it, so a load another cut short does not keep the next from finishing, and so does
    /// any document after a load that was only stopped (`aborted`), which shows no page of its failure.
    failed: Option<Failure>,
    /// How many documents it has committed, to tell an address change of a new document from one in it.
    commits: u64,
    url: String,
    /// Where its main frame is going, from when it starts until it commits.
    navigating: Option<String>,
    /// Whether the shell sent it anywhere yet: until then it shows nothing, and says nothing.
    navigated: bool,
    /// Whether it asked to close (`window.close()`), which is said to the shell once.
    close_asked: bool,
    /// The shell closes it as a person would (`tryClose`): a `beforeunload` that asks to stay asks the
    /// shell (`Leave`), and the close, once the page may go, is said as `Close`.
    trying_close: bool,
    /// What Chromium waits on while the page hangs (`Unresponsive`), until the shell answers (`hang`) or
    /// the page answers again.
    unresponsive: Option<UnresponsiveProcessCallback>,
    /// The search the shell last asked of it.
    find: Search,
    /// The isolated worlds made in its document, by the shell's number for each.
    worlds: HashMap<i64, i64>,
    /// The profile it is in, whose downloads and data are its.
    profile: String,
    /// When the person last answered its question about another app: until `EXTERNAL_QUIET_MS` after,
    /// it asks none, as a page that asks again as soon as it hears no would ask forever.
    external_answered: Option<Instant>,
    /// The pictures asked of it after the one Chromium is taking (`capture`), or none while it takes none.
    /// Those still waiting when it goes are answered that they failed.
    captures: Option<VecDeque<(Rc<Pending>, Option<f64>)>>,
    /// The identifiers of the blocking scripts its documents run (`install_blocking`), while it has them.
    blocking_scripts: Vec<String>,
    /// A one-shot, isolated session storage handoff, removed on the first commit.
    session_script: Option<String>,
    /// CEF needs a document before its DevTools agent can install a preload.
    preparing_session: Option<(String, Pending)>,
    /// Monotonic generation bumped when preparing or cancelling a one-shot session script so an
    /// in-flight installation callback that finishes after cancellation removes its script instead.
    session_script_gen: u64,
    /// Whether a `Page.enable` / `Page.addScriptToEvaluateOnNewDocument` call is in flight.
    session_script_installing: bool,
    /// Whether a `Page.removeScriptToEvaluateOnNewDocument` cancellation call is in flight.
    session_script_removing: bool,
    /// Cancellation requests waiting for an in-flight installation or removal to settle.
    session_script_cancels: Vec<Pending>,
    /// The sites its profile paused blocking on, as its blocking scripts were made to skip them.
    blocking_paused: Vec<String>,
    /// Whether it is changing that script now, and whether the script changed again meanwhile: one change
    /// at a time, so none is added twice or left behind.
    blocking_busy: bool,
    blocking_again: bool,
    /// A reload asked for while it changed the script (`fromOrigin` or not), made once the new one is in:
    /// pausing blocking on a site reloads the page, which must run without the script.
    blocking_reload: Option<bool>,
    /// Whether the shell has it drawn dark (`AutoDark`), which its frames in other processes are told too.
    dark: bool,
    /// Whether the current document already draws a dark surface (`dark-page.ts`), so Chromium's
    /// `Emulation.setAutoDarkModeOverride` backs off instead of double-darkening it.
    native_dark: bool,
    /// Whether Bark turned on attaching its frames in other processes (`frames_auto_attach`), whose
    /// sessions it hears come and go from then on. Chromium announces a frame once while it stays on.
    attaching: bool,
    /// The DevTools sessions of its frames in other processes (`Target.attachedToTarget`) while attached.
    frames: HashSet<String>,

    /// The commits count of the document that last emitted a non-empty favicon, so the `Finish`
    /// fallback skips work once an earlier pass already delivered one.
    icon_commit: Option<u64>,
    /// The commits count of an in-flight favicon request, so `Finish` does not duplicate work while
    /// an earlier `on_title_change` or `on_favicon_urlchange` request is already resolving.
    icon_pending: Option<u64>,
    /// The commits count of the document that already ran the early `<head>` icon probe on title
    /// arrival, so repeated `document.title` mutations do not re-evaluate `ICON_SCRIPT`.
    icon_early_tried: Option<u64>,
    /// The `(commits, first_url)` last requested for this document, so `on_favicon_urlchange` at
    /// `window.onload` skips re-fetching the exact same URL while still applying dynamic SPA changes.
    icon_url: Option<(u64, String)>,

    _observer: Option<Registration>,
}

/// A page the shell asked for that Chromium has not made yet: waiting for Chromium's context, or made
/// and not yet given (`on_after_created`).
struct Making {
    container: Container,
    profile: String,
    /// The store, scripts and kind the shell made it with (`Command::Create`).
    store: Option<String>,
    media_script: Option<String>,
    isolated_script: Option<String>,
    popup: bool,
    /// Given to Chromium to make.
    submitted: bool,
    /// The shell let it go meanwhile: it closes as it is made.
    dropped: bool,
    /// Where the shell sent it before Chromium made it: it is made there, or goes there once made.
    url: Option<String>,
    /// It was made at the address the shell sent it to.
    sent: bool,
}

/// A main frame's load that failed, at `url`.
struct Failure {
    url: String,
    /// Stopped (`ERR_ABORTED`) rather than failed: Chromium shows nothing for it, so the next document,
    /// even at the same address (a reload), is not its error page.
    aborted: bool,
}

/// Chromium's error for a load that was stopped, or replaced by another.
const ERR_ABORTED: i32 = -3;

/// A question a page waits on, until the shell answers it with its serial (`transport.ts`).
enum Question {
    SignIn(AuthCallback),
    Trust(Callback),
    Media(MediaAccessCallback, u32),
    /// A prompt, with CEF's id for it, which it names when the prompt is gone without an answer.
    Prompt(PermissionPromptCallback, u64),
    External(String),
    /// "Leave site?" as the shell closes the page (`tryClose`): `true` leaves.
    Leave(JsdialogCallback),
}

/// What a download does next, done once the state is let go, since CEF may call back into it.
#[derive(Debug, PartialEq)]
enum Step<B, I> {
    /// It is written to the path the shell chose.
    Place(B, String),
    /// What waits to hear where it goes is let go unanswered, which is how CEF cancels it before then.
    Let(B),
    Cancel(I),
    Pause(I),
    Resume(I),
}

/// One download's own state, from the first word of it Chromium says (`on_before_download` and
/// `on_download_updated` come in either order) to its end. `B` waits to hear where it goes, and `I`
/// pauses, resumes and cancels it.
struct Flow<B, I> {
    before: Option<B>,
    item: Option<I>,
    /// Chromium was told where it goes, and writes it there until it is cancelled through `item`.
    placed: bool,
    cancelled: bool,
    /// A pause or resume the shell asked for before Chromium gave what does it.
    paused: Option<bool>,
}

impl<B, I> Default for Flow<B, I> {
    fn default() -> Self {
        Flow {
            before: None,
            item: None,
            placed: false,
            cancelled: false,
            paused: None,
        }
    }
}

impl<B, I: Clone> Flow<B, I> {
    /// Chromium waits to hear where the download goes.
    fn before(&mut self, callback: B) -> Vec<Step<B, I>> {
        if self.cancelled {
            return vec![Step::Let(callback)];
        }
        self.before = Some(callback);
        vec![]
    }

    /// Chromium gave what pauses, resumes and cancels it: what the shell asked of it before is done now.
    fn item(&mut self, callback: I) -> Vec<Step<B, I>> {
        let first = self.item.replace(callback.clone()).is_none();
        if !first {
            return vec![];
        }
        if self.cancelled {
            return vec![Step::Cancel(callback)];
        }
        match self.paused.take() {
            Some(true) => vec![Step::Pause(callback)],
            Some(false) => vec![Step::Resume(callback)],
            None => vec![],
        }
    }

    /// The shell chose where it goes.
    fn to(&mut self, path: String) -> Vec<Step<B, I>> {
        if self.cancelled {
            return vec![];
        }
        let Some(before) = self.before.take() else {
            return vec![];
        };
        self.placed = true;
        vec![Step::Place(before, path)]
    }

    /// The shell does not want it.
    fn cancel(&mut self) -> Vec<Step<B, I>> {
        if std::mem::replace(&mut self.cancelled, true) {
            return vec![];
        }
        let mut steps = Vec::new();
        if let Some(before) = self.before.take() {
            steps.push(Step::Let(before));
        }
        if let Some(item) = &self.item {
            steps.push(Step::Cancel(item.clone()));
        }
        steps
    }

    /// The shell paused it, or resumed it.
    fn pause(&mut self, pause: bool) -> Vec<Step<B, I>> {
        if self.cancelled {
            return vec![];
        }
        match &self.item {
            Some(item) if pause => vec![Step::Pause(item.clone())],
            Some(item) => vec![Step::Resume(item.clone())],
            None => {
                self.paused = Some(pause);
                vec![]
            }
        }
    }
}

type DownloadStep = Step<BeforeDownloadCallback, DownloadItemCallback>;

/// A download, by Chromium's id for it, from the first word of it until it ends.
#[derive(Default)]
struct Download {
    flow: Flow<BeforeDownloadCallback, DownloadItemCallback>,
    /// The shell was told of it (`Download`), and is told how it ends.
    announced: bool,
    profile: String,
    /// The browser it came from, by CEF's identifier: one the shell lets go meanwhile is kept until it
    /// ends (`parked`).
    browser: Option<i32>,
}

fn run_steps(steps: Vec<DownloadStep>) {
    for step in steps {
        match step {
            Step::Place(before, path) => before.cont(Some(&CefString::from(path.as_str())), 0),
            Step::Let(before) => drop(before),
            Step::Cancel(item) => item.cancel(),
            Step::Pause(item) => item.pause(),
            Step::Resume(item) => item.resume(),
        }
    }
}

#[derive(Default)]
struct State {
    pages: HashMap<i64, Page>,
    /// Each browser's page, by CEF's identifier for it.
    ids: HashMap<i32, i64>,
    /// The pages asked for and not made yet.
    making: HashMap<i64, Making>,
    /// The order pages waiting for Chromium's context were asked for in.
    queue: Vec<i64>,
    /// Browsers on their way out, by CEF's identifier, with the page each was and its container, which
    /// is given back once the browser is gone (`on_before_close`).
    closing: HashMap<i32, (i64, Option<Container>)>,
    /// Each profile's request context: its cookies, cache and storage.
    contexts: HashMap<String, RequestContext>,
    cookie_feeds: HashMap<String, Rc<RefCell<CookieFeed>>>,
    /// Where persistent profiles keep their data, under the folder CEF was started with.
    root: PathBuf,
    next_message: i32,
    /// What each DevTools message sent waits to do with its answer, by the message's id, with the browser
    /// it went to (CEF's identifier) and the shell's page that browser is (0 for a sweeper's).
    answers: HashMap<i32, (i32, i64, Answer)>,
    /// Whether Chromium's context is up: a browser made before is not made (`on_context_initialized`).
    ready: bool,
    /// What the shell asked of a session before then, done as it is.
    held: Vec<Envelope>,
    /// The questions pages wait on, by serial, with the page that asked.
    questions: HashMap<i64, (i64, Question)>,
    last_question: i64,
    downloads: HashMap<u32, Download>,
    /// Downloads that ended: what Chromium says of one after is not heard.
    ended: HashSet<u32>,
    /// Downloads the shell started (`download`), by the browser and address they started in: those are
    /// no page's.
    starting: Vec<(i32, String)>,
    /// The id the next download that never began is given, from `REFUSED_DOWNLOADS`.
    refused: i64,
    /// Each profile's known origins (`Known`), from when its request context is made.
    known: HashMap<String, Known>,
    /// The sweepers made, by their id (`SWEEPERS`), until they close.
    sweepers: HashMap<i64, Sweeper>,
    next_sweeper: i64,
    /// Browsers the shell let go while a download of theirs was arriving, by CEF's identifier, with the
    /// shell's id the page had and its view: kept, on a blank page, until their downloads end
    /// (`unpark`), as Chromium stops telling of a download once the browser it came from is gone.
    parked: HashMap<i32, (i64, Browser, Option<Container>)>,
    /// Browsers running their `unload` as they close (`dispose` with `unload`), by CEF's identifier, until
    /// they are gone or have had `UNLOAD_GIVE_UP_MS`: closed at once if Chromium shuts down first.
    unloading: HashMap<i32, Browser>,
    /// The dialogs pages wait on, by the token Swift answers with, with the page that showed each.
    #[cfg(target_os = "macos")]
    dialogs: HashMap<u64, (i64, JsdialogCallback)>,
    #[cfg(target_os = "macos")]
    next_dialog: u64,
}

thread_local!(static STATE: RefCell<Option<State>> = const { RefCell::new(None) });

fn with<R>(f: impl FnOnce(&mut State) -> R) -> Option<R> {
    STATE.with(|state| state.borrow_mut().as_mut().map(f))
}

/// The shell's page that `browser` is, while it is the shell's.
fn page_of(browser: Option<&mut Browser>) -> Option<i64> {
    let id = browser?.identifier();
    with(|state| state.ids.get(&id).copied()).flatten()
}

/// The page, once the shell sent it somewhere: what Chromium does before (its empty first document) is
/// not the shell's to hear.
fn shown_page(browser: Option<&mut Browser>) -> Option<i64> {
    let id = page_of(browser)?;
    with(|state| state.pages.get(&id).is_some_and(|page| page.navigated))
        .unwrap_or(false)
        .then_some(id)
}

mod lifecycle;
use lifecycle::*;
mod pages;
use pages::*;
mod scripts;
use scripts::*;
mod devtools;
use devtools::*;
mod agent;
use agent::*;
mod sessions;
use sessions::*;
mod questions;
use questions::*;
mod downloads;
use downloads::*;
mod cookies;
use cookies::*;
mod app;
use app::*;
mod handlers;
use handlers::*;
pub use lifecycle::shutdown;

#[cfg(test)]
mod tests {
    use super::{
        DISABLED_FEATURES, Flow, ON_REQUEST, PROFILE_PREFS, SECURITY_COMPONENTS, SWITCHES, Step,
        Trail, certificate_error, host_of, level, main_frame_site, origin_of, same_site, sent_to,
        step,
    };
    use serde_json::json;

    #[test]
    fn safe_browsing_lists_are_not_held_back() {
        // In Chromium 158 `disable-background-networking` is what stops Safe Browsing's list updates.
        assert!(!SWITCHES.contains(&"disable-background-networking"));
        assert!(!DISABLED_FEATURES.iter().any(|f| f.contains("SafeBrowsing")));
    }

    #[test]
    fn googles_other_services_stay_off() {
        for switch in [
            "disable-sync",
            "disable-domain-reliability",
            "metrics-recording-only",
        ] {
            assert!(SWITCHES.contains(&switch), "{switch}");
        }
        for feature in [
            "OptimizationHints",
            "MediaRouter",
            "AutofillServerCommunication",
        ] {
            assert!(DISABLED_FEATURES.contains(&feature), "{feature}");
        }
        // Its periodic check would fetch every component Chromium registers.
        assert!(
            ON_REQUEST.contains("initial-delay=31536000") && ON_REQUEST.contains("disable-pings")
        );
        // Chromium 158 has no `Translate` feature, and ignores a feature it does not know: Translate is
        // off by Chrome's own setting, which the smoke run reads back from Chromium.
        assert!(PROFILE_PREFS.contains(&("translate.enabled", false)));
    }

    #[test]
    fn hidden_tabs_keep_five_frames() {
        assert!(DISABLED_FEATURES.contains(&"ScalableFrameEviction"));
    }

    #[test]
    fn a_feature_chromium_158_has_no_more_is_not_named() {
        // Gone from Chromium: its CT log list comes with PKI metadata, which Bark now keeps current.
        assert!(!DISABLED_FEATURES.contains(&"CertificateTransparencyComponentUpdater"));
        assert!(!DISABLED_FEATURES.contains(&"Translate"));
    }

    #[test]
    fn the_security_components_are_asked_for_by_their_ids() {
        let names: Vec<_> = SECURITY_COMPONENTS.iter().map(|(_, name)| *name).collect();
        assert_eq!(names, ["CRLSet", "PKI metadata", "File type policies"]);
        for (id, name) in SECURITY_COMPONENTS {
            // An extension id: 32 letters a to p.
            assert!(
                id.len() == 32 && id.bytes().all(|b| (b'a'..=b'p').contains(&b)),
                "{name}"
            );
        }
    }

    #[test]
    fn a_zoom_factor_is_chromiums_level() {
        assert_eq!(level(1.), 0.);
        assert!((level(1.2) - 1.).abs() < 1e-9);
        assert!((level(1. / 1.44) + 2.).abs() < 1e-9);
    }

    #[test]
    fn an_origin_leaves_out_the_schemes_own_port() {
        assert_eq!(
            origin_of("https://Example.com:443/a?b").as_deref(),
            Some("https://example.com")
        );
        assert_eq!(
            origin_of("http://me:pw@127.0.0.1:8766/auth").as_deref(),
            Some("http://127.0.0.1:8766")
        );
        assert_eq!(origin_of("about:blank"), None);
    }

    #[test]
    fn an_origin_knows_its_scheme_in_any_case() {
        assert_eq!(
            origin_of("HTTPS://Example.com:443/").as_deref(),
            Some("https://example.com")
        );
        assert_eq!(
            origin_of("HTTP://example.com:8080").as_deref(),
            Some("http://example.com:8080")
        );
        assert_eq!(
            origin_of("https://[::1]:443/").as_deref(),
            Some("https://[::1]")
        );
        assert_eq!(origin_of("https://example.com:x/"), None);
    }

    #[test]
    fn a_certificate_is_the_pages_own_where_it_is_or_goes() {
        // Where the page is.
        assert!(main_frame_site(
            "https://a.test/x",
            "https://a.test:443/",
            None
        ));
        // Where it goes, before it gets there.
        assert!(main_frame_site(
            "https://b.test:8443/",
            "https://a.test/",
            Some("https://b.test:8443/start")
        ));
        // A frame of another site, or another port.
        assert!(!main_frame_site(
            "https://frame.test/",
            "https://a.test/",
            Some("https://a.test/next")
        ));
        assert!(!main_frame_site(
            "https://a.test:8443/",
            "https://a.test/",
            None
        ));
        assert!(!main_frame_site("https://a.test/", "", None));
        assert!(same_site("http://A.test/", "http://a.test:80/x"));
    }

    #[test]
    fn a_cookie_is_cleared_with_the_hosts_it_is_sent_to() {
        let host = host_of("https://www.Example.com:8443").unwrap();
        assert_eq!(host, "www.example.com");
        assert!(sent_to("www.example.com", &host));
        assert!(sent_to(".example.com", &host));
        assert!(sent_to(".www.example.com", &host));
        assert!(sent_to(".EXAMPLE.com", &host));
        assert!(!sent_to("example.com", &host));
        assert!(!sent_to(".ample.com", &host));
        assert!(!sent_to(".other.com", &host));
        assert!(!sent_to("api.www.example.com", &host));
    }

    #[test]
    fn a_certificate_error_has_chromiums_name() {
        assert_eq!(certificate_error(-202), "net::ERR_CERT_AUTHORITY_INVALID");
        assert_eq!(certificate_error(-999), "net::ERR_CERT_INVALID");
    }

    fn at(index: i32, urls: &[&str]) -> Trail {
        Trail {
            index,
            total: urls.len() as i32,
            urls: urls.iter().map(|url| (*url).to_owned()).collect(),
        }
    }

    #[test]
    fn a_step_says_how_the_page_moved_along_its_history() {
        assert_eq!(
            step(&Trail::default(), &at(0, &["a"]), false),
            json!({ "entry": "Push" })
        );
        assert_eq!(
            step(&at(0, &["a"]), &at(1, &["a", "b"]), false),
            json!({ "entry": "Push" })
        );
        // A new page after going Back drops what was ahead.
        assert_eq!(
            step(&at(0, &["a", "b", "c"]), &at(1, &["a", "d"]), false),
            json!({ "entry": "Push" })
        );
        assert_eq!(
            step(&at(1, &["a", "b"]), &at(1, &["a", "c"]), false),
            json!({ "entry": "Replace" })
        );
        assert_eq!(
            step(&at(2, &["a", "b", "c"]), &at(0, &["a", "b", "c"]), true),
            json!({ "entry": "Move", "by": -2 })
        );
        assert_eq!(
            step(&at(0, &["a", "b", "c"]), &at(1, &["a", "b", "c"]), true),
            json!({ "entry": "Move", "by": 1 })
        );
    }

    #[test]
    fn forward_onto_an_entry_in_the_document_is_a_move() {
        // Back from `#b` to `#a` and Forward again: in the document, so Chromium says no Back or
        // Forward of it, but the entry was there.
        assert_eq!(
            step(&at(0, &["/#a", "/#b"]), &at(1, &["/#a", "/#b"]), false),
            json!({ "entry": "Move", "by": 1 })
        );
        // A new entry in its place, at another address, is a new one.
        assert_eq!(
            step(&at(0, &["/#a", "/#b"]), &at(1, &["/#a", "/#c"]), false),
            json!({ "entry": "Push" })
        );
    }

    #[test]
    fn a_download_cancelled_before_it_has_a_place_lets_its_callback_go() {
        let mut flow = Flow::<&str, &str>::default();
        assert_eq!(flow.before("before"), vec![]);
        assert_eq!(flow.cancel(), vec![Step::Let("before")]);
        // Nothing more is done of a cancelled download, and it is cancelled once.
        assert_eq!(flow.to("/tmp/a".into()), vec![]);
        assert_eq!(flow.cancel(), vec![]);
        assert_eq!(flow.item("item"), vec![Step::Cancel("item")]);
        assert_eq!(flow.pause(true), vec![]);
    }

    #[test]
    fn a_download_heard_of_first_by_its_progress_is_placed_when_asked() {
        let mut flow = Flow::<&str, &str>::default();
        assert_eq!(flow.item("item"), vec![]);
        assert_eq!(flow.item("item"), vec![]);
        assert_eq!(flow.before("before"), vec![]);
        assert_eq!(
            flow.to("/tmp/a".into()),
            vec![Step::Place("before", "/tmp/a".into())]
        );
        assert_eq!(flow.to("/tmp/b".into()), vec![]);
        assert_eq!(flow.cancel(), vec![Step::Cancel("item")]);
    }

    #[test]
    fn a_pause_asked_before_chromium_can_pause_is_kept_for_it() {
        let mut flow = Flow::<&str, &str>::default();
        assert_eq!(flow.before("before"), vec![]);
        assert_eq!(
            flow.to("/tmp/a".into()),
            vec![Step::Place("before", "/tmp/a".into())]
        );
        assert_eq!(flow.pause(true), vec![]);
        assert_eq!(flow.item("item"), vec![Step::Pause("item")]);
        assert_eq!(flow.pause(false), vec![Step::Resume("item")]);
    }

    #[test]
    fn a_download_cancelled_once_placed_is_cancelled_when_chromium_gives_its_item() {
        let mut flow = Flow::<&str, &str>::default();
        assert_eq!(flow.before("before"), vec![]);
        assert_eq!(
            flow.to("/tmp/a".into()),
            vec![Step::Place("before", "/tmp/a".into())]
        );
        assert!(flow.placed);
        // Nothing cancels it yet: it is kept, flagged, for the first word Chromium says of it.
        assert_eq!(flow.cancel(), vec![]);
        assert!(flow.cancelled && flow.item.is_none());
        assert_eq!(flow.item("item"), vec![Step::Cancel("item")]);
    }

    #[test]
    fn a_download_cancelled_with_its_item_is_cancelled_through_it() {
        let mut flow = Flow::<&str, &str>::default();
        assert_eq!(flow.item("item"), vec![]);
        assert_eq!(flow.before("before"), vec![]);
        assert_eq!(
            flow.cancel(),
            vec![Step::Let("before"), Step::Cancel("item")]
        );
        assert_eq!(flow.before("late"), vec![Step::Let("late")]);
    }
}

#[cfg(test)]
mod agent_tests {
    use super::{Said, protocol_message};
    use serde_json::{Value, json};

    fn said(message: Value) -> Option<Said> {
        protocol_message(message.to_string().as_bytes())
    }

    #[test]
    fn a_driven_pages_event_keeps_its_session() {
        let attached = json!({
            "method": "Target.attachedToTarget",
            "params": { "sessionId": "S", "targetInfo": { "targetId": "F", "type": "iframe" } },
        });
        assert_eq!(
            said(attached.clone()),
            Some(Said::Event(json!({
                "method": "Target.attachedToTarget",
                "params": attached["params"],
            })))
        );
        let opening = json!({
            "method": "Page.javascriptDialogOpening",
            "params": { "type": "alert" },
            "sessionId": "S",
        });
        assert_eq!(said(opening.clone()), Some(Said::Event(opening)));
        assert_eq!(
            said(json!({ "method": "Page.javascriptDialogClosed" })),
            Some(Said::Event(
                json!({ "method": "Page.javascriptDialogClosed", "params": {} })
            ))
        );
    }

    #[test]
    fn an_answer_in_a_session_is_taken_whole() {
        assert_eq!(
            said(json!({ "id": 3, "sessionId": "S", "result": { "executionContextId": 4 } })),
            Some(Said::Answer(3, Ok(json!({ "executionContextId": 4 }))))
        );
        let failed = json!({ "id": 4, "sessionId": "S", "error": { "message": "No frame" } });
        assert_eq!(said(failed), Some(Said::Answer(4, Err("No frame".into()))));
        // The page's own answers are CEF's to parse.
        assert_eq!(said(json!({ "id": 3, "result": {} })), None);
    }

    #[test]
    fn chatter_is_no_event() {
        assert_eq!(
            said(json!({ "method": "Runtime.consoleAPICalled", "params": {} })),
            None
        );
        assert_eq!(protocol_message(b"not json"), None);
    }
}

#[cfg(test)]
mod blocking_wiring {
    use super::*;

    // A page's blocking scripts are made to skip its profile's paused sites, and are as they were for a
    // profile that paused none. (The smoke run checks that a paused site's page runs them not.)
    #[test]
    fn blocking_scripts_skip_paused_sites() {
        assert_eq!(unless_paused("run()", &[]), "run()");
        let guarded = unless_paused("run()", &["paused.example".to_owned()]);
        assert!(guarded.contains(r#"const paused = ["paused.example"];"#));
        assert!(guarded.contains("run()\n})()"));
    }

    // A profile's request context asks its handler of every request, a worker's with no page among them:
    // the handler gives each the blocking one while blocking is on, and none for a download or while off.
    // (`context` gives every profile's request context this handler; the smoke run's Service Worker check
    // shows it on a real one.)
    #[test]
    fn a_profile_context_asks_blocking_of_every_request() {
        let _rules = blocking::TEST_RULES.lock().unwrap_or_else(|held| held.into_inner());
        // No initiator: making a CEF string needs CEF's library, which a test has none of.
        let handler = BarkContext::new("default".into());
        let ask = |download: i32| {
            handler
                .resource_request_handler(None, None, None, 0, download, None, None)
                .is_some()
        };
        blocking::set(&serde_json::json!({ "blocked": ["tracker.test"] }));
        assert!(ask(0));
        assert!(!ask(1));
        blocking::set(&serde_json::json!({ "blocked": [] }));
        assert!(!ask(0));
    }
}
