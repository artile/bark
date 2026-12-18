use super::*;
/// Where the framework is: `Frameworks` beside the folder of the executable, as in an app bundle.
pub(super) fn framework() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
    let path = exe
        .parent()?
        .join("../Frameworks/Chromium Embedded Framework.framework");
    path.exists().then(|| path.canonicalize().ok()).flatten()
}

/// The helper Chromium runs its other processes with in an app bundle: `bark-rune Helper.app` beside
/// the framework (`scripts/pack-rune.sh`). CEF names it after this executable, and Chromium takes a
/// renderer's and the GPU process's variant, `bark-rune Helper (Renderer).app` and `(GPU)`, from that
/// name. `None` for a bare executable, as a workspace run builds, which is its own helper (`child`).
pub(super) fn helper() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let name = format!("{} Helper", exe.file_name()?.to_string_lossy());
    let path = framework()?
        .parent()?
        .join(format!("{name}.app/Contents/MacOS/{name}"));
    path.exists().then_some(path)
}

/// Loads the framework, once. `false` when this build has none beside it.
pub(super) fn load() -> bool {
    thread_local!(static LOADED: Cell<Option<bool>> = const { Cell::new(None) });
    LOADED.with(|loaded| {
        if let Some(done) = loaded.get() {
            return done;
        }
        let done = framework().is_some_and(|path| {
            let Ok(path) = CString::new(
                path.join("Chromium Embedded Framework")
                    .to_string_lossy()
                    .as_bytes(),
            ) else {
                return false;
            };
            // SAFETY: the path is a C string that lives through the call.
            load_library(Some(unsafe { &*path.as_ptr() })) == 1
        });
        if done {
            let _ = api_hash(sys::CEF_API_VERSION_LAST, 0);
        }
        loaded.set(Some(done));
        done
    })
}

unsafe extern "C" {
    /// Gives the app the methods Chromium asks of `NSApp` (`CrAppControlProtocol`), in `Pages.swift`.
    pub(super) fn bark_chromium_app();
    /// Hands Swift the function it sends Chromium's commands to.
    pub(super) fn bark_chromium_install(command: extern "C" fn(*const c_char, *mut c_void));
    /// Sets Bark's Picture in Picture player for Chromium's videos, in `PictureInPicture.swift`, once
    /// Chromium is up: a framework without Bark's patch keeps its own window.
    pub(super) fn bark_chromium_picture_in_picture();
    /// Gives back the container Swift lent a page (`passRetained`), once Chromium is done with it.
    pub(super) fn bark_chromium_release(id: i64, view: *mut c_void);
    /// Takes Chromium's view out of a page's container, which ends its browser.
    pub(super) fn bark_chromium_teardown(view: *mut c_void);
    /// A container for a sweeper (`with_target`), in no window, lent as a page's is (`passRetained`).
    pub(super) fn bark_chromium_container() -> *mut c_void;
    /// Shows a page's dialog as a sheet over its window, and gives `done` the answer once (`dialog`).
    pub(super) fn bark_chromium_dialog(
        id: i64,
        kind: *const c_char,
        origin: *const c_char,
        message: *const c_char,
        fill: *const c_char,
        context: *mut c_void,
        done: extern "C" fn(*mut c_void, bool, *const c_char),
    );
    /// Takes away the page's dialogs, answered as dismissed.
    pub(super) fn bark_chromium_dismiss(id: i64);
    static _dispatch_main_q: c_void;
    fn dispatch_async_f(
        queue: *const c_void,
        context: *mut c_void,
        work: extern "C" fn(*mut c_void),
    );
    fn dispatch_after_f(
        when: u64,
        queue: *const c_void,
        context: *mut c_void,
        work: extern "C" fn(*mut c_void),
    );
    fn dispatch_time(when: u64, delta: i64) -> u64;
    fn pthread_main_np() -> i32;
    pub(super) fn objc_autoreleasePoolPush() -> *mut c_void;
    pub(super) fn objc_autoreleasePoolPop(pool: *mut c_void);

    /// Runs Bark's shortcut for a key the page left unused, the `NSEvent` CEF hands `OnKeyEvent` (`Pages.swift`).
    fn bark_chromium_unhandled_key(event: *mut c_void) -> bool;
    /// Whether the app says what it uses a permission for (`Pages.swift`).
    pub(super) fn bark_chromium_described(permission: *const c_char) -> bool;
    /// Shows a page's menu (`items`, JSON) at a point from its top left, and gives `done` the command
    /// picked, or -1 for none, once (`Pages.swift`).
    pub(super) fn bark_chromium_context_menu(
        id: i64,
        items: *const c_char,
        x: f64,
        y: f64,
        context: *mut c_void,
        done: extern "C" fn(*mut c_void, i32),
    );
    /// The name of the app that opens a link, copied with `strdup`, or null.
    pub(super) fn bark_chromium_app_for(url: *const c_char) -> *mut c_char;
    /// Opens a link in the app the system opens it in.
    pub(super) fn bark_chromium_open(url: *const c_char);
    /// WebKit's script for where a page's icon may be, copied with `strdup`.
    pub(super) fn bark_chromium_icon_script() -> *mut c_char;
    /// Fetches the first of the addresses (a JSON array) that is a picture, and gives `done` it, or "".
    pub(super) fn bark_chromium_icon(
        candidates: *const c_char,
        context: *mut c_void,
        done: extern "C" fn(*mut c_void, *const c_char),
    );
    fn free(pointer: *mut c_void);
}

