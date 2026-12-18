//! Each page's CEF handlers: loads, display, life span, dialogs, focus, find, requests, permissions.

use super::*;

/// A page's handlers, made once for its client and given each time CEF asks for one.
#[derive(Clone)]
pub(crate) struct Handlers {
    pub(crate) display: DisplayHandler,
    pub(crate) life_span: LifeSpanHandler,
    pub(crate) load: LoadHandler,
    pub(crate) focus: FocusHandler,
    pub(crate) find: FindHandler,
    pub(crate) requests: RequestHandler,
    pub(crate) downloads: DownloadHandler,
    pub(crate) permissions: PermissionHandler,
    #[cfg(target_os = "macos")]
    pub(crate) dialogs: JsdialogHandler,
    #[cfg(target_os = "macos")]
    pub(crate) menus: ContextMenuHandler,
}

// Developer Tools' client: Chromium's defaults, in a window of its own.
wrap_client! {
    pub(crate) struct DevToolsClient;

    impl Client {}
}

wrap_client! {
    pub(crate) struct BarkClient {
        handlers: Handlers,
    }

    impl Client {
        #[cfg(not(target_os="macos"))]
        fn keyboard_handler(&self) -> Option<KeyboardHandler> {Some(desktop::keyboard())}
        #[cfg(target_os="macos")]
        fn keyboard_handler(&self) -> Option<KeyboardHandler> {Some(macos::PageKeys::new())}

        fn display_handler(&self) -> Option<DisplayHandler> {
            Some(self.handlers.display.clone())
        }
        fn life_span_handler(&self) -> Option<LifeSpanHandler> {
            Some(self.handlers.life_span.clone())
        }
        fn load_handler(&self) -> Option<LoadHandler> {
            Some(self.handlers.load.clone())
        }
        fn focus_handler(&self) -> Option<FocusHandler> {
            Some(self.handlers.focus.clone())
        }
        fn find_handler(&self) -> Option<FindHandler> {
            Some(self.handlers.find.clone())
        }
        fn request_handler(&self) -> Option<RequestHandler> {
            Some(self.handlers.requests.clone())
        }
        fn download_handler(&self) -> Option<DownloadHandler> {
            Some(self.handlers.downloads.clone())
        }
        fn permission_handler(&self) -> Option<PermissionHandler> {
            Some(self.handlers.permissions.clone())
        }
        #[cfg(target_os = "macos")]
        fn jsdialog_handler(&self) -> Option<JsdialogHandler> {
            Some(self.handlers.dialogs.clone())
        }
        #[cfg(target_os = "macos")]
        fn context_menu_handler(&self) -> Option<ContextMenuHandler> {
            Some(self.handlers.menus.clone())
        }
    }
}

impl BarkClient {
    /// The client of the page `id`.
    pub(crate) fn make(id: i64) -> Client {
        BarkClient::new(Handlers {
            display: BarkDisplay::new(),
            life_span: BarkLifeSpan::new(id),
            load: BarkLoad::new(),
            focus: BarkFocus::new(),
            find: BarkFind::new(),
            requests: BarkRequests::new(),
            downloads: BarkDownloads::new(),
            permissions: BarkPermissions::new(),
            #[cfg(target_os = "macos")]
            dialogs: BarkDialogs::new(),
            #[cfg(target_os = "macos")]
            menus: macos::menus(true),
        })
    }
}

/// Where the page is among its Back and Forward now.
pub(crate) fn trail(browser: &Browser) -> Trail {
    let found = Rc::new(RefCell::new(Trail::default()));
    if let Some(host) = browser.host() {
        let mut visitor = BarkTrail::new(found.clone());
        host.navigation_entries(Some(&mut visitor), 0);
    }
    found.take()
}

wrap_navigation_entry_visitor! {
    pub(crate) struct BarkTrail {
        found: Rc<RefCell<Trail>>,
    }

    impl NavigationEntryVisitor {
        fn visit(
            &self,
            entry: Option<&mut NavigationEntry>,
            current: ::std::os::raw::c_int,
            index: ::std::os::raw::c_int,
            total: ::std::os::raw::c_int,
        ) -> ::std::os::raw::c_int {
            let mut found = self.found.borrow_mut();
            found.total = total;
            if current == 1 {
                found.index = index;
            }
            let url = entry.map(|entry| CefString::from(&entry.url()).to_string()).unwrap_or_default();
            found.urls.push(url);
            1
        }
    }
}

/// How the page came from `before` to `now` (`step` in `transport.ts`); `moved` when Chromium says it
/// went Back or Forward. A step to the next entry is a move along them when that entry was there before,
/// at the same address, and nothing ahead of it went: a new entry drops what was ahead.
pub(crate) fn step(before: &Trail, now: &Trail, moved: bool) -> Value {
    let kept = |at: i32| {
        let at = usize::try_from(at).ok();
        at.and_then(|at| before.urls.get(at)) == at.and_then(|at| now.urls.get(at))
    };
    if before.total == 0 {
        json!({ "entry": "Push" })
    } else if moved {
        json!({ "entry": "Move", "by": now.index - before.index })
    } else if now.index == before.index && now.total <= before.total {
        json!({ "entry": "Replace" })
    } else if now.index == before.index + 1
        && !(now.total == before.total && now.total > now.index && kept(now.index))
    {
        json!({ "entry": "Push" })
    } else {
        json!({ "entry": "Move", "by": now.index - before.index })
    }
}

/// The page's new place among its Back and Forward, with the step that took it there.
pub(crate) fn stepped(id: i64, browser: &Browser, moved: bool) -> Value {
    let now = trail(browser);
    with(|state| {
        let page = state.pages.get_mut(&id)?;
        let before = std::mem::replace(&mut page.trail, now.clone());
        Some(step(&before, &now, moved))
    })
    .flatten()
    .unwrap_or_else(|| json!({}))
}

