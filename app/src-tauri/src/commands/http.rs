//! Sending requests, inspecting their variables, cancelling and saving response bodies.

use std::path::{Path, PathBuf};

use frida_core::auth::TokenInfo;
use frida_core::history::NewEntry;
use frida_core::http::{self, ConsoleEntry, ConsoleEvent, ExecuteInput, ResponseView};
use tauri_specta::Event;

use crate::{ConsoleLogged, ScriptLogged};
use frida_core::model::{Auth, Environment, Request};
use frida_core::secrets;
use frida_core::storage;
use frida_core::vars::ResolveReport;
use tauri::State;
use tokio_util::sync::CancellationToken;

use super::env::{active_environments, aws_profile};
use crate::error::{ApiError, ApiResult, ErrorCode, blocking};
use crate::state::AppState;
use crate::state::EnvScope;
use crate::state::proxy_password_key;
use frida_core::network::{ProxyMode, ProxySettings};
use frida_core::secrets::{AwsFetch, AwsProfiles};

/// The active global and collection environment of a collection, with secret values filled in
/// from the keychain (blocking, so off the async runtime) and from AWS Secrets Manager
/// (`aws`: fetch when sending, cache only when inspecting).
pub(crate) async fn load_active_envs(
    state: &AppState,
    collection_dir: &Path,
    aws: AwsFetch,
) -> ApiResult<(Option<Environment>, Option<Environment>)> {
    // Also hands the current proxy to the AWS client before it is used below.
    global_proxy(state).await?;
    let (mut global, mut collection) = load_keychain_envs(state, collection_dir).await?;
    let dir_text = collection_dir.to_string_lossy().to_string();
    // Account alias → profile (PLAN.md M17), the same on every environment.
    let accounts = state.local.load_settings().aws_accounts;
    if let Some(env) = &mut global {
        let (_, scope_id) = state.env_location(&EnvScope::Global)?;
        let profile = aws_profile(state, &EnvScope::Global, &env.name)?;
        // The profile chosen for single values on this machine (PLAN.md M26).
        let own = state.local.load_aws_secret_profiles(&scope_id, &env.name);
        let own_sources = state.local.load_aws_secret_sources(&scope_id, &env.name);
        let profiles = AwsProfiles {
            environment: profile.as_deref(),
            accounts: &accounts,
            variables: &own,
            sources: &own_sources,
        };
        secrets::fill_aws_secrets(env, true, profiles, &state.aws, aws).await?;
    }
    if let Some(env) = &mut collection {
        let scope = EnvScope::Collection { dir: dir_text };
        let (_, scope_id) = state.env_location(&scope)?;
        let profile = aws_profile(state, &scope, &env.name)?;
        let own = state.local.load_aws_secret_profiles(&scope_id, &env.name);
        let own_sources = state.local.load_aws_secret_sources(&scope_id, &env.name);
        let profiles = AwsProfiles {
            environment: profile.as_deref(),
            accounts: &accounts,
            variables: &own,
            sources: &own_sources,
        };
        secrets::fill_aws_secrets(env, false, profiles, &state.aws, aws).await?;
    }
    Ok((global, collection))
}

/// The proxy for the requests of the collection in `collection_dir`: the one from Settings →
/// Network, or none when the collection's "Don't use the proxy" switch is on (PLAN.md M16).
pub(crate) async fn proxy_for(state: &AppState, collection_dir: &Path) -> ApiResult<ProxySettings> {
    let global = global_proxy(state).await?;
    let id = storage::load_collection(collection_dir)?.id;
    if state.local.load_collection_state(&id)?.bypass_proxy {
        return Ok(ProxySettings::Off);
    }
    Ok(global)
}