/// A Chromium command decoded off the main thread that needs no AppKit view work in Swift.
pub struct DirectCommand(Direct);

enum Direct {
    Ready(Box<Envelope>),
    Invalid(command::DecodeError),
}

/// Ops that touch AppKit views (`ChromiumView`, dialogs, focus, or smoke events) in `Pages.swift`
/// and must still route through `bark_command`.
fn needs_swift_view(op: &str) -> bool {
    matches!(
        op,
        "create"
            | "bounds"
            | "visible"
            | "radius"
            | "focus"
            | "dispose"
            | "background"
            | "testClick"
            | "testMove"
    )
}

/// Decodes a macOS Chromium command directly on the stdin reader thread when Swift does not need
/// to touch an `NSView`, avoiding Swift `JSONSerialization` and the CString round-trip back to Rust.
pub fn parse_direct(line: &str) -> Option<DirectCommand> {
    if !line.contains("\"chromium\"") {
        return None;
    }
    let raw: Value = serde_json::from_str(line).ok()?;
    let map = raw.as_object()?;
    if map.get("engine").and_then(Value::as_str) != Some("chromium") {
        return None;
    }
    if map
        .get("op")
        .and_then(Value::as_str)
        .is_some_and(needs_swift_view)
    {
        return None;
    }
    Some(DirectCommand(match command::decode_value(raw) {
        Ok(envelope) => Direct::Ready(Box::new(envelope)),
        Err(error) => Direct::Invalid(error),
    }))
}

/// Runs a direct Chromium command on the main thread, matching `chromiumPage` when CEF is absent.
pub fn run_direct(command: DirectCommand) {
    if framework().is_none() {
        let serial = match &command.0 {
            Direct::Ready(envelope) => envelope.serial,
            Direct::Invalid(error) => error.serial,
        };
        if let Some(serial) = serial {
            reply(serial, Err("This build of Bark has no Chromium".into()));
        }
        return;
    }
    match command.0 {
        Direct::Ready(envelope) => {
            pages::apply(*envelope, std::ptr::null_mut());
            beat();
        }
        Direct::Invalid(error) => pages::refuse(&error),
    }
}

/// Offers Chromium pages to Swift when this build has the framework beside it.
pub fn install() {
    if framework().is_some() {
        // SAFETY: called on the main thread once the window is up; Swift keeps the function.
        unsafe { bark_chromium_install(command) };
    }
}