wrap_load_handler! {
    pub(crate) struct BarkLoad;

    impl LoadHandler {
        fn on_loading_state_change(
            &self,
            browser: Option<&mut Browser>,
            is_loading: ::std::os::raw::c_int,
            _can_go_back: ::std::os::raw::c_int,
            _can_go_forward: ::std::os::raw::c_int,
        ) {
            let Some(id) = page_of(browser) else { return };
            let loading = is_loading == 1;
            // CEF has no script agent until its first document. A new tab can
            // prepare a transfer here before the shell's navigation starts.
            if with(|state| state.pages.get(&id).is_some_and(|page| page.navigated)) != Some(true) {
                if !loading
                    && let Some((source, pending)) =
                        with(|state| state.pages.get_mut(&id)?.preparing_session.take()).flatten()
                {
                    prepare_session(id, pending, source);
                }
                return;
            }
            let (was, failed) = with(|state| {
                state.pages.get_mut(&id).map(|page| {
                    let was = std::mem::replace(&mut page.loading, loading);
                    if loading && !was {
                        page.failed = None;
                    }
                    // Where it was going is where it went, or nowhere.
                    if !loading {
                        page.navigating = None;
                    }
                    (was, page.failed.is_some())
                })
            })
            .flatten()
            .unwrap_or((loading, false));
            if loading && !was {
                emit("Start", id, json!({}));
            } else if !loading && was && !failed {
                emit("Finish", id, json!({}));
                #[cfg(target_os = "macos")]
                resolve_icon(id, false);
            }
        }

        fn on_load_start(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            transition_type: TransitionType,
        ) {
            let Some(frame) = frame.filter(|frame| frame.is_main() == 1) else { return };
            let Some(browser) = browser.cloned() else { return };
            let Some(id) = shown_page(Some(&mut browser.clone())) else { return };
            let url = CefString::from(&frame.url()).to_string();
            let kind = sys::cef_transition_type_t::from(transition_type) as u32;
            let moved = kind & sys::cef_transition_type_t::TT_FORWARD_BACK_FLAG as u32 != 0;
            let mut event = stepped(id, &browser, moved);
            let restore_dark = with(|state| {
                state.pages.get_mut(&id).map(|page| {
                    page.commits += 1;
                    page.url = url.clone();
                    page.navigating = None;
                    // A document at another address than the load that failed: that failure was of a
                    // load this one cut short, and this one ends as it ends. The page Chromium shows
                    // for a failure is at the address that failed, and a stopped load shows none.
                    if page
                        .failed
                        .as_ref()
                        .is_some_and(|failed| failed.aborted || failed.url != url)
                    {
                        page.failed = None;
                    }
                    // A new document has none of the last one's worlds or native-dark detection.
                    page.worlds.clear();
                    std::mem::replace(&mut page.native_dark, false) && page.dark
                })
            })
            .flatten()
            .unwrap_or(false);
            if restore_dark {
                apply_dark_override(id);
            }
            discard_session_script(id);
            event["url"] = url.into();
            emit("Commit", id, event);
            emit("Favicon", id, json!({ "icon": "" }));
            sound::reset(id);
        }

        fn on_load_error(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            error_code: Errorcode,
            error_text: Option<&CefString>,
            failed_url: Option<&CefString>,
        ) {
            if frame.is_none_or(|frame| frame.is_main() != 1) {
                return;
            }
            let Some(id) = shown_page(browser) else { return };
            discard_session_script(id);
            let url = failed_url.map(text).unwrap_or_default();
            let code = sys::cef_errorcode_t::from(error_code) as i32;
            with(|state| {
                state.pages.get_mut(&id).map(|page| {
                    page.navigating = None;
                    page.failed = Some(Failure {
                        url,
                        aborted: code == ERR_ABORTED,
                    });
                })
            });
            let message = error_text.map(text).unwrap_or_default();
            emit("Failed", id, json!({ "message": message, "code": code }));
        }
    }
}

wrap_display_handler! {
    pub(crate) struct BarkDisplay;

    impl DisplayHandler {
        fn on_favicon_urlchange(
            &self,
            browser: Option<&mut Browser>,
            icon_urls: Option<&mut CefStringList>,
        ) {
            #[cfg(target_os = "macos")]
            macos::favicon(browser, icon_urls);
            #[cfg(not(target_os = "macos"))]
            desktop::favicon(browser, icon_urls);
        }
        fn on_address_change(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            url: Option<&CefString>,
        ) {
            if frame.is_none_or(|frame| frame.is_main() != 1) {
                return;
            }
            let Some(browser) = browser.cloned() else { return };
            let Some(id) = shown_page(Some(&mut browser.clone())) else { return };
            let url = url.map(text).unwrap_or_default();
            let commits = with(|state| state.pages.get(&id).map(|page| page.commits)).flatten();
            // A new document says its address as it commits (`on_load_start`), in the same turn: an
            // address said with no commit after it is a move within the document.
            later(0, Box::new(move || {
                let same = with(|state| {
                    state
                        .pages
                        .get(&id)
                        .map(|page| Some(page.commits) != commits || page.url == url)
                })
                .flatten()
                .unwrap_or(true);
                if same {
                    return;
                }
                let mut event = stepped(id, &browser, false);
                with(|state| state.pages.get_mut(&id).map(|page| page.url = url.clone()));
                event["url"] = url.into();
                emit("InPage", id, event);
            }));
        }

        fn on_title_change(&self, browser: Option<&mut Browser>, title: Option<&CefString>) {
            let Some(id) = shown_page(browser) else { return };
            let title = title.map(text).unwrap_or_default();
            let has_title = !title.is_empty();
            emit("Title", id, json!({ "title": title }));
            // `<title>` arrives as soon as `<head>` parses — often 0.5–2 s before `window.onload`
            // (`Finish` / `on_favicon_urlchange`). Probe `<link rel="icon">` immediately so the
            // sidebar icon lands right beside the title.
            #[cfg(target_os = "macos")]
            if has_title {
                macos::resolve_icon(id, true);
            }
        }

        // An element shown full screen (a video's button, `requestFullscreen`): the shell fills the window
        // with the page, and puts it back once the page leaves full screen (`FullScreen` in `view.ts`).
        fn on_fullscreen_mode_change(&self, browser: Option<&mut Browser>, fullscreen: ::std::os::raw::c_int) {
            let Some(id) = shown_page(browser) else { return };
            emit("FullScreen", id, json!({ "value": fullscreen == 1 }));
        }
    }
}

