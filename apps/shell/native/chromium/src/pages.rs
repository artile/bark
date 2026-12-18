//! The shell's commands for pages: making them, letting them go, and what each command does to one.

use super::*;

pub(crate) fn string(cmd: &Value, key: &str) -> Option<String> {
    cmd.get(key).and_then(Value::as_str).map(str::to_owned)
}

/// A line the shell sent Chromium's pages, with the container Swift lent for a page to be made in it.
/// One that is no command is said back (`refuse`), and the container given back at once. The desktop
/// host reads its lines as JSON already (`desktop::command`).
#[cfg(target_os = "macos")]
pub(crate) fn receive(text: &str, view: *mut c_void) {
    match command::decode(text) {
        Ok(envelope) => apply(envelope, view),
        Err(error) => {
            refuse(&error);
            if !view.is_null() {
                // SAFETY: Swift lent `view` (`passRetained`) with this command, which is given back here, once.
                release(error.id.unwrap_or(0), unsafe { Container::lent(view) });
            }
        }
    }
}

/// Says that a line was no command: on stderr, as the page's `Failed` for a page that was to be made, and
/// as the answer to a request, which otherwise would wait for its time to run out.
pub(crate) fn refuse(error: &command::DecodeError) {
    eprintln!("bark-chromium: {error}");
    if let Some(serial) = error.serial {
        reply(serial, Err(error.to_string()));
    } else if let (Some("create"), Some(id)) = (error.op.as_deref(), error.id) {
        emit("Failed", id, json!({ "message": error.to_string() }));
    }
}

pub(crate) fn apply(envelope: Envelope, view: *mut c_void) {
    let (id, serial) = (envelope.id, envelope.serial);
    match &envelope.command {
        Command::Create { .. } => create(envelope, view),
        Command::Cookies { .. } | Command::SetCookies { .. } | Command::Clear { .. } => {
            let Some(serial) = serial else { return };
            session(&envelope, serial)
        }
        Command::Download { .. } => start_download(&envelope),
        Command::Extensions { action, .. } => {
            if let Some(serial) = serial {
                match action {
                    command::Extensions::Run { extension, page } => run_action(*page, extension, serial),
                    command::Extensions::State { extension, page } => action_state(*page, extension, serial),
                    _ => extensions::request(envelope, serial),
                }
            }
        }
        Command::DownloadTo { download, path } => download_command(*download, Some(path.clone()), None),
        Command::DownloadPause { download } => download_command(*download, None, Some(true)),
        Command::DownloadResume { download } => download_command(*download, None, Some(false)),
        Command::DownloadCancel { download } => cancel_download_command(*download),
        Command::Answer(answered) => answer(answered, id),
        Command::Retire { profile } => retire(profile),
        Command::Dispose { unload } => dispose(id, *unload),
        Command::Blocking => set_blocking(&envelope.raw),
        Command::BlockingPaused => set_blocking_paused(&envelope.raw),
        Command::Host => {}
        Command::Navigate { url, .. } if with(|state| state.making.contains_key(&id)) == Some(true) => {
            // Sent somewhere before Chromium made it: it is made there, or goes there once made.
            let url = Some(url.clone());
            with(|state| {
                if let Some(making) = state.making.get_mut(&id) {
                    making.url = url
                }
            });
        }
        _ => {
            let Some(browser) =
                with(|state| state.pages.get(&id).map(|page| page.browser.clone())).flatten()
            else {
                if let Some(serial) = serial {
                    reply(serial, Err("No such page".into()));
                }
                return;
            };
            page_command(&envelope, &browser);
        }
    }
}

/// The browser of the shell's page `page`.
pub(crate) fn action_target(page: i64) -> Option<i32> {
    with(|state| state.pages.get(&page).map(|page| page.browser.identifier())).flatten()
}

/// A click on an extension's toolbar button over a page, run by Chrome (`tabs.rs`): answered with
/// `{ popup }` when its popup is to show, `{ sidePanel: true }` for its side panel and `{}` when the
/// extension was told, or with null when Chrome cannot run it (stock CEF, or no such page).
pub(crate) fn run_action(page: i64, extension: &str, serial: i64) {
    let clicked = action_target(page).and_then(|browser| tabs::run_action(browser, extension));
    reply(
        serial,
        Ok(match clicked {
            None => Value::Null,
            Some(tabs::Clicked::Done) => json!({}),
            Some(tabs::Clicked::Popup(url)) => json!({ "popup": url }),
            Some(tabs::Clicked::SidePanel) => json!({ "sidePanel": true }),
        }),
    )
}