/// The proxy from Settings → Network, built once and cached in [`AppState::proxy`]. The
/// password is read from the keychain off the async runtime, and only for a proxy with a
/// username. The AWS client gets the same settings.
pub(crate) async fn global_proxy(state: &AppState) -> ApiResult<ProxySettings> {
    if let Some(cached) = state.proxy.lock().expect("proxy lock poisoned").clone() {
        return Ok(cached);
    }
    let prefs = state.local.load_settings().preferences.proxy;
    let needs_password = prefs.mode == ProxyMode::Manual && !prefs.username.trim().is_empty();
    let password = if needs_password {
        let store = state.secrets.store();
        blocking(move || Ok(store.get(&proxy_password_key())?)).await?
    } else {
        None
    };
    let settings = ProxySettings::from_preferences(&prefs, password).map_err(|e| {
        ApiError::new(ErrorCode::InvalidInput, e.to_string())
            .with_hint("Fix the proxy in Settings → Network.")
    })?;
    state.aws.set_proxy(settings.for_aws());
    *state.proxy.lock().expect("proxy lock poisoned") = Some(settings.clone());
    Ok(settings)
}

async fn load_keychain_envs(
    state: &AppState,
    collection_dir: &Path,
) -> ApiResult<(Option<Environment>, Option<Environment>)> {
    let active = active_environments(state, collection_dir)?;
    let workspace_dir = state.workspace_dir()?;
    let workspace_scope = secrets::workspace_scope_id(&workspace_dir);
    let collection_dir: PathBuf = collection_dir.to_path_buf();
    let collection_scope = storage::load_collection(&collection_dir)?.id;
    let store = state.secrets.store();
    let local = state.local.clone();

    blocking(move || {
        // This machine's local values (PLAN.md M24) replace the file's. Secrets keep their
        // keychain values: overrides only apply to plain variables.
        let load = |dir: &Path, name: &str, scope: &str| -> ApiResult<Option<Environment>> {
            let env = secrets::load_environment_with_secrets(dir, name, scope, store.as_ref())?;
            Ok(env.map(|mut env| {
                env.apply_overrides(&local.load_env_overrides(scope, name));
                env
            }))
        };
        let global = match &active.global {
            Some(name) => load(&workspace_dir, name, &workspace_scope)?,
            None => None,
        };
        let collection = match &active.collection {
            Some(name) => load(&collection_dir, name, &collection_scope)?,
            None => None,
        };
        Ok((global, collection))
    })
    .await
}

/// Sends `request` (the editor's current state, saved or not) as if it lived at `path` in the
/// collection `dir`. `request_id` is chosen by the UI and used by [`cancel_request`].
///
/// This is an `async` command, so Tauri runs it on its tokio runtime and the UI stays
/// responsive while waiting for the server.
#[tauri::command]
#[specta::specta]
pub async fn send_request(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    request_id: String,
    dir: String,
    path: String,
    request: Request,
) -> ApiResult<ResponseView> {
    let root = state.collection_dir(&dir)?;
    let (global_env, collection_env) = load_active_envs(&state, &root, AwsFetch::Fetch).await?;
    let store = state.session_store(&root);
    let proxy = proxy_for(&state, &root).await?;
    let workspace_dir = state.workspace_dir().ok();
    let cancel = CancellationToken::new();
    state
        .in_flight
        .lock()
        .expect("in-flight lock poisoned")
        .insert(request_id.clone(), cancel.clone());

    // The lock above is released at the end of its statement, *before* this await.
    let input = ExecuteInput {
        collection_dir: &root,
        request_rel: &path,
        request: &request,
        collection_env: collection_env.as_ref(),
        global_env: global_env.as_ref(),
        session: state.session(&store, workspace_dir.as_deref(), &proxy),
        cookies: Some(state.cookie_jar(&root)),
        oauth: &state.oauth,
    };
    let result = http::execute(input, cancel, &console_events(&app)).await;
    state
        .in_flight
        .lock()
        .expect("in-flight lock poisoned")
        .remove(&request_id);

    record_history(&state, &root, &path, &request, &result);
    log_to_console(&app, &request_id, &path, &request, &result);
    let executed = result?;
    let response = executed.response;
    let id = uuid::Uuid::new_v4().to_string();
    let mut view = ResponseView::new(id.clone(), &response);
    view.scripts = executed.scripts;
    state
        .responses
        .lock()
        .expect("responses lock poisoned")
        .insert(id, response.body);
    tracing::info!(
        status = view.status,
        time_ms = view.time_ms,
        "response received"
    );
    Ok(view)
}