/// What a browser's close is, when Chromium asks (`do_close`).
pub(crate) enum Closing {
    /// The shell closed it, or let it go before it was made: its view goes.
    Ours(Option<View>),
    /// The page asked to close itself (`window.close()`), which the shell hears and decides.
    Asked(i64),
    Nothing,
}

wrap_life_span_handler! {
    pub(crate) struct BarkLifeSpan {
        id: i64,
    }

    impl LifeSpanHandler {
        fn on_after_created(&self, browser: Option<&mut Browser>) {
            match browser {
                Some(browser) if is_sweeper(self.id) => sweeper_made(self.id, browser.clone()),
                Some(browser) => made(self.id, browser.clone()),
                None => {}
            }
        }

        fn on_before_popup(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            popup_id: ::std::os::raw::c_int,
            target_url: Option<&CefString>,
            _target_frame_name: Option<&CefString>,
            target_disposition: WindowOpenDisposition,
            _user_gesture: ::std::os::raw::c_int,
            popup_features: Option<&PopupFeatures>,
            window_info: Option<&mut WindowInfo>,
            client: Option<&mut Option<Client>>,
            _settings: Option<&mut BrowserSettings>,
            _extra_info: Option<&mut Option<DictionaryValue>>,
            _no_javascript_access: Option<&mut ::std::os::raw::c_int>,
        ) -> ::std::os::raw::c_int {
            // A window the page asks a size of is made here, keeping its opener (`popups.rs`); for any
            // other the page stays where it is, and the shell opens the link in a tab, or a window
            // (`Open` in `view.ts`).
            let Some(browser) = browser else { return 1 };
            let source = browser.identifier();
            let Some(id) = shown_page(Some(browser)) else { return 1 };
            popups::before_popup(
                id,
                source,
                popup_id,
                target_url,
                target_disposition,
                popup_features,
                window_info,
                client,
            )
        }

        fn on_before_popup_aborted(&self, browser: Option<&mut Browser>, popup_id: ::std::os::raw::c_int) {
            if let Some(browser) = browser {
                popups::aborted(browser.identifier(), popup_id);
            }
        }

        fn do_close(&self, browser: Option<&mut Browser>) -> ::std::os::raw::c_int {
            // The shell closes its pages, and never their window: Chromium's view leaves its container,
            // which is the close of a browser in a view of the app's own.
            let Some(browser) = browser else { return 1 };
            let key = browser.identifier();
            let closing = with(|state| {
                if let Some((_, container)) = state.closing.get(&key) {
                    return Closing::Ours(container.as_ref().map(Container::view));
                }
                let Some(page) = state.ids.get(&key).and_then(|id| state.pages.get_mut(id)) else {
                    return Closing::Nothing;
                };
                if std::mem::replace(&mut page.close_asked, true) {
                    return Closing::Nothing;
                }
                state.ids.get(&key).map_or(Closing::Nothing, |id| Closing::Asked(*id))
            })
            .unwrap_or(Closing::Nothing);
            #[cfg(not(target_os="macos"))]
            if matches!(closing, Closing::Ours(_)) { return 0; }
            match closing {
                Closing::Ours(Some(view)) => teardown(view),
                // As a WebKit page's `window.close()` is: the shell closes it, or keeps it.
                Closing::Asked(id) => emit("Close", id, json!({})),
                _ => {}
            }
            1
        }

        fn on_before_close(&self, browser: Option<&mut Browser>) {
            let Some(browser) = browser else { return };
            let key = browser.identifier();
            let gone = with(|state| {
                state.starting.retain(|(at, _)| *at != key);
                state.unloading.remove(&key);
                if let Some((id, container)) = state.closing.remove(&key) {
                    return Some((id, container, false));
                }
                // Kept for its downloads, and gone by itself (its page closed itself as it unloaded).
                if let Some((id, _, container)) = state.parked.remove(&key) {
                    return Some((id, container, false));
                }
                // Gone without the shell letting it go.
                let id = state.ids.remove(&key)?;
                let page = state.pages.remove(&id)?;
                Some((id, page.container, true))
            })
            .flatten();
            for (asked, then) in take_answers(key) {
                then(asked, Err("The page closed".into()));
            }
            let Some((id, container, unasked)) = gone else { return };
            if unasked {
                forget_questions(id);
                #[cfg(target_os = "macos")]
                forget_dialogs(id);
                sound::forget(id);
                popups::close_of(Some(id));
            }
            if let Some(container) = container {
                release(id, container);
            }
        }
    }
}

/// Shows the page `id`'s dialog (`kind`: `alert`, `confirm`, `prompt`, or `leave` before it unloads) as a
/// WebKit page's is (`PageDialogs`), and answers Chromium once the sheet is answered. Chromium may take
/// the dialog away first (`forget_dialogs`): an answer after that settles nothing.
#[cfg(target_os = "macos")]
pub(crate) fn dialog(
    id: i64,
    kind: &str,
    origin: &str,
    message: &str,
    fill: &str,
    callback: JsdialogCallback,
) {
    let Some(token) = with(|state| {
        state.next_dialog += 1;
        state.dialogs.insert(state.next_dialog, (id, callback));
        state.next_dialog
    }) else {
        return;
    };
    let c = |text: &str| CString::new(text.replace('\0', "")).unwrap_or_default();
    let (kind, origin, message, fill) = (c(kind), c(origin), c(message), c(fill));
    // SAFETY: on the main thread, with C strings that live through the call; Swift calls `answered` once
    // with the token, as a plain number.
    unsafe {
        bark_chromium_dialog(
            id,
            kind.as_ptr(),
            origin.as_ptr(),
            message.as_ptr(),
            fill.as_ptr(),
            token as usize as *mut c_void,
            answered,
        )
    };
    extern "C" fn answered(context: *mut c_void, accepted: bool, typed: *const c_char) {
        // SAFETY: Swift passes a NUL-terminated string that lives for this call.
        let typed = unsafe { CStr::from_ptr(typed) }
            .to_string_lossy()
            .into_owned();
        let token = context as usize as u64;
        let waiting = with(|state| state.dialogs.remove(&token)).flatten();
        if let Some((_, callback)) = waiting {
            callback.cont(accepted.into(), Some(&CefString::from(typed.as_str())));
        }
    }
}