/// What an extension's toolbar button shows over a page (`tabs.rs`), or null.
pub(crate) fn action_state(page: i64, extension: &str, serial: i64) {
    let state = action_target(page).and_then(|browser| tabs::action_state(browser, extension));
    reply(serial, Ok(state.unwrap_or(Value::Null)))
}

/// An extension's toolbar button changed, over one page or (`page` 0) every page.
pub(crate) extern "C" fn action_changed(extension: *const c_char, browser: i32) {
    if extension.is_null() {
        return;
    }
    // SAFETY: the patch gives a C string that lives through the call.
    let extension = unsafe { CStr::from_ptr(extension) }
        .to_string_lossy()
        .into_owned();
    let page = with(|state| state.ids.get(&browser).copied())
        .flatten()
        .unwrap_or(0);
    emit(
        "ActionChanged",
        0,
        json!({ "extension": extension, "page": page }),
    );
}

/// The page `id` failed to be made: the shell hears so, and Swift gets its container back.
pub(crate) fn failed(id: i64, container: Option<Container>, message: &str) {
    emit("Failed", id, json!({ "message": message }));
    if let Some(container) = container {
        release(id, container);
    }
}

/// The shell asked for a page (`Command::Create`), to be made in `view`, the container Swift lent with it.
pub(crate) fn create(envelope: Envelope, view: *mut c_void) {
    let id = envelope.id;
    // SAFETY: Swift lent `view` (`passRetained`) with this command alone: this is its one `Container`.
    let container = (!view.is_null()).then(|| unsafe { Container::lent(view) });
    let Command::Create {
        profile,
        media_script,
        isolated_script,
        popup,
    } = envelope.command
    else {
        return failed(id, container, "A Chromium page needs a profile");
    };
    let Some(container) = container else {
        return failed(id, None, "Chromium is unavailable");
    };
    if !start(&envelope.root) {
        return failed(id, Some(container), "Chromium is unavailable");
    }
    let known = with(|state| state.pages.contains_key(&id) || state.making.contains_key(&id));
    if known == Some(true) {
        return failed(id, Some(container), "The page is already made");
    }
    let ready = with(|state| {
        state.making.insert(
            id,
            Making {
                container,
                profile: profile.profile,
                store: profile.store,
                media_script,
                isolated_script,
                popup,
                submitted: false,
                dropped: false,
                url: None,
                sent: false,
            },
        );
        state.queue.push(id);
        state.ready
    })
    .unwrap_or(false);
    if ready {
        submit(id);
    }
}

/// Gives Chromium the page `id` to make, once its context is up.
pub(crate) fn submit(id: i64) {
    let found = with(|state| {
        state.queue.retain(|queued| *queued != id);
        let making = state.making.get_mut(&id)?;
        if making.submitted {
            return None;
        }
        making.submitted = true;
        let (view, profile, store, popup, url) = (
            making.container.view(),
            making.profile.clone(),
            making.store.clone(),
            making.popup,
            making.url.take(),
        );
        making.sent = url.is_some();
        Some((view, url, popup, context(state, &profile, store.as_deref())))
    })
    .flatten();
    let Some((view, url, popup, context)) = found else {
        return;
    };
    // The page is not made: its container goes back with what the shell hears.
    let undo = || {
        with(|state| state.making.remove(&id))
            .flatten()
            .map(|making| making.container)
    };
    let Some(mut context) = context else {
        return failed(id, undo(), "Chromium has no session for the profile");
    };
    let info = view.child();
    // With Bark's patch, a page is a tab of Chrome's in a Chrome window that is the container's window
    // (`tabs.rs`); in stock CEF, Chrome style with a parent view is refused and the page is Alloy style.
    // An extension's popup is no tab, and stays Alloy style.
    let info = if tabs::available() && !popup {
        WindowInfo {
            runtime_style: RuntimeStyle::from(sys::cef_runtime_style_t::CEF_RUNTIME_STYLE_CHROME),
            ..info
        }
    } else {
        info
    };
    let mut client = BarkClient::make(id);
    let settings = BrowserSettings::default();
    // With no address, Chromium makes the page with nothing in it, and no entry in its Back and
    // Forward. Made on Chromium's turn: the page is the shell's once it is (`on_after_created`).
    let url = url.map(|url| CefString::from(url.as_str()));
    if browser_host_create_browser(
        Some(&info),
        Some(&mut client),
        url.as_ref(),
        Some(&settings),
        None,
        Some(&mut context),
    ) != 1
    {
        failed(id, undo(), "Chromium could not make the page");
    }
}