/// Puts `work` on the main queue after `delay_ms` (0 or less: as soon as the queue gets to it).
pub(super) fn dispatch(delay_ms: i64, context: *mut c_void, work: extern "C" fn(*mut c_void)) {
    // SAFETY: the main queue lives as long as the process; `work` owns the context.
    unsafe {
        let queue = &raw const _dispatch_main_q;
        if delay_ms <= 0 {
            dispatch_async_f(queue, context, work);
        } else {
            dispatch_after_f(
                dispatch_time(0, delay_ms.saturating_mul(1_000_000)),
                queue,
                context,
                work,
            );
        }
    }
}

pub(super) fn on_main_thread() -> bool {
    // SAFETY: a plain query of the calling thread.
    unsafe { pthread_main_np() != 0 }
}

/// Gives a Chromium command to its page, from Swift: the line as the shell wrote it, read once here
/// (`command.rs`). `view` is the container a new page goes into, which Swift lends for as long as Chromium
/// needs it (`release`).
extern "C" fn command(json: *const c_char, view: *mut c_void) {
    // SAFETY: Swift passes a C string that lives through this synchronous call.
    let text = unsafe { CStr::from_ptr(json) }.to_string_lossy();
    receive(&text, view);
    beat();
}

/// Whether the app says what it uses `permission` for (its `Info.plist`), without which macOS ends it
/// when a page asks: a bare executable says nothing, so nobody is asked.
pub(super) fn described(permission: &str) -> bool {
    let Ok(name) = CString::new(permission) else {
        return false;
    };
    // SAFETY: a C string that lives through the call, on the main thread.
    unsafe { bark_chromium_described(name.as_ptr()) }
}

/// The name of the app that opens `url`, when one does.
pub(super) fn app_for(url: &str) -> Option<String> {
    let url = CString::new(url).ok()?;
    // SAFETY: a C string that lives through the call; Swift gives a copy of its own, or null.
    let name = unsafe { bark_chromium_app_for(url.as_ptr()) };
    if name.is_null() {
        return None;
    }
    // SAFETY: a C string Swift made with `strdup`, freed once read.
    let text = unsafe { CStr::from_ptr(name) }
        .to_string_lossy()
        .into_owned();
    unsafe { free(name.cast()) };
    Some(text)
}

/// Whether a favicon URL reported by Chromium may be fetched.
fn allowed_icon_url(address: &str) -> bool {
    address.starts_with("https://")
        || address.starts_with("http://")
        || address.starts_with("data:image/")
}

/// Whether a favicon URL is clearly an SVG, which Chromium's `download_image` does not rasterize,
/// so macOS can hand it straight to Swift's `fetchIcon` without a wasted roundtrip.
fn is_svg_icon_url(address: &str) -> bool {
    if address.starts_with("data:image/svg+xml") {
        return true;
    }
    let path = address.split(['?', '#']).next().unwrap_or(address);
    path.len() >= 4 && path[path.len() - 4..].eq_ignore_ascii_case(".svg")
}

/// Resolves a page's icon when Chromium announces `<link rel="icon">` (`on_favicon_urlchange`),
/// including dynamic SPA favicon changes. Uses Chromium's HTTP cache first via `download_image`,
/// falling back to Swift's `fetchIcon` (which also rasterizes SVGs).
pub(super) fn favicon(browser: Option<&mut Browser>, urls: Option<&mut CefStringList>) {
    let Some(browser) = browser else { return };
    let Some(id) = shown_page(Some(browser)) else {
        return;
    };
    let Some(commits) = with(|state| state.pages.get(&id).map(|p| p.commits)).flatten() else {
        return;
    };
    let Some(urls) = urls else { return };
    let count = string_list_size(Some(urls)).min(5);
    let mut candidates = Vec::new();
    for index in 0..count {
        let mut url = CefString::from("");
        if <*mut sys::cef_string_utf16_t>::from(&mut url).is_null() {
            break;
        }
        if string_list_value(Some(urls), index, Some(&mut url)) != 1 {
            continue;
        }
        let address = text(&url);
        if allowed_icon_url(&address) {
            candidates.push(Value::String(address));
        }
    }
    download_or_fetch(id, commits, candidates);
}

fn clear_icon_pending(id: i64, commits: u64) {
    with(|state| {
        if let Some(page) = state.pages.get_mut(&id)
            && page.icon_pending == Some(commits)
        {
            page.icon_pending = None;
        }
    });
}

