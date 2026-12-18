//! The scripts Bark runs in every page: the media player's, its isolated world's, and blocking's.

use super::*;

/// The binding the media player's script tells the shell through (`media-page.ts`, `engine.ts`).
pub(crate) const MEDIA_BINDING: &str = "__barkMedia";
/// The longest media report the shell is given, as WebKit's pages give it.
pub(crate) const MEDIA_REPORT_LIMIT: usize = 65536;

struct BarrierState {
    remaining: usize,
    done: Option<Box<dyn FnOnce(i64)>>,
}

/// Runs `done` once every pipelined DevTools reply registered with `ticket()` has returned, even if
/// a command fails synchronously while the batch is still being issued.
struct Barrier {
    state: Rc<RefCell<BarrierState>>,
}

impl Barrier {
    fn new(done: Box<dyn FnOnce(i64)>) -> Self {
        Self {
            state: Rc::new(RefCell::new(BarrierState {
                remaining: 1,
                done: Some(done),
            })),
        }
    }

    fn ticket(&self) -> Box<dyn FnOnce(i64)> {
        self.state.borrow_mut().remaining += 1;
        let state = Rc::clone(&self.state);
        Box::new(move |id| Self::release(&state, id))
    }

    fn finish(self, id: i64) {
        Self::release(&self.state, id);
    }

    fn release(state: &Rc<RefCell<BarrierState>>, id: i64) {
        let done = {
            let mut inner = state.borrow_mut();
            inner.remaining = inner.remaining.saturating_sub(1);
            if inner.remaining == 0 {
                inner.done.take()
            } else {
                None
            }
        };
        if let Some(done) = done {
            done(id);
        }
    }
}

/// Gives the page `id` the media player's script, blocking scripts, and isolated-world script in one
/// pipelined DevTools burst (Chromium's DevTools agent processes commands on a target in FIFO order,
/// so `Runtime.enable` / `Page.enable` only need to be sent once and none of the setup commands have
/// to serialize on the previous reply before `next` starts the first navigation).
pub(crate) fn install_initial(
    id: i64,
    media: String,
    isolated: Option<String>,
    next: Box<dyn FnOnce(i64)>,
) {
    let barrier = Barrier::new(next);
    // Chromium puts a binding in a document, and runs a document's scripts, only for an agent that has the
    // page's runtime and page domains on.
    devtools(id, "Runtime.enable", json!({}), ignored());
    devtools(
        id,
        "Runtime.addBinding",
        json!({ "name": MEDIA_BINDING }),
        ignored(),
    );
    devtools(id, "Page.enable", json!({}), ignored());
    let media_done = barrier.ticket();
    devtools(
        id,
        "Page.addScriptToEvaluateOnNewDocument",
        json!({ "source": media }),
        Box::new(move |id, _| media_done(id)),
    );
    install_blocking(id, true, barrier.ticket());
    install_isolated(id, isolated, true, barrier.ticket());
    barrier.finish(id);
}

/// The binding Bark's isolated world tells the shell through (`isolated-page.ts`): Chromium gives it to
/// that world alone, so the page's own scripts cannot call it.
pub(crate) const ISOLATED_BINDING: &str = "__barkIsolated";
/// Bark's isolated world in each frame, as both engines name it.
pub(crate) const ISOLATED_WORLD: &str = "bark-isolated";

thread_local! {
    /// Each page's execution contexts of Bark's isolated world, as Chromium says they come and go: the
    /// only ones whose call of the isolated world's binding is heard.
    static ISOLATED_CONTEXTS: RefCell<HashMap<i64, HashSet<i64>>> = RefCell::default();
}

/// Hears what Chromium says of page `id`'s execution contexts, to know its isolated world's.
pub(crate) fn isolated_contexts(id: i64, method: &str, params: &Value) {
    ISOLATED_CONTEXTS.with_borrow_mut(|contexts| match method {
        "Runtime.executionContextCreated" => {
            let context = &params["context"];
            if context["name"].as_str() == Some(ISOLATED_WORLD)
                && let Some(made) = context["id"].as_i64()
            {
                contexts.entry(id).or_default().insert(made);
            }
        }
        "Runtime.executionContextDestroyed" => {
            if let (Some(known), Some(gone)) =
                (contexts.get_mut(&id), params["executionContextId"].as_i64())
            {
                known.remove(&gone);
            }
        }
        "Runtime.executionContextsCleared" => {
            contexts.remove(&id);
        }
        _ => (),
    })
}