/// What became of a page Chromium made.
pub(crate) enum Made {
    /// The shell's from now on, with where it was sent while Chromium made it, the media player's script
    /// it runs in every document and Bark's isolated world's (`isolated-page.ts`), when the shell gave
    /// them, and whether it is an extension's popup.
    Live(Option<String>, Option<String>, Option<String>, bool),
    Close(Option<View>),
}

/// The page Chromium made for the shell's `id`, which commands reach from now on, unless the shell let it
/// go meanwhile.
pub(crate) fn made(id: i64, browser: Browser) {
    let key = browser.identifier();
    let observer = browser.host().and_then(|host| {
        let mut observer = BarkDevTools::new();
        host.add_dev_tools_message_observer(Some(&mut observer))
    });
    let outcome = with(|state| match state.making.remove(&id) {
        Some(making) if !making.dropped => {
            state.ids.insert(key, id);
            // Made at an address, or with one still to go to: either way the shell sent it there.
            let sent = making.sent || making.url.is_some();
            state.pages.insert(
                id,
                Page {
                    browser: browser.clone(),
                    container: Some(making.container),
                    trail: Trail::default(),
                    loading: false,
                    failed: None,
                    commits: 0,
                    url: String::new(),
                    navigating: None,
                    navigated: sent,
                    close_asked: false,
                    trying_close: false,
                    unresponsive: None,
                    find: Search::default(),
                    worlds: HashMap::new(),
                    profile: making.profile,
                    external_answered: None,
                    captures: None,
                    blocking_scripts: Vec::new(),
                    session_script: None,
                    preparing_session: None,
                    session_script_gen: 0,
                    session_script_installing: false,
                    session_script_removing: false,
                    session_script_cancels: Vec::new(),
                    blocking_paused: Vec::new(),
                    blocking_busy: false,
                    blocking_again: false,
                    blocking_reload: None,
                    dark: false,
                    native_dark: false,
                    attaching: false,
                    frames: HashSet::new(),
                    icon_commit: None,
                    icon_pending: None,
                    icon_early_tried: None,
                    icon_url: None,
                    _observer: observer,
                },
            );
            Made::Live(
                making.url,
                making.media_script,
                making.isolated_script,
                making.popup,
            )
        }
        making => {
            let container = making.map(|making| making.container);
            let view = container.as_ref().map(Container::view);
            state.closing.insert(key, (id, container));
            Made::Close(view)
        }
    });
    match outcome {
        Some(Made::Live(url, media, isolated, popup)) => {
            #[cfg(not(target_os = "macos"))]
            desktop::created(id, &browser);
            emit("Ready", id, json!({}));
            tabs::watch_actions(key, action_changed);
            let load = move |browser: &Browser| {
                if let (Some(url), Some(frame)) = (url, browser.main_frame()) {
                    frame.load_url(Some(&CefString::from(url.as_str())));
                }
            };
            // Its first page runs the scripts too: it loads once they are in.
            let then: Box<dyn FnOnce(i64)> = Box::new(move |id| {
                let browser =
                    with(|state| state.pages.get(&id).map(|page| page.browser.clone())).flatten();
                if let Some(browser) = browser {
                    load(&browser)
                }
            });
            match media {
                // Its first page runs the script too: it loads once the script is in. A page made at its
                // address has its first document before then, as Chromium puts a page's agent in only with
                // a document: the script runs in that document too, so a tab opened at a site reports its
                // media and says when its Widevine fails. The script runs once a document, so one that ran
                // it already is left be. A popup's own script, before the media player's, is not run again.
                Some(script) => install_media(
                    id,
                    script.clone(),
                    Box::new(move |id| {
                        let isolated_first = isolated.clone();
                        install_isolated(
                            id,
                            isolated,
                            Box::new(move |id| {
                                let committed =
                                    with(|state| state.pages.get(&id).map(|page| page.commits > 0)).flatten();
                                let Some(committed) = committed else {
                                    return;
                                };
                                if committed && !popup {
                                    devtools(
                                        id,
                                        "Runtime.evaluate",
                                        json!({ "expression": script }),
                                        Box::new(|_, _| {}),
                                    );
                                    if let Some(isolated) = isolated_first {
                                        run_isolated(id, isolated);
                                    }
                                }
                                then(id)
                            }),
                        )
                    }),
                ),
                // No media script, but the blocking script still runs in its documents.
                None if !blocking_scripts(&[]).is_empty() => devtools(
                    id,
                    "Page.enable",
                    json!({}),
                    Box::new(move |id, _| install_blocking(id, true, then)),
                ),
                None => then(id),
            }
        }
        // Closed once CEF is done making it: it goes on with the browser after `on_after_created`.
        Some(Made::Close(view)) => later(0, Box::new(move || close(&browser, key, view))),
        None => {}
    }
}