/// The page `id`'s dialogs are over (it closed, or Chromium dropped them): each callback goes unanswered,
/// which Chromium takes as dismissed, and Swift takes the sheets away.
#[cfg(target_os = "macos")]
pub(crate) fn forget_dialogs(id: i64) {
    let had = with(|state| {
        let before = state.dialogs.len();
        state.dialogs.retain(|_, (page, _)| *page != id);
        before != state.dialogs.len()
    })
    .unwrap_or(false);
    if had {
        // SAFETY: on the main thread.
        #[cfg(target_os = "macos")]
        unsafe {
            bark_chromium_dismiss(id)
        }
    }
}

#[cfg(target_os = "macos")]
wrap_jsdialog_handler! {
    pub(crate) struct BarkDialogs;

    impl JsdialogHandler {
        fn on_jsdialog(
            &self,
            browser: Option<&mut Browser>,
            origin_url: Option<&CefString>,
            dialog_type: JsdialogType,
            message_text: Option<&CefString>,
            default_prompt_text: Option<&CefString>,
            callback: Option<&mut JsdialogCallback>,
            suppress_message: Option<&mut ::std::os::raw::c_int>,
        ) -> ::std::os::raw::c_int {
            let (Some(id), Some(callback)) = (popups::dialog_owner(browser), callback) else {
                // Not a page of the shell's: nobody is asked, and the page hears it dismissed.
                if let Some(suppress) = suppress_message {
                    *suppress = 1;
                }
                return 0;
            };
            use sys::cef_jsdialog_type_t as J;
            let kind = match sys::cef_jsdialog_type_t::from(dialog_type) {
                J::JSDIALOGTYPE_CONFIRM => "confirm",
                J::JSDIALOGTYPE_PROMPT => "prompt",
                _ => "alert",
            };
            let (origin, message, fill) = (
                origin_url.map(text).unwrap_or_default(),
                message_text.map(text).unwrap_or_default(),
                default_prompt_text.map(text).unwrap_or_default(),
            );
            if !agent_dialog(id, kind, &origin, &message, &fill, callback) {
                dialog(id, kind, &origin, &message, &fill, callback.clone());
            }
            1
        }

        fn on_before_unload_dialog(
            &self,
            browser: Option<&mut Browser>,
            _message_text: Option<&CefString>,
            _is_reload: ::std::os::raw::c_int,
            callback: Option<&mut JsdialogCallback>,
        ) -> ::std::os::raw::c_int {
            let Some(callback) = callback else { return 0 };
            // A page the shell let go runs its `unload` (`dispose`): it leaves without asking.
            let key = browser.as_ref().map(|browser| browser.identifier());
            // So does one kept for its downloads (`parked`), whose page goes for a blank one.
            let let_go = with(|state| {
                key.is_some_and(|key| state.closing.contains_key(&key) || state.parked.contains_key(&key))
            })
            .unwrap_or(false);
            if let_go {
                callback.cont(1, Some(&CefString::from("")));
                return 1;
            }
            let Some(id) = popups::dialog_owner(browser) else { return 0 };
            // The shell closes it as a person would (`tryClose`): the shell asks, and calls its close off on Stay.
            let closing = with(|state| state.pages.get(&id).is_some_and(|page| page.trying_close)).unwrap_or(false);
            if closing {
                ask("Leave", id, Question::Leave(callback.clone()), json!({}));
                return 1;
            }
            // Browsers no longer show a page's own words here.
            if !agent_dialog(id, "leave", "", "", "", callback) {
                dialog(id, "leave", "", "", "", callback.clone());
            }
            1
        }

        fn on_reset_dialog_state(&self, browser: Option<&mut Browser>) {
            if let Some(id) = popups::dialog_owner(browser) {
                #[cfg(target_os = "macos")]
                forget_dialogs(id);
                forget_agent_dialogs(id);
                // Chromium took its "Leave site?" away: the shell's answer settles nothing, and the page
                // is no longer closing as a person closes it.
                with(|state| {
                    let before = state.questions.len();
                    state.questions.retain(|_, (page, question)| {
                        *page != id || !matches!(question, Question::Leave(_))
                    });
                    // Only a close whose question went: one about to ask (Chromium resets the page's
                    // other dialogs as a close begins) still closes as a person closes it.
                    if state.questions.len() < before
                        && let Some(page) = state.pages.get_mut(&id)
                    {
                        page.trying_close = false;
                    }
                });
            }
        }
    }
}

wrap_focus_handler! {
    pub(crate) struct BarkFocus;

    impl FocusHandler {
        fn on_got_focus(&self, browser: Option<&mut Browser>) {
            if let Some(id) = page_of(browser) {
                #[cfg(not(target_os="macos"))]
                bark_desktop::page_active(id);
                emit("Focus", id, json!({}));
            }
        }
    }
}

wrap_find_handler! {
    pub(crate) struct BarkFind;

    impl FindHandler {
        fn on_find_result(
            &self,
            browser: Option<&mut Browser>,
            _identifier: ::std::os::raw::c_int,
            count: ::std::os::raw::c_int,
            _selection_rect: Option<&Rect>,
            active_match_ordinal: ::std::os::raw::c_int,
            final_update: ::std::os::raw::c_int,
        ) {
            let Some(id) = page_of(browser) else { return };
            // Chromium counts in steps, and says which match is the active one in an update after the
            // one it calls final: the count is told once final, then again as the active match moves.
            let told = with(|state| {
                let search = &mut state.pages.get_mut(&id)?.find;
                if search.request == 0 {
                    return None;
                }
                let moved = active_match_ordinal > 0 && active_match_ordinal != search.active;
                if moved {
                    search.active = active_match_ordinal;
                }
                if final_update == 1 {
                    search.matches = Some(count);
                } else if !moved {
                    return None;
                }
                let step =
                    count > 0 && search.active == 0 && !std::mem::replace(&mut search.stepped, true);
                let again = step.then(|| (search.text.clone(), search.forward));
                Some((search.request, search.matches?, search.active, again))
            })
            .flatten();
            let Some((request, matches, active, again)) = told else { return };
            if let Some((text, forward)) = again {
                // The active match is told as the step lands, unless the shell asked another search,
                // or none, meanwhile.
                later(
                    0,
                    Box::new(move || {
                        let host = with(|state| {
                            let page = state.pages.get(&id)?;
                            (page.find.request == request && page.find.text == text)
                                .then(|| page.browser.host())
                                .flatten()
                        })
                        .flatten();
                        if let Some(host) = host {
                            host.find(Some(&CefString::from(text.as_str())), forward.into(), 0, 1)
                        }
                    }),
                );
                return;
            }
            emit(
                "Found",
                id,
                json!({
                    "request": request,
                    "found": matches > 0,
                    "matches": matches,
                    "active": active,
                }),
            );
        }
    }
}