/// Passes what a send reports while it runs to the console panel, as it happens (already
/// masked): script output, and the other requests made on the way (OAuth2 tokens,
/// `fri.sendRequest`).
pub(crate) fn console_events(app: &tauri::AppHandle) -> impl Fn(ConsoleEvent) + Send + Sync + '_ {
    move |event| {
        let emitted = match event {
            ConsoleEvent::Log(log) => (ScriptLogged { log }).emit(app),
            ConsoleEvent::Exchange(entry) => (ConsoleLogged { entry: *entry }).emit(app),
        };
        if let Err(err) = emitted {
            tracing::warn!(%err, "could not emit console event");
        }
    }
}

/// Sends the raw request and response (or the error) to the console panel.
pub(crate) fn log_to_console(
    app: &tauri::AppHandle,
    request_id: &str,
    path: &str,
    request: &Request,
    result: &Result<http::Executed, frida_core::CoreError>,
) {
    let entry = match result {
        Ok(executed) => ConsoleEntry::from_send(
            request_id.to_string(),
            &request.name,
            path,
            &executed.sent,
            Ok(&executed.response),
            &executed.sensitive,
        ),
        // Not sent (invalid URL, auth failed, cancelled, ...): show it as typed, which contains
        // `{{placeholders}}` rather than secret values.
        Err(err) => ConsoleEntry::not_sent(
            request_id.to_string(),
            &request.name,
            path,
            &request.method,
            &request.url,
            err.to_string(),
        ),
    };
    if let Err(err) = (ConsoleLogged { entry }).emit(app) {
        tracing::warn!(%err, "could not emit console entry");
    }
}

/// Writes a history entry in the background, so the response isn't delayed. Cancelled requests
/// aren't recorded. Secret values are masked inside `HistoryStore::add`.
fn record_history(
    state: &AppState,
    root: &Path,
    path: &str,
    request: &Request,
    result: &Result<http::Executed, frida_core::CoreError>,
) {
    let Some(history) = state.history.clone() else {
        return;
    };
    let collection_id = storage::load_collection(root)
        .map(|c| c.id)
        .unwrap_or_default();
    let (entry, sensitive) = match result {
        Ok(executed) => (
            NewEntry::from_send(
                &collection_id,
                path,
                &request.name,
                &executed.sent,
                Ok(&executed.response),
            ),
            executed.sensitive.clone(),
        ),
        Err(frida_core::CoreError::Send(http::SendError::Cancelled)) => return,
        // The request never got as far as being sent: record it as typed (with
        // `{{placeholders}}`, so no secret values) together with the error.
        Err(err) => (
            NewEntry {
                collection_id,
                request_path: path.to_string(),
                request_name: request.name.clone(),
                method: request.method.clone(),
                url: request.url.clone(),
                request_headers: Vec::new(),
                request_body: None,
                response: None,
                error: Some(err.to_string()),
                // A proxy problem is named in the error itself.
                proxy: None,
            },
            Vec::new(),
        ),
    };
    let retention = state.local.load_settings().preferences.history_size as usize;
    // Fire and forget: SQLite is blocking I/O, so it runs on the blocking thread pool.
    tokio::task::spawn_blocking(move || {
        if let Err(err) = history.add(&entry, &sensitive, retention) {
            tracing::warn!(%err, "could not write history");
        }
    });
}