/// How long a page the shell let go may take over its `beforeunload` and `unload` (`dispose` with
/// `unload`) before it is closed without them.
pub(crate) const UNLOAD_GIVE_UP_MS: i64 = 5000;

/// The shell let the page `id` go: one not made yet is never made, and one made closes. Whatever it
/// waited on is answered, now, as refused. With `unload` the page first runs its `beforeunload` (answered
/// Leave, never asked: `on_before_unload_dialog`) and its `unload`, for `UNLOAD_GIVE_UP_MS` at most, so
/// what a site saves as it closes is saved. One with a download arriving is kept until it ends (`parked`).
pub(crate) fn dispose(id: i64, unload: bool) {
    enum Gone {
        Queued(Container),
        Live(Box<Page>, Option<View>),
        Parked(Box<Page>, Option<View>),
    }
    let gone = with(|state| {
        if let Some(making) = state.making.get_mut(&id) {
            if making.submitted {
                making.dropped = true;
                return None;
            }
            state.queue.retain(|queued| *queued != id);
            return state
                .making
                .remove(&id)
                .map(|making| Gone::Queued(making.container));
        }
        let mut page = state.pages.remove(&id)?;
        let key = page.browser.identifier();
        state.ids.remove(&key);
        state.starting.retain(|(at, _)| *at != key);
        // The container waits with the browser, and the page keeps its handle.
        let container = page.container.take();
        let view = container.as_ref().map(Container::view);
        if state.downloads.values().any(|download| download.browser == Some(key)) {
            state.parked.insert(key, (id, page.browser.clone(), container));
            return Some(Gone::Parked(Box::new(page), view));
        }
        state.closing.insert(key, (id, container));
        Some(Gone::Live(Box::new(page), view))
    })
    .flatten();
    match gone {
        Some(Gone::Queued(container)) => release(id, container),
        Some(Gone::Live(page, view) | Gone::Parked(page, view)) => {
            forget_questions(id);
            #[cfg(target_os = "macos")]
            forget_dialogs(id);
            sound::forget(id);
            // The windows it opened close with it, as a WebKit page's do.
            popups::close_of(Some(id));
            let key = page.browser.identifier();
            for (asked, then) in take_answers(key) {
                then(asked, Err("The page closed".into()));
            }
            let parked = with(|state| state.parked.contains_key(&key)).unwrap_or(false);
            if parked {
                // Its page goes, running its `unload`, and the browser stays, out of sight, for its downloads.
                if let Some(view) = view {
                    hide_parked(view);
                }
                if let Some(frame) = page.browser.main_frame() {
                    frame.load_url(Some(&CefString::from("about:blank")));
                }
            } else if !with(|state| state.closing.contains_key(&key)).unwrap_or(false) {
                // Its answered questions already closed it (`forget_questions`): it is gone.
            } else if unload {
                // It runs its `beforeunload` and `unload`, and its view goes once Chromium closes it
                // (`do_close`), or once it has had its time.
                with(|state| state.unloading.insert(key, page.browser.clone()));
                if let Some(host) = page.browser.host() {
                    host.close_browser(0);
                }
                // Only the key is kept meanwhile: a browser gone sooner is not held on to, and its container
                // is reached only while it is still closing (`close`).
                later(UNLOAD_GIVE_UP_MS, Box::new(move || give_up_unloading(key, view)));
            } else {
                // Its view goes, which ends the browser whether or not Chromium asks (`do_close`).
                close(&page.browser, key, view);
            }
        }
        None => {}
    }
}

/// The browser `key` had its time to run its `unload` (`dispose`), or Chromium shuts down: it closes now,
/// if it is still closing.
pub(crate) fn give_up_unloading(key: i32, view: Option<View>) {
    let browser = with(|state| {
        let browser = state.unloading.remove(&key)?;
        state.closing.contains_key(&key).then_some(browser)
    })
    .flatten();
    if let Some(browser) = browser {
        close(&browser, key, view);
    }
}