/// Fetches the first allowed icon candidate through Chromium's cache (`download_image`), or directly
/// through Swift's `fetchIcon` for SVG URLs (which Chromium's `download_image` does not rasterize).
fn download_or_fetch(id: i64, commits: u64, candidates: Vec<Value>) {
    let candidates: Vec<Value> = candidates
        .into_iter()
        .filter(|value| value.as_str().is_some_and(allowed_icon_url))
        .take(5)
        .collect();
    let Some(first) = candidates.first().and_then(Value::as_str) else {
        clear_icon_pending(id, commits);
        return;
    };
    let next = with(|state| {
        let page = state.pages.get_mut(&id)?;
        if page.commits != commits {
            return None;
        }
        if page
            .icon_url
            .as_ref()
            .is_some_and(|(seen, url)| *seen == commits && url == first)
        {
            if page.icon_pending == Some(commits) {
                page.icon_pending = None;
            }
            return None;
        }
        page.icon_url = Some((commits, first.to_owned()));
        page.icon_pending = Some(commits);
        Some(page.browser.host())
    })
    .flatten();
    let Some(host) = next else {
        return;
    };
    if is_svg_icon_url(first) {
        fetch_candidates(id, commits, &candidates);
        return;
    }
    let Some(host) = host else {
        fetch_candidates(id, commits, &candidates);
        return;
    };
    let first_cef = CefString::from(first);
    let mut callback = Icon::new(id, commits, candidates);
    host.download_image(Some(&first_cef), 1, 128, 0, Some(&mut callback));
}

wrap_download_image_callback! {
    struct Icon {
        id: i64,
        commits: u64,
        candidates: Vec<Value>,
    }

    impl DownloadImageCallback {
        fn on_download_image_finished(
            &self,
            _url: Option<&CefString>,
            _status: i32,
            image: Option<&mut Image>,
        ) {
            use base64::Engine as _;
            let current = with(|state| state.pages.get(&self.id).map(|p| p.commits)).flatten();
            if current != Some(self.commits) {
                return;
            }
            let (mut width, mut height) = (0, 0);
            if let Some(png) =
                image.and_then(|image| image.as_png(1., 1, Some(&mut width), Some(&mut height)))
                && png.size() <= 1024 * 1024
            {
                let mut bytes = vec![0; png.size()];
                png.data(Some(&mut bytes), 0);
                let icon = format!(
                    "data:image/png;base64,{}",
                    base64::engine::general_purpose::STANDARD.encode(bytes)
                );
                with(|state| {
                    if let Some(page) = state.pages.get_mut(&self.id)
                        && page.commits == self.commits
                    {
                        page.icon_commit = Some(self.commits);
                        if page.icon_pending == Some(self.commits) {
                            page.icon_pending = None;
                        }
                    }
                });
                emit("Favicon", self.id, json!({ "icon": icon }));
                return;
            }
            // Chromium's `download_image` does not rasterize some formats (e.g. SVG) or the first
            // candidate failed: fall back to Swift's `fetchIcon` immediately without waiting for `Finish`.
            fetch_candidates(self.id, self.commits, &self.candidates);
        }
    }
}

/// Passes candidate icon URLs to Swift's `fetchIcon` (no cookies, SVG supported) and emits the result
/// unless the tab has navigated to another document in the meantime.
fn fetch_candidates(id: i64, commits: u64, candidates: &[Value]) {
    if candidates.is_empty() {
        clear_icon_pending(id, commits);
        return;
    }
    let Ok(text) = CString::new(Value::Array(candidates.to_vec()).to_string()) else {
        clear_icon_pending(id, commits);
        return;
    };
    let context = Box::into_raw(Box::new((id, commits))).cast::<c_void>();
    // SAFETY: Swift calls `found` once, on the main thread, with the context given here.
    unsafe { bark_chromium_icon(text.as_ptr(), context, found) };

    extern "C" fn found(context: *mut c_void, picture: *const c_char) {
        // SAFETY: the context is the box `fetch_candidates` made, given back exactly once.
        let (id, commits) = *unsafe { Box::from_raw(context.cast::<(i64, u64)>()) };
        // SAFETY: Swift passes a NUL-terminated string that lives for this call.
        let picture = unsafe { CStr::from_ptr(picture) }
            .to_string_lossy()
            .into_owned();
        let emit_now = with(|state| {
            let page = state.pages.get_mut(&id)?;
            if page.icon_pending == Some(commits) {
                page.icon_pending = None;
            }
            if page.commits != commits {
                return Some(false);
            }
            if !picture.is_empty() {
                page.icon_commit = Some(commits);
                return Some(true);
            }
            // Do not wipe an icon that an earlier pass already delivered for this document.
            Some(page.icon_commit != Some(commits))
        })
        .flatten()
        .unwrap_or(false);
        if emit_now {
            emit("Favicon", id, json!({ "icon": picture }));
        }
    }
}