/// Resolves the variables of `request` without sending it, for the inspector panel and the
/// editor tooltips (highlighting, `{{` autocompletion). Secret values are masked.
///
/// Like [`fetch_oauth2_tokens`], `path` may also be a folder or `""` (the collection) with
/// `request: None`: then it reports the variables available inside that folder, for the
/// folder and collection settings tabs.
#[tauri::command]
#[specta::specta]
pub async fn inspect_request(
    state: State<'_, AppState>,
    dir: String,
    path: String,
    request: Option<Request>,
) -> ApiResult<ResolveReport> {
    let (request, path) = request_or_stand_in(request, path);
    let root = state.collection_dir(&dir)?;
    let (global_env, collection_env) = load_active_envs(&state, &root, AwsFetch::CacheOnly).await?;
    let store = state.session_store(&root);
    let proxy = proxy_for(&state, &root).await?;
    let workspace_dir = state.workspace_dir().ok();
    let report = http::inspect(&ExecuteInput {
        collection_dir: &root,
        request_rel: &path,
        request: &request,
        collection_env: collection_env.as_ref(),
        global_env: global_env.as_ref(),
        session: state.session(&store, workspace_dir.as_deref(), &proxy),
        cookies: None,
        oauth: &state.oauth,
    })?;
    Ok(report.masked())
}

/// For folders and the collection (`request: None`, `path` = the folder or `""`): a stand-in
/// request inside them, which inherits their auth, headers and vars. Returns the request and
/// its collection-relative path.
fn request_or_stand_in(request: Option<Request>, path: String) -> (Request, String) {
    match request {
        Some(request) => (request, path),
        None => {
            let rel = if path.is_empty() {
                "_.yaml".to_string()
            } else {
                format!("{path}/_.yaml")
            };
            // Named for the console ("Orders › OAuth2 token (…)").
            let name = if path.is_empty() { "Collection" } else { &path };
            (Request::new(name), rel)
        }
    }
}

/// [`request_or_stand_in`] carrying `auth` (as edited) instead of the saved auth. For a folder
/// or the collection that acts like their own auth: what it doesn't define (`inherit`) still
/// comes from above.
fn stand_in_with_auth(
    request: Option<Request>,
    path: String,
    auth: Option<Auth>,
) -> (Request, String) {
    let (mut request, request_rel) = request_or_stand_in(request, path);
    if let Some(auth) = auth {
        request.auth = auth;
    }
    (request, request_rel)
}

/// Fetches new OAuth2 tokens for the item at `path` ("Get new token"). `path` may be a request,
/// a folder or `""` (the collection); `request` is the editor's state for request tabs, and
/// `auth` the auth as currently edited (unsaved values included), which replaces the saved
/// auth of that request, folder or collection. For the authorization code flow this opens the
/// browser; cancel it with `request_id`. The token requests show up in the console.
#[tauri::command]
#[specta::specta]
pub async fn fetch_oauth2_tokens(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    request_id: String,
    dir: String,
    path: String,
    request: Option<Request>,
    auth: Option<Auth>,
) -> ApiResult<Vec<TokenInfo>> {
    let root = state.collection_dir(&dir)?;
    let (global_env, collection_env) = load_active_envs(&state, &root, AwsFetch::Fetch).await?;
    let store = state.session_store(&root);
    let proxy = proxy_for(&state, &root).await?;
    let workspace_dir = state.workspace_dir().ok();
    let (request, request_rel) = stand_in_with_auth(request, path, auth);
    let cancel = CancellationToken::new();
    state
        .in_flight
        .lock()
        .expect("in-flight lock poisoned")
        .insert(request_id.clone(), cancel.clone());
    let result = http::fetch_tokens(
        ExecuteInput {
            collection_dir: &root,
            request_rel: &request_rel,
            request: &request,
            collection_env: collection_env.as_ref(),
            global_env: global_env.as_ref(),
            session: state.session(&store, workspace_dir.as_deref(), &proxy),
            cookies: None,
            oauth: &state.oauth,
        },
        cancel,
        &console_events(&app),
    )
    .await;
    state
        .in_flight
        .lock()
        .expect("in-flight lock poisoned")
        .remove(&request_id);
    Ok(result?)
}