/// Whether a request for `url` is of the page's own site, where it is or where it is going, rather than
/// of something it loads (`mainFrame` of `Certificate`).
pub(crate) fn main_frame_site(url: &str, shown: &str, navigating: Option<&str>) -> bool {
    same_site(url, shown) || navigating.is_some_and(|navigating| same_site(url, navigating))
}

/// Where a link opens that is not to open in its page (`Open` in `transport.ts`): a tab behind (⌘-click, a
/// middle click), a tab in front (⇧⌘-click) or a window (⇧-click). None for anything else.
pub(crate) fn elsewhere(disposition: WindowOpenDisposition) -> Option<&'static str> {
    use sys::cef_window_open_disposition_t as D;
    match sys::cef_window_open_disposition_t::from(disposition) {
        D::CEF_WOD_NEW_BACKGROUND_TAB => Some("BackgroundTab"),
        D::CEF_WOD_NEW_FOREGROUND_TAB => Some("ForegroundTab"),
        D::CEF_WOD_NEW_WINDOW => Some("NewWindow"),
        _ => None,
    }
}

fn resource_kind(resource: ResourceType) -> Option<&'static str> {
    use ResourceType as R;
    Some(match resource {
        R::MAIN_FRAME | R::NAVIGATION_PRELOAD_MAIN_FRAME => return None,
        R::SUB_FRAME | R::NAVIGATION_PRELOAD_SUB_FRAME => "subdocument",
        R::SCRIPT | R::WORKER | R::SHARED_WORKER | R::SERVICE_WORKER => "script",
        R::STYLESHEET => "stylesheet",
        R::IMAGE | R::FAVICON => "image",
        R::FONT_RESOURCE => "font",
        R::OBJECT | R::PLUGIN_RESOURCE => "object",
        R::MEDIA => "media",
        R::XHR => "xhr",
        R::PING => "ping",
        R::CSP_REPORT => "csp_report",
        _ => "other",
    })
}

/// What blocking asks of a request: whether it is blocked, and for the page it was blocked in, that it was
/// (`Blocked`). The page's address is its main frame's; a request no page makes (a Service Worker's, a
/// shared worker's) is the worker's origin's.
fn blocked(
    browser: Option<&mut Browser>,
    request: &Request,
    url: &str,
    initiator: &str,
    profile: &str,
) -> bool {
    let Some(kind) = resource_kind(request.resource_type()) else {
        return false;
    };
    let method = CefString::from(&request.method()).to_string();
    let page = browser
        .as_ref()
        .and_then(|browser| browser.main_frame())
        .map(|frame| CefString::from(&frame.url()).to_string())
        .unwrap_or_else(|| initiator.to_owned());
    if !blocking::blocks(url, &page, profile, initiator, kind, &method) {
        return false;
    }
    if let Some(browser) = browser {
        let key = browser.identifier();
        let url = url.to_owned();
        on_main(Box::new(move || {
            if let Some(id) = with(|state| state.ids.get(&key).copied()).flatten() {
                emit("Blocked", id, json!({ "url": url }));
            }
        }));
    }
    true
}

/// Where a redirect to a blocked address goes instead: nowhere, as Chromium refuses to redirect a request
/// to a `data:` address (`ERR_UNSAFE_REDIRECT`), with no lookup of any name.
pub(crate) const BLOCKED_REDIRECT: &str = "data:,";

wrap_resource_request_handler! {
    pub(crate) struct BarkResources {
        profile: String,
        initiator: String,
    }

    impl ResourceRequestHandler {
        // On the network thread, before the request leaves: a request the rules block goes nowhere, and the
        // page's count of what it had blocked goes up (`Blocked`). A page's own document always loads.
        fn on_before_resource_load(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            request: Option<&mut Request>,
            _callback: Option<&mut Callback>,
        ) -> ReturnValue {
            let Some(request) = request else {
                return ReturnValue::CONTINUE;
            };
            let url = CefString::from(&request.url()).to_string();
            if blocked(browser, request, &url, &self.initiator, &self.profile) {
                ReturnValue::CANCEL
            } else {
                ReturnValue::CONTINUE
            }
        }

        // A redirect from an address the rules let through to one they block goes nowhere either, as CEF
        // asks nothing else of the request at its next address.
        fn on_resource_redirect(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            request: Option<&mut Request>,
            _response: Option<&mut Response>,
            new_url: Option<&mut CefString>,
        ) {
            let (Some(request), Some(new_url)) = (request, new_url) else {
                return;
            };
            let url = new_url.to_string();
            if blocked(browser, request, &url, &self.initiator, &self.profile) {
                *new_url = CefString::from(BLOCKED_REDIRECT);
            }
        }
    }
}

wrap_request_context_handler! {
    pub(crate) struct BarkContext {
        profile: String,
    }

    impl RequestContextHandler {
        fn on_request_context_initialized(&self, request_context: Option<&mut RequestContext>) {
            if let Some(context) = request_context {
                set_profile_prefs(context, "a profile");
            }
        }

        // Every request of the profile's, a page's or a worker's that has no page: nothing is asked of each
        // while blocking is off, nor of a download.
        fn resource_request_handler(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            _request: Option<&mut Request>,
            _is_navigation: ::std::os::raw::c_int,
            is_download: ::std::os::raw::c_int,
            request_initiator: Option<&CefString>,
            _disable_default_handling: Option<&mut ::std::os::raw::c_int>,
        ) -> Option<ResourceRequestHandler> {
            (blocking::active() && is_download == 0).then(|| {
                BarkResources::new(
                    self.profile.clone(),
                    request_initiator.map(|each| each.to_string()).unwrap_or_default(),
                )
            })
        }
    }
}