/// Probes the document's icon candidates via `ICON_SCRIPT` and fetches the best match through
/// Chromium's HTTP cache (or Swift's `fetchIcon` for SVG/fallback).
///
/// Called early on `on_title_change` (`early = true`, once per commit as soon as `<head>` parses)
/// and again on `Finish` (`early = false`) only if no icon was delivered or is already in flight.
pub(super) fn resolve_icon(id: i64, early: bool) {
    let page = with(|state| {
        let page = state.pages.get_mut(&id)?;
        if page.commits == 0
            || page.icon_commit == Some(page.commits)
            || page.icon_pending == Some(page.commits)
        {
            return None;
        }
        if early {
            if page.icon_early_tried == Some(page.commits) {
                return None;
            }
            page.icon_early_tried = Some(page.commits);
        }
        if !(page.url.starts_with("http://") || page.url.starts_with("https://")) {
            return None;
        }
        page.icon_pending = Some(page.commits);
        Some(page.commits)
    });
    let Some(commits) = page.flatten() else {
        return;
    };
    let script = ICON_SCRIPT.with(|script| script.clone());
    let params =
        json!({ "expression": format!("(() => {{\n{script}\n}})()"), "returnByValue": true });
    devtools(
        id,
        "Runtime.evaluate",
        params,
        Box::new(move |id, result| {
            let Ok(Value::Array(candidates)) = evaluated(result) else {
                clear_icon_pending(id, commits);
                return;
            };
            download_or_fetch(id, commits, candidates);
        }),
    );
}

#[cfg(test)]
mod favicon_tests {
    use super::{allowed_icon_url, is_svg_icon_url};

    #[test]
    fn allows_only_http_https_and_data_image_icon_urls() {
        assert!(allowed_icon_url("https://github.githubassets.com/favicons/favicon.svg"));
        assert!(allowed_icon_url("http://localhost:3000/favicon.ico"));
        assert!(allowed_icon_url("data:image/png;base64,AA=="));
        assert!(!allowed_icon_url("javascript:alert(1)"));
        assert!(!allowed_icon_url("file:///etc/passwd"));
        assert!(!allowed_icon_url("data:text/html,<script>"));
        assert!(!allowed_icon_url(""));
    }

    #[test]
    fn detects_svg_icon_urls_with_or_without_query() {
        assert!(is_svg_icon_url("https://github.githubassets.com/favicons/favicon.svg"));
        assert!(is_svg_icon_url("https://example.com/icon.SVG?v=2#dark"));
        assert!(is_svg_icon_url("data:image/svg+xml;base64,PHN2Zz4="));
        assert!(!is_svg_icon_url("https://www.youtube.com/s/desktop/favicon_32x32.png"));
        assert!(!is_svg_icon_url("https://example.com/favicon.ico?format=svg"));
    }
}

thread_local! {
    /// WebKit's script for where a page's icon may be, from Swift once.
    static ICON_SCRIPT: String = {
        // SAFETY: Swift returns a `strdup` copy, freed here once it is read.
        unsafe {
            let copy = bark_chromium_icon_script();
            if copy.is_null() {
                return String::new();
            }
            let script = CStr::from_ptr(copy).to_string_lossy().into_owned();
            free(copy.cast());
            script
        }
    };
}