/// Whether the context `called` from is one of page `id`'s isolated world's.
pub(crate) fn in_isolated_world(id: i64, called: Option<i64>) -> bool {
    called.is_some_and(|called| {
        ISOLATED_CONTEXTS.with_borrow(|contexts| {
            contexts
                .get(&id)
                .is_some_and(|known| known.contains(&called))
        })
    })
}

/// Gives the page `id` Bark's isolated world in every document from its next on, its script, and the
/// binding that world alone has; then `next`, whether or not the page took them. Only the page's main
/// target hears it: a cross-origin frame Chromium puts in a process of its own has none of it.
pub(crate) fn install_isolated(
    id: i64,
    script: Option<String>,
    domains_ready: bool,
    next: Box<dyn FnOnce(i64)>,
) {
    let Some(script) = script else {
        return next(id);
    };
    // A click the shell won't answer stays the engine's.
    #[cfg(not(target_os = "macos"))]
    if !hears_presses() {
        return next(id);
    }
    // Its own runtime and page domains, whatever else the page has on: the contexts it is told of are
    // how a call of the binding is known to be the world's (`in_isolated_world`). When `install_initial`
    // already queued `Runtime.enable` and `Page.enable` on this target, skip the duplicate roundtrips.
    if !domains_ready {
        devtools(id, "Runtime.enable", json!({}), ignored());
        devtools(id, "Page.enable", json!({}), ignored());
    }
    devtools(
        id,
        "Runtime.addBinding",
        json!({ "name": ISOLATED_BINDING, "executionContextName": ISOLATED_WORLD }),
        ignored(),
    );
    devtools(
        id,
        "Page.addScriptToEvaluateOnNewDocument",
        json!({ "source": script, "worldName": ISOLATED_WORLD }),
        Box::new(move |id, _| next(id)),
    );
}

/// Runs Bark's isolated world's script in the page's document that came before it was installed, in that
/// world of its main frame.
pub(crate) fn run_isolated(id: i64, script: String) {
    devtools(
        id,
        "Page.getFrameTree",
        json!({}),
        Box::new(move |id, tree| {
            let Some(frame) = tree
                .ok()
                .and_then(|tree| tree.pointer("/frameTree/frame/id").cloned())
            else {
                return;
            };
            devtools(
                id,
                "Page.createIsolatedWorld",
                json!({ "frameId": frame, "worldName": ISOLATED_WORLD }),
                Box::new(move |id, made| {
                    let Some(context) = made
                        .ok()
                        .and_then(|made| made.get("executionContextId").and_then(Value::as_i64))
                    else {
                        return;
                    };
                    devtools(
                        id,
                        "Runtime.evaluate",
                        json!({ "expression": script, "contextId": context }),
                        Box::new(|_, _| {}),
                    );
                }),
            )
        }),
    );
}

/// What Bark's isolated world said (`isolated-page.ts`): the link under the pointer, a click Bark
/// answers itself (`link-page.ts`), a link a person dropped at the page's edge for Split View
/// (`split-link-page.ts`, which says it from the main frame alone), or whether the document already
/// draws a dark surface (`dark-page.ts`, main frame alone, handled here in Chromium).
pub(crate) fn isolated_said(id: i64, said: &str) {
    if said.len() > MEDIA_REPORT_LIMIT {
        return;
    }
    let Ok(said) = serde_json::from_str::<Value>(said) else {
        return;
    };
    let channel = match said.get("channel").and_then(Value::as_str) {
        Some("link") => "bark:link",
        Some("splitLink") => "bark:split-link",
        Some("dark") => {
            if let Some(native) = said.pointer("/payload/nativeDark").and_then(Value::as_bool) {
                set_native_dark(id, native);
            }
            return;
        }
        _ => return,
    };
    if let Some(report) = said.get("payload").filter(|report| report.is_object()) {
        emit(
            "Message",
            id,
            json!({ "channel": channel, "payload": report }),
        )
    }
}

/// The scripts every page's documents run for Bark's ad and tracker blocking, in the page's world and in
/// Bark's own (`page-script.ts`), each "" for none: one pair for the process, whichever thread the shell's
/// command came in on.
static BLOCKING_SCRIPTS: std::sync::Mutex<(String, String)> =
    std::sync::Mutex::new((String::new(), String::new()));

/// The world the hiding script runs in: the page's own scripts see none of its rules.
pub(crate) const BLOCKING_WORLD: &str = "Bark blocking";