wrap_request_handler! {
    pub(crate) struct BarkRequests;

    impl RequestHandler {
        fn on_open_urlfrom_tab(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            target_url: Option<&CefString>,
            target_disposition: WindowOpenDisposition,
            _user_gesture: ::std::os::raw::c_int,
        ) -> ::std::os::raw::c_int {
            // A plain link pressed with ⌘, ⇧⌘ or the middle button: the page stays where it is, and the
            // shell opens the link where it was asked to, as it does a popup.
            let (Some(id), Some(disposition)) = (shown_page(browser), elsewhere(target_disposition))
            else {
                return 0;
            };
            let url = target_url.map(text).unwrap_or_default();
            emit("Open", id, json!({ "url": url, "disposition": disposition }));
            1
        }

        fn on_render_process_terminated(
            &self,
            browser: Option<&mut Browser>,
            _status: TerminationStatus,
            _error_code: ::std::os::raw::c_int,
            _error_string: Option<&CefString>,
        ) {
            if let Some(id) = page_of(browser) {
                with(|state| {
                    state.pages.get_mut(&id).map(|page| {
                        page.unresponsive = None;
                        // A crash ends any load in flight, as WebKit's `terminated` does: otherwise a
                        // reload started before CEF's `is_loading = 0` sees `was == true` and drops `Start`.
                        page.loading = false;
                        page.navigating = None;
                    })
                });
                emit("Crash", id, json!({}));
            }
        }

        // Chromium's hang monitor: the page has not answered input for a while. The shell asks whether
        // to wait or kill it ("Page Unresponsive"), and Chromium waits for the answer (`hang`). Chromium
        // says nothing while a debugger is attached to the page, which this process's own DevTools
        // session counts as without Bark's build of it (`docs/engines.md`).
        fn on_render_process_unresponsive(
            &self,
            browser: Option<&mut Browser>,
            callback: Option<&mut UnresponsiveProcessCallback>,
        ) -> ::std::os::raw::c_int {
            let (Some(id), Some(callback)) = (shown_page(browser), callback) else { return 0 };
            with(|state| state.pages.get_mut(&id).map(|page| page.unresponsive = Some(callback.clone())));
            emit("Unresponsive", id, json!({}));
            1
        }

        fn on_render_process_responsive(&self, browser: Option<&mut Browser>) {
            let Some(id) = page_of(browser) else { return };
            let waited = with(|state| state.pages.get_mut(&id)?.unresponsive.take()).flatten();
            if waited.is_some() {
                emit("Responsive", id, json!({}));
            }
        }

        fn on_before_browse(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            request: Option<&mut Request>,
            user_gesture: ::std::os::raw::c_int,
            _is_redirect: ::std::os::raw::c_int,
        ) -> ::std::os::raw::c_int {
            let Some(request) = request else { return 0 };
            let url = CefString::from(&request.url()).to_string();
            let scheme = url.split(':').next().unwrap_or_default().to_lowercase();
            let main_frame = frame.as_ref().is_none_or(|frame| frame.is_main() == 1);
            // A window the page opened asks as the page does (`popups.rs`).
            let popup = browser.as_ref().is_some_and(|browser| popups::is_popup(browser.identifier()));
            let id = popups::asker_of(browser);
            if WEB_SCHEMES.contains(&scheme.as_str()) {
                // What it or a frame in it stores is the profile's to clear.
                if let Some(id) = id {
                    remember(id, &url);
                }
                // Where its main frame goes, which a certificate or a sign-in of that site is the page's.
                if main_frame && !popup && let Some(id) = id {
                    with(|state| {
                        state.pages.get_mut(&id).map(|page| page.navigating = Some(url.clone()))
                    });
                }
                return 0;
            }
            // A link another app opens never loads here, whether or not the person lets it open.
            let Some(id) = id else { return 1 };
            let source = frame
                .filter(|frame| frame.is_main() != 1)
                .map(|frame| CefString::from(&frame.url()).to_string())
                .or_else(|| with(|state| state.pages.get(&id).map(|page| page.url.clone())).flatten())
                .unwrap_or_default();
            later(0, Box::new(move || external(id, url, source, main_frame, user_gesture == 1)));
            1
        }

        fn auth_credentials(
            &self,
            browser: Option<&mut Browser>,
            origin_url: Option<&CefString>,
            is_proxy: ::std::os::raw::c_int,
            host: Option<&CefString>,
            port: ::std::os::raw::c_int,
            realm: Option<&CefString>,
            _scheme: Option<&CefString>,
            callback: Option<&mut AuthCallback>,
        ) -> ::std::os::raw::c_int {
            let (Some(browser), Some(callback)) = (browser, callback) else { return 0 };
            let host = host.map(text).unwrap_or_default();
            let proxy = is_proxy == 1;
            let secure = origin_url.map(text).is_none_or(|url| !url.starts_with("http:"));
            let host = if proxy || port != if secure { 443 } else { 80 } {
                format!("{host}:{port}")
            } else {
                host
            };
            let realm = realm.map(text).unwrap_or_default();
            let asked = SignInCrossing(browser.clone(), callback.clone());
            // Chromium asks on its network thread; the pages are the main thread's.
            on_main(Box::new(move || {
                let (mut browser, callback) = asked.into_inner();
                let Some(id) = popups::asker_of(Some(&mut browser)) else { return callback.cancel() };
                ask(
                    "SignIn",
                    id,
                    Question::SignIn(callback),
                    json!({ "host": host, "realm": realm, "proxy": proxy }),
                );
            }));
            1
        }

        fn on_certificate_error(
            &self,
            browser: Option<&mut Browser>,
            cert_error: Errorcode,
            request_url: Option<&CefString>,
            ssl_info: Option<&mut Sslinfo>,
            callback: Option<&mut Callback>,
        ) -> ::std::os::raw::c_int {
            let Some(callback) = callback else { return 0 };
            let Some(id) = popups::asker_of(browser) else {
                callback.cancel();
                return 1;
            };
            let code = sys::cef_errorcode_t::from(cert_error) as i32;
            let url = request_url.map(text).unwrap_or_default();
            // Chromium asks only of what a frame goes to: the page's own site, or a frame's in it,
            // which the shell refuses as it does WebKit's.
            let main_frame = with(|state| {
                state.pages.get(&id).is_some_and(|page| {
                    main_frame_site(&url, &page.url, page.navigating.as_deref())
                })
            })
            .unwrap_or(false);
            ask(
                "Certificate",
                id,
                Question::Trust(callback.clone()),
                json!({
                    "url": url,
                    "error": certificate_error(code),
                    "fingerprint": ssl_info.map(|info| fingerprint(info)).unwrap_or_default(),
                    "mainFrame": main_frame,
                }),
            );
            1
        }
    }
}