/// Gives Swift back the container of the page `id`.
pub(super) fn release(id: i64, container: Container) {
    // SAFETY: on the main thread; `into_raw` consumes the one `Container` that holds Swift's reference, so
    // each container Swift lent is given back once, here (`takeRetainedValue` in `Pages.swift`).
    unsafe { bark_chromium_release(id, container.into_raw()) }
}

/// A browser kept for its downloads (`parked`) is already off screen: its container left the window as the
/// shell let it go (`dispose` in `Pages.swift`).
pub(super) fn hide_parked(_: View) {}

/// Ends a browser by taking its view away, as its close asks (`do_close`).
pub(super) fn teardown(view: View) {
    // SAFETY: on the main thread, with a container a `Container` still holds (Swift only borrows it here,
    // `takeUnretainedValue`).
    unsafe { bark_chromium_teardown(view.as_ptr()) }
}

pub(super) fn platform_settings() -> Option<Settings> {
    // SAFETY: on the main thread, before CEF reads NSApp.
    unsafe { bark_chromium_app() };
    let framework = framework()?;
    // In Bark.app the helpers run sandboxed, each entering the sandbox before it loads the framework,
    // and CEF finds them by this executable's name (`helper`): a path given to it would run every
    // process from that one helper, not the variant each kind needs (a renderer's may JIT). A bare
    // executable runs its helpers as itself, which cannot enter the sandbox.
    let bundled = helper().is_some();
    let subprocess = if bundled {
        PathBuf::new()
    } else {
        std::env::current_exe().unwrap_or_default()
    };
    // The app the helpers belong to: `Frameworks` is in its `Contents`.
    let bundle = bundled
        .then(|| framework.parent()?.parent()?.parent().map(PathBuf::from))
        .flatten()
        .unwrap_or_default();
    Some(Settings {
        no_sandbox: i32::from(!bundled),
        browser_subprocess_path: CefString::from(subprocess.to_string_lossy().as_ref()),
        main_bundle_path: CefString::from(bundle.to_string_lossy().as_ref()),
        framework_dir_path: CefString::from(framework.to_string_lossy().as_ref()),
        keychain_service_name: CefString::from("Bark Chromium Safe Storage"),
        keychain_account_name: CefString::from("Bark"),
        ..Default::default()
    })
}
pub(super) fn shutdown_work() {
    // SAFETY: balance the autorelease pool on the main thread.
    unsafe {
        let pool = objc_autoreleasePoolPush();
        do_message_loop_work();
        objc_autoreleasePoolPop(pool);
    }
}

// A page's key comes back from Chromium when the page left it unused (`OnKeyEvent`), and Bark runs the shortcut
// it let the page have first (Prefer Websites, Use Both), as Chrome does: so ⌘F finds in Google Docs and ⌘P
// opens VS Code's quick open. Bark's own keys were taken before the page (`beforePage` in `AppHost.swift`).
wrap_keyboard_handler! {
    pub(super) struct PageKeys;
    impl KeyboardHandler {
        fn on_key_event(&self, _browser: Option<&mut Browser>, event: Option<&KeyEvent>, os_event: *mut u8) -> i32 {
            if event.is_none_or(|e| e.type_ != KeyEventType::RAWKEYDOWN) || os_event.is_null() {
                return 0;
            }
            (unsafe { bark_chromium_unhandled_key(os_event.cast()) }).into()
        }
    }
}

thread_local! {
    /// The menus shown, by the token Swift answers with, until one is picked or dismissed.
    static MENUS: RefCell<(u64, HashMap<u64, RunContextMenuCallback>)> = RefCell::new((0, HashMap::new()));
}