/// The browser `key`, kept for its downloads (`parked`), closes once none of them is arriving, or now
/// with `now` (Chromium shuts down).
pub(crate) fn unpark(key: i32, now: bool) {
    let found = with(|state| {
        let arriving = state.downloads.values().any(|download| download.browser == Some(key));
        if arriving && !now {
            return None;
        }
        let (id, browser, container) = state.parked.remove(&key)?;
        let view = container.as_ref().map(Container::view);
        state.closing.insert(key, (id, container));
        Some((browser, view))
    })
    .flatten();
    if let Some((browser, view)) = found {
        close(&browser, key, view);
    }
}

/// The profile is gone: its session, and every download of its that is not done.
pub(crate) fn retire(profile: &str) {
    extensions::retire(profile);
    let keys: Vec<u32> = with(|state| {
        state.contexts.remove(profile);
        state.cookie_feeds.remove(profile);
        state.known.remove(profile);
        state
            .downloads
            .iter()
            .filter(|(_, download)| download.profile == profile)
            .map(|(key, _)| *key)
            .collect()
    })
    .unwrap_or_default();
    for key in keys {
        cancel_download(key);
    }
}

/// Chromium's zoom level for a factor: each level is 20% larger than the one before.
pub(crate) fn level(factor: f64) -> f64 {
    if factor > 0. {
        factor.ln() / 1.2f64.ln()
    } else {
        0.
    }
}