/// The blocking scripts with the world each runs in, none in the page's and Bark's otherwise, each made to
/// do nothing in a page whose site is one of `paused`.
pub(crate) fn blocking_scripts(paused: &[String]) -> Vec<(String, Option<&'static str>)> {
    let (page, isolated) = BLOCKING_SCRIPTS.lock().map(|held| held.clone()).unwrap_or_default();
    [(page, None), (isolated, Some(BLOCKING_WORLD))]
        .into_iter()
        .filter(|(script, _)| !script.is_empty())
        .map(|(script, world)| (unless_paused(&script, paused), world))
        .collect()
}

/// `script`, run only in a document whose page is on none of the `paused` sites or a site under one, as
/// `blocking::paused` reads them. The page is the top document's, which a frame knows by its ancestors'
/// origins. The sites stay in the script's own scope: the page's scripts can neither read nor change them,
/// and run only after it.
pub(crate) fn unless_paused(script: &str, paused: &[String]) -> String {
    if paused.is_empty() {
        return script.to_owned();
    }
    let sites = serde_json::to_string(paused).unwrap_or_else(|_| "[]".to_owned());
    format!(
        "(() => {{ const paused = {sites}; let where = location; \
         const above = location.ancestorOrigins; \
         try {{ if (above && above.length > 0) where = new URL(above[above.length - 1]); }} catch {{}} \
         const host = where.hostname.toLowerCase().replace(/^\\[|\\]$/g, \"\").replace(/\\.$/, \"\"); \
         if (/^https?:$/.test(where.protocol) && \
           paused.some((site) => host === site || host.endsWith(\".\" + site))) return; \
         {script}\n}})()"
    )
}

/// Gives each page the blocking scripts again where its profile's paused sites are not what its scripts
/// were made for, or every page when `all`.
pub(crate) fn refresh_blocking(all: bool) {
    let ids: Vec<i64> = with(|state| {
        state
            .pages
            .iter()
            .filter(|(_, page)| all || blocking::paused_sites(&page.profile) != page.blocking_paused)
            .map(|(id, _)| *id)
            .collect()
    })
    .unwrap_or_default();
    for id in ids {
        install_blocking(id, false, Box::new(|_| {}));
    }
}

/// The shell's ad and tracker blocking (`op: "blocking"`): its rules from now on, for every request, and
/// its scripts for every page's next document.
pub(crate) fn set_blocking(cmd: &Value) {
    blocking::set(cmd);
    let scripts = (
        string(cmd, "pageScript").unwrap_or_default(),
        string(cmd, "isolatedScript").unwrap_or_default(),
    );
    let changed = BLOCKING_SCRIPTS
        .lock()
        .map(|mut held| std::mem::replace(&mut *held, scripts.clone()) != scripts)
        .unwrap_or(false);
    refresh_blocking(changed);
}

/// The sites each profile paused blocking on changed, and nothing else (`op: "blockingPaused"`): the pages
/// of those profiles have scripts made for the new sites. The shell reloads the page it paused, which waits
/// for its scripts to change.
pub(crate) fn set_blocking_paused(cmd: &Value) {
    blocking::set_paused(cmd);
    refresh_blocking(false);
}

/// Gives the page `id` the blocking scripts as they are now, made for its profile's paused sites, in place
/// of any it had; then `next`, whether or not the page took them. `install_initial` put the page's agent
/// on already.
///
/// `now` also runs them in the documents the page has, for a page's first: Chromium makes a new page's
/// renderer only for its first navigation, and answers its agent only then, so the first document has
/// started before the scripts are in.
pub(crate) fn install_blocking(id: i64, now: bool, next: Box<dyn FnOnce(i64)>) {
    // A change under way takes this one up when it is done.
    let busy = with(|state| {
        state.pages.get_mut(&id).map(|page| {
            if page.blocking_busy {
                page.blocking_again = true;
            }
            std::mem::replace(&mut page.blocking_busy, true)
        })
    })
    .flatten();
    if busy != Some(false) {
        return next(id);
    }
    let Some((old, paused)) = with(|state| {
        state.pages.get_mut(&id).map(|page| {
            page.blocking_paused = blocking::paused_sites(&page.profile);
            (std::mem::take(&mut page.blocking_scripts), page.blocking_paused.clone())
        })
    })
    .flatten() else {
        return next(id);
    };
    let scripts = blocking_scripts(&paused);
    let done = move |id: i64, identifiers: Vec<String>| {
        let after = with(|state| {
            state.pages.get_mut(&id).map(|page| {
                page.blocking_scripts = identifiers;
                page.blocking_busy = false;
                let again = std::mem::take(&mut page.blocking_again);
                (again, page.blocking_reload.take(), page.browser.clone())
            })
        })
        .flatten();
        next(id);
        let Some((again, reload, browser)) = after else { return };
        if again {
            // The scripts changed again: the reload waits for those too.
            with(|state| state.pages.get_mut(&id).map(|page| page.blocking_reload = reload));
            install_blocking(id, false, Box::new(|_| {}));
        } else if reload == Some(true) {
            browser.reload_ignore_cache()
        } else if reload == Some(false) {
            browser.reload()
        }
    };
    remove_scripts(
        id,
        old,
        Box::new(move |id| add_scripts(id, scripts, now, Box::new(done))),
    );
}