/// What a menu of Chromium's has, for Swift to draw: each item shown, by its command, label (its `&`
/// mnemonics gone), state and items within.
fn menu_items(model: &MenuModel) -> Vec<Value> {
    use sys::cef_menu_item_type_t as T;
    (0..model.count())
        .filter(|&index| model.is_visible_at(index) != 0)
        .map(|index| {
            let kind = sys::cef_menu_item_type_t::from(model.type_at(index));
            if kind == T::MENUITEMTYPE_SEPARATOR {
                return json!({ "separator": true });
            }
            let label = CefString::from(&model.label_at(index))
                .to_string()
                .replace("&&", "\u{0}")
                .replace('&', "")
                .replace('\u{0}', "&");
            let mut item = json!({
                "id": model.command_id_at(index),
                "label": label,
                "enabled": model.is_enabled_at(index) != 0,
                "checked": model.is_checked_at(index) != 0,
            });
            if kind == T::MENUITEMTYPE_SUBMENU {
                let within = model.sub_menu_at(index).map(|sub| menu_items(&sub)).unwrap_or_default();
                item["items"] = Value::Array(within);
            }
            item
        })
        .collect()
}

// `drawn`: whether the menus are a page's in Bark's window, which Bark draws; a popup's Chromium draws.
wrap_context_menu_handler! {
    struct PageMenus {
        drawn: bool,
    }
    impl ContextMenuHandler {
        /// A right-click's menu, Chrome's own (Back, Reload, Copy, Inspect), drawn by Bark: Chrome draws it
        /// in a window of its own, which a page in Bark's window has none of, and no menu opened.
        fn run_context_menu(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            params: Option<&mut ContextMenuParams>,
            model: Option<&mut MenuModel>,
            callback: Option<&mut RunContextMenuCallback>,
        ) -> i32 {
            if !self.drawn {
                return 0;
            }
            let (Some(id), Some(params), Some(model), Some(callback)) =
                (page_of(browser), params, model, callback)
            else {
                return 0;
            };
            let Ok(items) = CString::new(Value::Array(menu_items(model)).to_string()) else {
                return 0;
            };
            let token = MENUS.with(|menus| {
                let mut menus = menus.borrow_mut();
                menus.0 += 1;
                let token = menus.0;
                menus.1.insert(token, callback.clone());
                token
            });
            let (x, y) = (f64::from(params.xcoord()), f64::from(params.ycoord()));
            // SAFETY: on the main thread, with a C string that lives through the call; Swift copies it and
            // calls `chosen` once with the token, as a plain number.
            unsafe { bark_chromium_context_menu(id, items.as_ptr(), x, y, token as usize as *mut c_void, chosen) };
            1
        }
    }
}
extern "C" fn chosen(context: *mut c_void, command: i32) {
    let token = context as usize as u64;
    let Some(callback) = MENUS.with(|menus| menus.borrow_mut().1.remove(&token)) else {
        return;
    };
    if command < 0 {
        callback.cancel();
    } else {
        callback.cont(command, EventFlags::default());
    }
}
pub(super) fn menus(drawn: bool) -> ContextMenuHandler {
    PageMenus::new(drawn)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn direct_routing_bypasses_swift_only_for_non_view_chromium_commands() {
        let navigate = r#"{"op":"navigate","id":1,"url":"https://example.com/","engine":"chromium","root":"/bark/Chromium"}"#;
        assert!(matches!(parse_direct(navigate), Some(DirectCommand(Direct::Ready(_)))));

        // AppKit view operations still flow through Swift's `chromiumPage`.
        for op in ["create", "bounds", "visible", "radius", "focus", "dispose", "background", "testClick", "testMove"] {
            let line = format!(r#"{{"op":"{op}","id":1,"engine":"chromium","root":"/bark/Chromium"}}"#);
            assert!(parse_direct(&line).is_none(), "{op} must route through Swift");
        }

        // WebKit and host commands are left untouched.
        let webkit = r#"{"op":"navigate","id":1,"url":"https://example.com/","engine":"webkit"}"#;
        assert!(parse_direct(webkit).is_none());
        let host = r#"{"op":"show","id":1}"#;
        assert!(parse_direct(host).is_none());

        // Malformed direct Chromium commands surface as Invalid so `refuse` answers their serial.
        let bad = r#"{"op":"script","id":1,"serial":9,"engine":"chromium","root":"/bark/Chromium"}"#;
        assert!(matches!(
            parse_direct(bad),
            Some(DirectCommand(Direct::Invalid(err))) if err.serial == Some(9)
        ));
    }
}