pub(crate) fn page_command(envelope: &Envelope, browser: &Browser) {
    let (id, serial) = (envelope.id, envelope.serial);
    let host = browser.host();
    match &envelope.command {
        // Closed as a person closes it: Chromium runs its `beforeunload`, which may ask to stay
        // (`on_before_unload_dialog`), then its `unload`, and says the page may go (`do_close`), which the
        // shell hears as `Close`.
        Command::TryClose => {
            with(|state| {
                state.pages.get_mut(&id).map(|page| {
                    page.trying_close = true;
                    page.close_asked = false;
                })
            });
            if let Some(host) = host {
                host.close_browser(0)
            }
        }
        // The shell's answer to `Unresponsive`: Chromium gives the page longer, and says so again if it
        // still hangs, or ends its renderer, which then goes as a crash does.
        Command::Hang { kill } => {
            let waiting = with(|state| state.pages.get_mut(&id)?.unresponsive.take()).flatten();
            if let Some(callback) = waiting {
                if *kill {
                    callback.terminate()
                } else {
                    callback.wait()
                }
            }
        }
        Command::Navigate { url, offset } => {
            let offset = offset.unwrap_or(0);
            let (abandoned, restore_dark) = with(|state| {
                let page = state.pages.get_mut(&id)?;
                page.navigated = true;
                // A navigation to another document clears the last document's native-dark state
                // before the load starts, so a light site after a natively dark one draws dark on
                // its first frame. A fragment change stays on the same document.
                fn base(address: &str) -> &str {
                    address.split('#').next().unwrap_or(address)
                }
                let new_document = page.url.is_empty() || base(&page.url) != base(url);
                let restore = new_document && std::mem::replace(&mut page.native_dark, false) && page.dark;
                let abandoned = page.preparing_session.take();
                if abandoned.is_some() {
                    page.session_script_gen = page.session_script_gen.wrapping_add(1);
                }
                Some((abandoned, restore))
            })
            .flatten()
            .unwrap_or((None, false));
            drop(abandoned);
            if restore_dark {
                apply_dark_override(id);
            }
            // A step along its own Back and Forward, when the entry there is the one the shell means;
            // otherwise the address is loaded.
            let now = trail(browser);
            let along = (offset == -1 || offset == 1)
                && usize::try_from(i64::from(now.index) + offset)
                    .ok()
                    .and_then(|at| now.urls.get(at))
                    == Some(url);
            if along && offset == -1 {
                browser.go_back()
            } else if along {
                browser.go_forward()
            } else if let Some(frame) = browser.main_frame() {
                frame.load_url(Some(&CefString::from(url.as_str())))
            }
        }
        Command::Reload { from_origin } => {
            let from_origin = *from_origin;
            let held = with(|state| {
                state.pages.get_mut(&id).is_some_and(|page| {
                    if page.blocking_busy {
                        page.blocking_reload = Some(from_origin);
                    }
                    page.blocking_busy
                })
            }) == Some(true);
            if !held {
                if from_origin {
                    browser.reload_ignore_cache()
                } else {
                    browser.reload()
                }
            }
        }
        Command::Focus => {
            if let Some(host) = host {
                host.set_focus(1)
            }
        }
        Command::Zoom { factor } => {
            if let Some(host) = host {
                host.set_zoom_level(level(*factor))
            }
        }
        // The site controls' Dark Mode: prefers-color-scheme: dark first so sites with a native dark
        // theme use it even in Light appearance, plus Chrome's own dark mode for web contents on
        // light documents and their frames in other processes (`set_auto_dark`). When the document
        // already paints a dark surface (`dark-page.ts`), the override backs off (`set_native_dark`).
        Command::AutoDark { dark } => set_auto_dark(id, *dark),
        Command::Mute { muted } => {
            if let Some(host) = host {
                host.set_audio_muted((*muted).into())
            }
        }
        Command::DevTools => {
            if let Some(host) = host {
                // A client of its own: given none, CEF gives Developer Tools the default one (`default_client`),
                // which would send it to the shell as a stray tab and close it.
                host.show_dev_tools(
                    Some(&WindowInfo::default()),
                    Some(&mut DevToolsClient::new()),
                    None,
                    None,
                )
            }
        }
        Command::Print => {
            if let Some(host) = host {
                host.print()
            }
        }
        Command::Find {
            text,
            backwards,
            request,
        } => {
            let (text, request, backwards) = (text.clone(), *request, *backwards);
            let next = with(|state| {
                state.pages.get_mut(&id).is_some_and(|page| {
                    let again = page.find.text == text;
                    page.find = Search {
                        text: text.clone(),
                        request,
                        forward: !backwards,
                        ..Search::default()
                    };
                    again
                })
            })
            .unwrap_or(false);
            if let Some(host) = host {
                host.find(
                    Some(&CefString::from(text.as_str())),
                    (!backwards).into(),
                    0,
                    next.into(),
                )
            }
        }
        Command::StopFind { clear } => {
            let clear = *clear;
            with(|state| {
                state
                    .pages
                    .get_mut(&id)
                    .map(|page| page.find = Search::default())
            });
            if let Some(host) = host {
                host.stop_finding(clear.into())
            }
        }
        Command::Script {
            code,
            world,
            gesture,
            await_promise,
            next_document,
            frames,
        } => {
            if let Some(serial) = serial {
                if *next_document {
                    let pending = Pending::new(serial);
                    if code.is_empty() {
                        return cancel_session_script(id, pending);
                    }
                    if let Some(frame) = browser.main_frame()
                        && with(|state| {
                            state
                                .pages
                                .get(&id)
                                .is_some_and(|page| !page.navigated && page.commits == 0)
                        }) == Some(true)
                    {
                        with(|state| {
                            if let Some(page) = state.pages.get_mut(&id) {
                                page.session_script_gen = page.session_script_gen.wrapping_add(1);
                                page.preparing_session = Some((code.clone(), pending));
                            }
                        });
                        frame.load_url(Some(&CefString::from("about:blank")));
                        return;
                    }
                    return prepare_session(id, pending, code.clone());
                }
                script(
                    id,
                    serial,
                    code.clone(),
                    *world,
                    *gesture,
                    *await_promise,
                    *frames,
                )
            }
        }
        Command::Capture { max_width } => {
            if let Some(serial) = serial {
                capture(id, serial, *max_width)
            }
        }
        // A link the page's owner let be a window (`popups.rs`).
        Command::Popup { url } => popups::open(id, browser, url),
        // The sidebar's media player's buttons, and its progress bar (`media-page.ts`).
        // `command.rs` lets through only the player's own actions.
        Command::MediaAction { action } => media_call(id, "mediaAction", json!(action)),
        Command::MediaSeek { seconds } => {
            if seconds.is_finite() && *seconds >= 0. {
                media_call(id, "mediaSeek", json!(seconds))
            }
        }
        // Agent control's requests (`engine/chromium/devtools.ts`).
        Command::Agent { action } => agent(id, serial, action, &envelope.raw),
        _ => {
            if let Some(serial) = serial {
                let op = envelope.raw.get("op").and_then(Value::as_str).unwrap_or_default();
                reply(serial, Err(format!("Chromium pages do not do {op} yet")))
            }
        }
    }
}