/// All cached OAuth2 tokens, for the token viewer. Shown only when the user opens the viewer.
/// The ones the item at `path` would use (with the active environments) are marked current;
/// `path`, `request` and `auth` are as in [`fetch_oauth2_tokens`].
#[tauri::command]
#[specta::specta]
pub async fn list_oauth2_tokens(
    state: State<'_, AppState>,
    dir: String,
    path: String,
    request: Option<Request>,
    auth: Option<Auth>,
) -> ApiResult<Vec<TokenInfo>> {
    let root = state.collection_dir(&dir)?;
    let (global_env, collection_env) = load_active_envs(&state, &root, AwsFetch::CacheOnly).await?;
    let store = state.session_store(&root);
    let proxy = proxy_for(&state, &root).await?;
    let workspace_dir = state.workspace_dir().ok();
    let (request, request_rel) = stand_in_with_auth(request, path, auth);
    Ok(http::list_tokens(&ExecuteInput {
        collection_dir: &root,
        request_rel: &request_rel,
        request: &request,
        collection_env: collection_env.as_ref(),
        global_env: global_env.as_ref(),
        session: state.session(&store, workspace_dir.as_deref(), &proxy),
        cookies: None,
        oauth: &state.oauth,
    })?)
}

/// Forgets one cached token, or all of them when `token` is `None`.
#[tauri::command]
#[specta::specta]
pub fn clear_oauth2_tokens(state: State<'_, AppState>, token: Option<TokenInfo>) {
    state.oauth.clear(token.as_ref());
}

/// Cancels an in-flight request. Unknown ids (already finished) are ignored.
#[tauri::command]
#[specta::specta]
pub fn cancel_request(state: State<'_, AppState>, request_id: String) {
    if let Some(token) = state
        .in_flight
        .lock()
        .expect("in-flight lock poisoned")
        .get(&request_id)
    {
        token.cancel();
    }
}

/// Applies the JSONPath `path` to a response body (the filter in the response viewer).
/// Uses the full body of a recent response from the cache; `body_text` is the fallback for
/// bodies that aren't cached (history entries).
#[tauri::command]
#[specta::specta]
pub async fn filter_response(
    state: State<'_, AppState>,
    response_id: String,
    body_text: Option<String>,
    path: String,
) -> ApiResult<String> {
    let cached = state
        .responses
        .lock()
        .expect("responses lock poisoned")
        .get(&response_id)
        .map(<[u8]>::to_vec);
    let body = cached
        .or_else(|| body_text.map(String::into_bytes))
        .ok_or_else(|| {
            ApiError::new(ErrorCode::NotFound, "this response is no longer available")
                .with_hint("Send the request again, then filter.")
        })?;
    // Parsing a large body takes a moment: keep it off the async runtime threads.
    blocking(move || Ok(frida_core::jsonpath::filter_json(&body, &path)?)).await
}

/// Writes the full body of a recent response to `target` (chosen in a save dialog).
#[tauri::command]
#[specta::specta]
pub fn save_response_body(
    state: State<'_, AppState>,
    response_id: String,
    target: String,
) -> ApiResult<()> {
    let body = state
        .responses
        .lock()
        .expect("responses lock poisoned")
        .get(&response_id)
        .map(<[u8]>::to_vec)
        .ok_or_else(|| {
            ApiError::new(ErrorCode::NotFound, "this response is no longer available")
                .with_hint("Send the request again, then save.")
        })?;
    let target = PathBuf::from(target);
    std::fs::write(&target, body).map_err(|e| {
        ApiError::new(
            ErrorCode::Io,
            format!("could not write {}: {e}", target.display()),
        )
    })
}