wrap_permission_handler! {
    pub(crate) struct BarkPermissions;

    impl PermissionHandler {
        fn on_request_media_access_permission(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            requesting_origin: Option<&CefString>,
            requested_permissions: u32,
            callback: Option<&mut MediaAccessCallback>,
        ) -> ::std::os::raw::c_int {
            let Some(callback) = callback else { return 0 };
            // Not a page of the shell's: refused here, rather than in Chrome's own prompt.
            let Some(id) = popups::asker_of(browser) else {
                callback.cancel();
                return 1;
            };
            use sys::cef_media_access_permission_types_t as M;
            let audio = M::CEF_MEDIA_PERMISSION_DEVICE_AUDIO_CAPTURE as u32;
            let video = M::CEF_MEDIA_PERMISSION_DEVICE_VIDEO_CAPTURE as u32;
            // The screen, or what it plays, is never given.
            let asked = permissions_of(&[
                (requested_permissions & video != 0, "Camera"),
                (requested_permissions & audio != 0, "Microphone"),
            ]);
            let Some(permissions) = asked.filter(|_| requested_permissions & !(audio | video) == 0)
            else {
                callback.cancel();
                return 1;
            };
            let source = requesting_origin.map(text).and_then(|url| origin_of(&url)).unwrap_or_default();
            ask(
                "Permission",
                id,
                Question::Media(callback.clone(), requested_permissions),
                json!({
                    "permissions": permissions,
                    "source": source,
                    "mainFrame": frame.is_none_or(|frame| frame.is_main() == 1),
                }),
            );
            1
        }

        fn on_show_permission_prompt(
            &self,
            browser: Option<&mut Browser>,
            prompt_id: u64,
            requesting_origin: Option<&CefString>,
            requested_permissions: u32,
            callback: Option<&mut PermissionPromptCallback>,
        ) -> ::std::os::raw::c_int {
            let Some(callback) = callback else { return 0 };
            let Some(id) = popups::asker_of(browser) else {
                callback.cont(PermissionRequestResult::DENY);
                return 1;
            };
            use sys::cef_permission_request_types_t as P;
            let camera = P::CEF_PERMISSION_TYPE_CAMERA_STREAM as u32;
            let microphone = P::CEF_PERMISSION_TYPE_MIC_STREAM as u32;
            let location = P::CEF_PERMISSION_TYPE_GEOLOCATION as u32;
            // Anything else a site asks of Chromium (notifications, the clipboard, MIDI) is refused.
            let asked = permissions_of(&[
                (requested_permissions & camera != 0, "Camera"),
                (requested_permissions & microphone != 0, "Microphone"),
                (requested_permissions & location != 0, "Location"),
            ]);
            let Some(permissions) =
                asked.filter(|_| requested_permissions & !(camera | microphone | location) == 0)
            else {
                callback.cont(PermissionRequestResult::DENY);
                return 1;
            };
            let source = requesting_origin.map(text).and_then(|url| origin_of(&url)).unwrap_or_default();
            ask(
                "Permission",
                id,
                Question::Prompt(callback.clone(), prompt_id),
                json!({
                    "permissions": permissions,
                    "mainFrame": own_origin(id, &source),
                    "source": source,
                }),
            );
            1
        }

        fn on_dismiss_permission_prompt(
            &self,
            _browser: Option<&mut Browser>,
            prompt_id: u64,
            _result: PermissionRequestResult,
        ) {
            // The prompt went without the shell's answer (the page left, or closed): the question goes
            // with it, and an answer that comes after settles nothing.
            let gone = with(|state| {
                let serial = state.questions.iter().find_map(|(serial, (_, question))| {
                    matches!(question, Question::Prompt(_, id) if *id == prompt_id).then_some(*serial)
                })?;
                state.questions.remove(&serial)
            })
            .flatten();
            drop(gone);
        }
    }
}