/// Takes the scripts `identifiers` out of the page's next documents in one pipelined batch; then `next`.
pub(crate) fn remove_scripts(id: i64, mut identifiers: Vec<String>, next: Box<dyn FnOnce(i64)>) {
    let Some(last) = identifiers.pop() else {
        return next(id);
    };
    for identifier in identifiers {
        devtools(
            id,
            "Page.removeScriptToEvaluateOnNewDocument",
            json!({ "identifier": identifier }),
            ignored(),
        );
    }
    devtools(
        id,
        "Page.removeScriptToEvaluateOnNewDocument",
        json!({ "identifier": last }),
        Box::new(move |id, _| next(id)),
    );
}

type ScriptsDone = Box<dyn FnOnce(i64, Vec<String>)>;

struct AddBatch {
    remaining: usize,
    slots: Vec<Option<String>>,
    done: Option<ScriptsDone>,
}

/// Puts `scripts` in the page's next documents, each in its world, in one pipelined batch; then `done`
/// with the identifier of each it took in original order.
pub(crate) fn add_scripts(
    id: i64,
    scripts: Vec<(String, Option<&'static str>)>,
    now: bool,
    done: ScriptsDone,
) {
    let count = scripts.len();
    if count == 0 {
        return done(id, Vec::new());
    }
    let state = Rc::new(RefCell::new(AddBatch {
        remaining: count + 1,
        slots: vec![None; count],
        done: Some(done),
    }));
    let finish_one = |state: &Rc<RefCell<AddBatch>>, id: i64| {
        let ready = {
            let mut inner = state.borrow_mut();
            inner.remaining = inner.remaining.saturating_sub(1);
            if inner.remaining == 0 {
                let added = std::mem::take(&mut inner.slots)
                    .into_iter()
                    .flatten()
                    .collect();
                inner.done.take().map(|done| (done, added))
            } else {
                None
            }
        };
        if let Some((done, added)) = ready {
            done(id, added);
        }
    };
    for (index, (source, world)) in scripts.into_iter().enumerate() {
        let mut params = json!({ "source": source, "runImmediately": now });
        if let Some(world) = world {
            params["worldName"] = json!(world);
        }
        let state = Rc::clone(&state);
        devtools(
            id,
            "Page.addScriptToEvaluateOnNewDocument",
            params,
            Box::new(move |id, answer| {
                if let Some(identifier) = answer
                    .ok()
                    .and_then(|value| value.get("identifier").and_then(Value::as_str).map(str::to_owned))
                {
                    state.borrow_mut().slots[index] = Some(identifier);
                }
                finish_one(&state, id);
            }),
        );
    }
    finish_one(&state, id);
}

/// What the media player's script said, as the page's `Message` on the channel it names. The page's own
/// scripts can call the binding too, so the shell decodes what it says before using it.
pub(crate) fn media_said(id: i64, said: &str) {
    if said.len() > MEDIA_REPORT_LIMIT {
        return;
    }
    let Ok(said) = serde_json::from_str::<Value>(said) else {
        return;
    };
    match said.get("channel").and_then(Value::as_str) {
        Some("media") => {
            if let Some(report) = said.get("payload").filter(|report| report.is_object()) {
                emit(
                    "Message",
                    id,
                    json!({ "channel": "bark:media", "payload": report }),
                )
            }
        }
        // A frame inside the page: whether it plays something a player is for (`media-page.ts`).
        Some("frameMedia") => {
            if let Some(report) = said.get("payload").filter(|report| report.is_object()) {
                emit(
                    "Message",
                    id,
                    json!({ "channel": "bark:frame-media", "payload": report }),
                )
            }
        }
        Some("backToTab") => emit(
            "Message",
            id,
            json!({ "channel": "bark:back-to-tab", "payload": null }),
        ),
        // Whether a frame is heard (`sound.rs`).
        Some("sound") => sound::said(id, said.get("payload")),
        // Widevine failing in a frame (`widevine-page.ts`), for the shell to move the site to WebKit.
        Some("widevine") => {
            if let Some(failure) = said.get("payload").filter(|failure| failure.is_object()) {
                emit(
                    "Message",
                    id,
                    json!({ "channel": "bark:widevine", "payload": failure }),
                )
            }
        }
        _ => {}
    }
}

/// Runs the media player's `call` with `argument` through its script in the page, as a person's press:
/// a page's handler may play, which Chromium lets only a gesture do.
pub(crate) fn media_call(id: i64, call: &str, argument: Value) {
    let expression = format!(
        "(() => {{ const run = window[Symbol.for({})]; if (typeof run === 'function') run({argument}) }})()",
        json!(format!("bark.{call}")),
    );
    devtools(
        id,
        "Runtime.evaluate",
        json!({ "expression": expression, "userGesture": true }),
        Box::new(|_, _| {}),
    );
}

fn finish_session_install(id: i64, cancel_result: Result<Value, String>) {
    let cancels = with(|state| {
        let page = state.pages.get_mut(&id)?;
        page.session_script_installing = false;
        Some(std::mem::take(&mut page.session_script_cancels))
    })
    .flatten()
    .unwrap_or_default();
    for cancel in cancels {
        cancel.answer(cancel_result.clone());
    }
}

/// Installed before the shell sends the switched tab its first address. The
/// script checks both the top-level window and the live origin in its world.
pub(crate) fn prepare_session(id: i64, pending: Pending, source: String) {
    let Some(token) = with(|state| {
        let page = state.pages.get_mut(&id)?;
        page.session_script_gen = page.session_script_gen.wrapping_add(1);
        page.session_script_installing = true;
        Some(page.session_script_gen)
    })
    .flatten() else {
        return pending.answer(Err("Page closed".into()));
    };
    devtools(
        id,
        "Page.enable",
        json!({}),
        Box::new(move |id, result| {
            if result.is_err() {
                finish_session_install(id, Ok(Value::Null));
                return pending.answer(Err("Page scripts unavailable".into()));
            }
            let current = with(|state| state.pages.get(&id).map(|page| page.session_script_gen)).flatten();
            if current != Some(token) {
                finish_session_install(id, Ok(Value::Null));
                return pending.answer(Err("Session script cancelled".into()));
            }
            install_session(id, source, pending, token);
        }),
    );
}

fn install_session(id: i64, source: String, pending: Pending, token: u64) {
    let Some(commits) = with(|state| state.pages.get(&id).map(|page| page.commits)).flatten() else {
        finish_session_install(id, Ok(Value::Null));
        return pending.answer(Err("Page closed".into()));
    };
    add_scripts(
        id,
        vec![(source, Some("bark-tab-storage"))],
        false,
        Box::new(move |id, mut scripts| {
            let Some(script) = scripts.pop() else {
                finish_session_install(id, Ok(Value::Null));
                return pending.answer(Err("Could not prepare tab storage".into()));
            };
            enum Outcome {
                Installed,
                Cancelled,
                Stale,
            }
            let outcome = with(|state| {
                let Some(page) = state.pages.get_mut(&id) else {
                    return Outcome::Stale;
                };
                if page.session_script_gen != token {
                    return Outcome::Cancelled;
                }
                if page.commits != commits || page.session_script.is_some() {
                    return Outcome::Stale;
                }
                page.session_script = Some(script.clone());
                page.session_script_installing = false;
                Outcome::Installed
            })
            .unwrap_or(Outcome::Stale);
            match outcome {
                Outcome::Installed => {
                    finish_session_install(id, Ok(Value::Null));
                    pending.answer(Ok(Value::Null));
                }
                Outcome::Cancelled | Outcome::Stale => {
                    pending.answer(Err(match outcome {
                        Outcome::Cancelled => "Session script cancelled".into(),
                        _ => "Page already navigated".into(),
                    }));
                    let script_for_retry = script.clone();
                    devtools(
                        id,
                        "Page.removeScriptToEvaluateOnNewDocument",
                        json!({ "identifier": script }),
                        Box::new(move |id, result| {
                            if result.is_ok() {
                                finish_session_install(id, Ok(Value::Null));
                            } else {
                                with(|state| {
                                    if let Some(page) = state.pages.get_mut(&id)
                                        && page.session_script.is_none()
                                        && page.commits == commits
                                    {
                                        page.session_script = Some(script_for_retry);
                                    }
                                });
                                finish_session_install(id, Err("Could not cancel tab storage".into()));
                            }
                        }),
                    );
                }
            }
        }),
    );
}

fn finish_session_removal(id: i64, cancel_result: Result<Value, String>) {
    let cancels = with(|state| {
        let page = state.pages.get_mut(&id)?;
        page.session_script_removing = false;
        Some(std::mem::take(&mut page.session_script_cancels))
    })
    .flatten()
    .unwrap_or_default();
    for cancel in cancels {
        cancel.answer(cancel_result.clone());
    }
}

fn remove_session_script(id: i64, script: String) {
    let script_for_retry = script.clone();
    devtools(
        id,
        "Page.removeScriptToEvaluateOnNewDocument",
        json!({ "identifier": script }),
        Box::new(move |id, result| {
            if result.is_ok() {
                finish_session_removal(id, Ok(Value::Null));
            } else {
                with(|state| {
                    if let Some(page) = state.pages.get_mut(&id)
                        && page.session_script.is_none()
                    {
                        page.session_script = Some(script_for_retry);
                    }
                });
                finish_session_removal(id, Err("Could not cancel tab storage".into()));
            }
        }),
    );
}

/// Cancels any pending, in-flight, or installed one-shot session script and acknowledges `pending`
/// only once removal has completed over DevTools (failing if removal fails). Concurrent cancellations
/// share the exact outcome of an in-flight installation or removal.
pub(crate) fn cancel_session_script(id: i64, pending: Pending) {
    enum Action {
        Done,
        Wait,
        Remove(String),
    }
    let mut pending = Some(pending);
    let action = with(|state| {
        let Some(page) = state.pages.get_mut(&id) else {
            return Action::Done;
        };
        page.session_script_gen = page.session_script_gen.wrapping_add(1);
        if let Some((_, abandoned)) = page.preparing_session.take() {
            abandoned.answer(Err("Session script cancelled".into()));
        }
        if let Some(script) = page.session_script.take() {
            page.session_script_removing = true;
            if let Some(waiter) = pending.take() {
                page.session_script_cancels.push(waiter);
            }
            return Action::Remove(script);
        }
        if page.session_script_installing || page.session_script_removing {
            if let Some(waiter) = pending.take() {
                page.session_script_cancels.push(waiter);
            }
            return Action::Wait;
        }
        Action::Done
    })
    .unwrap_or(Action::Done);
    match action {
        Action::Done => {
            if let Some(pending) = pending {
                pending.answer(Ok(Value::Null));
            }
        }
        Action::Wait => {}
        Action::Remove(script) => remove_session_script(id, script),
    }
}

pub(crate) fn discard_session_script(id: i64) {
    let target = with(|state| {
        let page = state.pages.get_mut(&id)?;
        page.session_script_gen = page.session_script_gen.wrapping_add(1);
        let script = page.session_script.take()?;
        page.session_script_removing = true;
        Some(script)
    })
    .flatten();
    if let Some(script) = target {
        remove_session_script(id, script);
    }
}

#[cfg(test)]
mod pipeline_tests {
    use super::*;

    #[test]
    fn barrier_waits_for_all_tickets_and_fires_once() {
        let called = Rc::new(Cell::new(0));
        let done = {
            let called = Rc::clone(&called);
            Box::new(move |id| {
                assert_eq!(id, 42);
                called.set(called.get() + 1);
            })
        };
        let barrier = Barrier::new(done);
        let first = barrier.ticket();
        let second = barrier.ticket();
        // A synchronous reply before `finish()` must not fire `done` early.
        first(42);
        assert_eq!(called.get(), 0);
        barrier.finish(42);
        assert_eq!(called.get(), 0);
        second(42);
        assert_eq!(called.get(), 1);
    }

    #[test]
    fn barrier_fires_on_finish_when_no_tickets_remain() {
        let called = Rc::new(Cell::new(0));
        let done = {
            let called = Rc::clone(&called);
            Box::new(move |id| {
                assert_eq!(id, 7);
                called.set(called.get() + 1);
            })
        };
        let barrier = Barrier::new(done);
        let sync_ticket = barrier.ticket();
        sync_ticket(7);
        assert_eq!(called.get(), 0);
        barrier.finish(7);
        assert_eq!(called.get(), 1);
    }
}