wrap_download_handler! {
    pub(crate) struct BarkDownloads;

    impl DownloadHandler {
        fn can_download(
            &self,
            _browser: Option<&mut Browser>,
            _url: Option<&CefString>,
            _request_method: Option<&CefString>,
        ) -> ::std::os::raw::c_int {
            1
        }

        fn on_before_download(
            &self,
            browser: Option<&mut Browser>,
            download_item: Option<&mut DownloadItem>,
            suggested_name: Option<&CefString>,
            callback: Option<&mut BeforeDownloadCallback>,
        ) -> ::std::os::raw::c_int {
            // Never `0`, which has Chrome save the download where it would, unasked: one that cannot
            // be placed is cancelled, by letting `callback` go unanswered.
            let (Some(item), Some(callback)) = (download_item, callback) else { return 1 };
            let key = item.id();
            let browser = browser.map(|browser| browser.identifier());
            let url = CefString::from(&item.url()).to_string();
            let original = CefString::from(&item.original_url()).to_string();
            let placed = with(|state| {
                let page = browser.and_then(|browser| state.ids.get(&browser).copied().or_else(|| popups::opener_of(browser)));
                let profile = page.and_then(|page| state.pages.get(&page)).map(|page| page.profile.clone());
                let (Some(page), Some(profile), false) = (page, profile, state.ended.contains(&key))
                else {
                    // No page of the shell's: it ends here, unheard of.
                    let item = state.downloads.remove(&key).and_then(|download| download.flow.item);
                    state.ended.insert(key);
                    return Err(item);
                };
                let started = state.starting.iter().position(|(at, from)| {
                    Some(*at) == browser && (*from == original || *from == url)
                });
                let shell = started.map(|at| state.starting.remove(at)).is_some();
                let download = state.downloads.entry(key).or_default();
                download.announced = true;
                download.profile = profile.clone();
                download.browser = browser;
                let steps = download.flow.before(callback.clone());
                Ok((page, profile, shell, steps))
            })
            .unwrap_or(Err(None));
            let (page, profile, shell, steps) = match placed {
                Ok(placed) => placed,
                Err(item) => {
                    if let Some(item) = item {
                        item.cancel();
                    }
                    // A browser kept for this download alone has nothing left to keep it.
                    if let Some(browser) = browser {
                        unpark(browser, false);
                    }
                    return 1;
                }
            };
            let mut fields = json!({
                "profile": profile,
                "url": url,
                "name": suggested_name.map(text).unwrap_or_default(),
            });
            if !shell {
                fields["page"] = page.into();
            }
            if item.total_bytes() > 0 {
                fields["total"] = item.total_bytes().into();
            }
            emit("Download", i64::from(key), fields);
            run_steps(steps);
            beat();
            1
        }

        fn on_download_updated(
            &self,
            browser: Option<&mut Browser>,
            download_item: Option<&mut DownloadItem>,
            callback: Option<&mut DownloadItemCallback>,
        ) {
            let Some(item) = download_item else { return };
            let key = item.id();
            let from = browser.map(|browser| browser.identifier());
            let callback = callback.map(|callback| callback.clone());
            let ended = if item.is_complete() == 1 {
                Some("Completed")
            } else if item.is_canceled() == 1 {
                Some("Cancelled")
            } else if item.is_interrupted() == 1 {
                Some("Interrupted")
            } else {
                None
            };
            let found = with(|state| {
                if state.ended.contains(&key) {
                    // Over for the shell and still going in Chromium: it is cancelled now.
                    return Err(callback.clone().filter(|_| ended.is_none()));
                }
                // The first word of it may come before `on_before_download`.
                let download = state.downloads.entry(key).or_default();
                download.browser = download.browser.or(from);
                let steps = callback
                    .clone()
                    .map(|callback| download.flow.item(callback))
                    .unwrap_or_default();
                let (announced, cancelled) = (download.announced, download.flow.cancelled);
                let browser = download.browser;
                if ended.is_some() {
                    state.downloads.remove(&key);
                    state.ended.insert(key);
                }
                Ok((steps, announced, cancelled, browser))
            });
            let (steps, announced, cancelled, browser) = match found {
                Some(Ok(found)) => found,
                Some(Err(Some(going))) => return going.cancel(),
                _ => return,
            };
            run_steps(steps);
            beat();
            // The browser it came from, which the shell let go, may close now it has ended.
            if let (Some(browser), Some(_)) = (browser, ended) {
                unpark(browser, false);
            }
            if !announced {
                return;
            }
            let id = i64::from(key);
            if let Some(state) = ended {
                return emit("DownloadDone", id, json!({ "state": state }));
            }
            if !cancelled {
                emit(
                    "DownloadProgress",
                    id,
                    json!({ "received": item.received_bytes(), "total": item.total_bytes().max(0) }),
                );
            }
        }
    }
}

wrap_dev_tools_message_observer! {
    pub(crate) struct BarkDevTools;

    impl DevToolsMessageObserver {
        // A driven page's events go to the shell as they are, with their session, which the parsed
        // event below leaves out; then on as before, as does every other message. A page drawn dark hears
        // its frames' sessions come and go (`frame_event`).
        fn on_dev_tools_message(
            &self,
            browser: Option<&mut Browser>,
            message: Option<&[u8]>,
        ) -> ::std::os::raw::c_int {
            let Some(key) = browser.as_ref().map(|browser| browser.identifier()) else { return 0 };
            let Some(id) = page_of(browser) else { return 0 };
            let driven = driven(id);
            if !driven && !hears_frames(id) {
                return 0;
            }
            match message.and_then(protocol_message) {
                // In order with the answers, which are given outside CEF's call too.
                Some(Said::Event(event)) => later(0, Box::new(move || {
                    frame_event(id, &event);
                    if driven {
                        emit("Protocol", id, event)
                    }
                })),
                // CEF hears no answer from a session but the page's own.
                Some(Said::Answer(message, answer)) => settle(key, message, answer),
                None => {}
            }
            0
        }

        fn on_dev_tools_method_result(
            &self,
            browser: Option<&mut Browser>,
            message_id: ::std::os::raw::c_int,
            success: ::std::os::raw::c_int,
            result: Option<&[u8]>,
        ) {
            let Some(key) = browser.map(|browser| browser.identifier()) else { return };
            let value = result
                .and_then(|bytes| serde_json::from_slice::<Value>(bytes).ok())
                .unwrap_or(Value::Null);
            let answer = if success == 1 {
                Ok(value)
            } else {
                Err(failure(&value))
            };
            settle(key, message_id, answer);
        }

        fn on_dev_tools_event(
            &self,
            browser: Option<&mut Browser>,
            method: Option<&CefString>,
            params: Option<&[u8]>,
        ) {
            let Some(method) = method.map(text) else { return };
            if !method.starts_with("Runtime.executionContext") && method != "Runtime.bindingCalled" {
                return;
            }
            let Some(id) = page_of(browser) else { return };
            let Some(params) = params.and_then(|bytes| serde_json::from_slice::<Value>(bytes).ok())
            else {
                return;
            };
            if method != "Runtime.bindingCalled" {
                return isolated_contexts(id, &method, &params);
            }
            let name = params.get("name").and_then(Value::as_str);
            let said = params.get("payload").and_then(Value::as_str).unwrap_or_default().to_owned();
            if name == Some(MEDIA_BINDING) {
                later(0, Box::new(move || media_said(id, &said)));
            } else if name == Some(ISOLATED_BINDING)
                // Only the world the binding was given to: Chromium names contexts by world, not by caller.
                && in_isolated_world(id, params["executionContextId"].as_i64())
            {
                later(0, Box::new(move || isolated_said(id, &said)));
            }
        }

        fn on_dev_tools_agent_detached(&self, browser: Option<&mut Browser>) {
            let Some(key) = browser.map(|browser| browser.identifier()) else { return };
            frames_gone(key);
            // Taken now, so an agent that replaces this one keeps the answers it is owed; failed after.
            let owed = take_answers(key);
            if owed.is_empty() {
                return;
            }
            later(0, Box::new(move || {
                for (id, then) in owed {
                    then(id, Err("The page's DevTools agent went".into()));
                }
            }));
        }
    }
}
