//! Opening workspaces and managing their collection list.

use std::path::{Path, PathBuf};

use frida_core::import::{self, ImportSummary, OpenApiGrouping};
use frida_core::local_state::AppSettings;
use frida_core::storage::{self, WorkspaceOverview};
use tauri::State;

use crate::error::{ApiResult, blocking};
use crate::state::AppState;

/// Creates a new workspace in `dir` and opens it.
#[tauri::command]
#[specta::specta]
pub fn create_workspace(
    state: State<'_, AppState>,
    dir: String,
    name: String,
) -> ApiResult<WorkspaceOverview> {
    storage::create_workspace(Path::new(&dir), &name)?;
    open_workspace(state, dir)
}

/// Opens the workspace in `dir` and remembers it in the recent list.
#[tauri::command]
#[specta::specta]
pub fn open_workspace(state: State<'_, AppState>, dir: String) -> ApiResult<WorkspaceOverview> {
    let path = PathBuf::from(&dir);
    let overview = state.refresh_workspace(&path)?;
    let mut settings = state.local.load_settings();
    settings.remember_workspace(&dir);
    state.local.save_settings(&settings)?;
    tracing::info!(workspace = %dir, "workspace opened");
    Ok(overview)
}

/// "Remove from list": takes `dir` off the recent and pinned workspaces. Returns the new
/// settings.
#[tauri::command]
#[specta::specta]
pub fn forget_workspace(state: State<'_, AppState>, dir: String) -> ApiResult<AppSettings> {
    let mut settings = state.local.load_settings();
    settings.forget_workspace(&dir);
    state.local.save_settings(&settings)?;
    Ok(settings)
}

/// Pins or unpins the workspace `dir` in the workspace menu. Returns the new settings.
#[tauri::command]
#[specta::specta]
pub fn pin_workspace(
    state: State<'_, AppState>,
    dir: String,
    pinned: bool,
) -> ApiResult<AppSettings> {
    let mut settings = state.local.load_settings();
    settings.pin_workspace(&dir, pinned);
    state.local.save_settings(&settings)?;
    Ok(settings)
}

/// Remembers `dir` as the selected collection of the open workspace, so opening the workspace
/// again selects it. Returns the new settings.
#[tauri::command]
#[specta::specta]
pub fn set_active_collection(state: State<'_, AppState>, dir: String) -> ApiResult<AppSettings> {
    // Only collections of the open workspace, like every other command taking a folder.
    state.collection_dir(&dir)?;
    let workspace = state.workspace_dir()?.to_string_lossy().to_string();
    let mut settings = state.local.load_settings();
    settings.active_collections.insert(workspace, dir);
    state.local.save_settings(&settings)?;
    Ok(settings)
}

/// Switches the sidebar between the selected collection and all collections. Returns the new
/// settings.
#[tauri::command]
#[specta::specta]
pub fn set_show_all_collections(state: State<'_, AppState>, on: bool) -> ApiResult<AppSettings> {
    let mut settings = state.local.load_settings();
    settings.show_all_collections = on;
    state.local.save_settings(&settings)?;
    Ok(settings)
}

/// Reloads the open workspace, e.g. after `frida-workspace.yaml` changed on disk.
#[tauri::command]
#[specta::specta]
pub fn reload_workspace(state: State<'_, AppState>) -> ApiResult<WorkspaceOverview> {
    let dir = state.workspace_dir()?;
    state.refresh_workspace(&dir)
}

/// Closes the open workspace. The app then starts on the start screen next time, instead of
/// opening it again.
#[tauri::command]
#[specta::specta]
pub fn close_workspace(state: State<'_, AppState>) {
    let mut settings = state.local.load_settings();
    settings.last_open_workspace = None;
    if let Err(err) = state.local.save_settings(&settings) {
        // Not worth failing the close for: the workspace would just open again on next start.
        tracing::warn!(%err, "could not save settings after closing the workspace");
    }
    let previous = state
        .workspace
        .lock()
        .expect("workspace lock poisoned")
        .take();
    if let (Some(previous), Some(watcher)) = (
        previous,
        state
            .watcher
            .lock()
            .expect("watcher lock poisoned")
            .as_mut(),
    ) {
        for dir in previous.watched_dirs() {
            watcher.unwatch(&dir);
        }
    }
}

/// Creates a new collection at `<workspace>/collections/<name>` and adds it to the workspace.
/// Returns the updated overview and the new collection's folder.
#[tauri::command]
#[specta::specta]
pub fn create_collection(
    state: State<'_, AppState>,
    name: String,
) -> ApiResult<(WorkspaceOverview, String)> {
    let ws = state.workspace_dir()?;
    let dir = storage::create_named_collection(&ws, &name)?;
    let overview = state.refresh_workspace(&ws)?;
    // The overview lists canonical folders, so return the same form for the UI to select it.
    let dir = dir.canonicalize().unwrap_or(dir);
    Ok((overview, dir.to_string_lossy().to_string()))
}

/// Adds an existing collection folder to the open workspace.
#[tauri::command]
#[specta::specta]
pub fn add_collection(state: State<'_, AppState>, dir: String) -> ApiResult<WorkspaceOverview> {
    let ws = state.workspace_dir()?;
    storage::add_collection(&ws, Path::new(&dir))?;
    state.refresh_workspace(&ws)
}

/// Removes a collection from the workspace list. With `delete_files`, its folder is deleted
/// from disk too; otherwise the files stay and it can be added again.
#[tauri::command]
#[specta::specta]
pub async fn remove_collection(
    state: State<'_, AppState>,
    dir: String,
    delete_files: bool,
) -> ApiResult<WorkspaceOverview> {
    let ws = state.workspace_dir()?;
    let ws_for_remove = ws.clone();
    // Deleting a large folder takes a moment: off the async runtime.
    blocking(move || {
        let dir = Path::new(&dir);
        if delete_files {
            storage::delete_collection(&ws_for_remove, dir)?;
        } else {
            storage::remove_collection(&ws_for_remove, dir)?;
        }
        Ok(())
    })
    .await?;
    state.refresh_workspace(&ws)
}

/// Moves a collection to position `index` in the open workspace's list (`frida-workspace.yaml`).
#[tauri::command]
#[specta::specta]
pub fn move_collection(
    state: State<'_, AppState>,
    dir: String,
    index: u32,
) -> ApiResult<WorkspaceOverview> {
    let ws = state.workspace_dir()?;
    storage::move_collection(&ws, Path::new(&dir), index as usize)?;
    state.refresh_workspace(&ws)
}

/// What importing the OpenAPI spec at `source` (a file or an `http(s)://` URL) would create
/// (counts, base URL, warnings).
#[tauri::command]
#[specta::specta]
pub async fn preview_openapi(
    state: State<'_, AppState>,
    source: String,
    grouping: OpenApiGrouping,
) -> ApiResult<ImportSummary> {
    let text = openapi_text(&state, &source).await?;
    blocking(move || Ok(import::map_openapi(&text, grouping)?.summary)).await
}

/// Reads the spec at `source`; URLs go through the proxy from the settings.
async fn openapi_text(state: &AppState, source: &str) -> ApiResult<String> {
    let proxy = super::http::global_proxy(state).await?;
    Ok(import::read_openapi_source(source, &proxy).await?)
}

/// The result of an import (OpenAPI or Bruno): the updated workspace, the new collection's
/// folder and the summary.
#[derive(Debug, Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CollectionImported {
    pub overview: WorkspaceOverview,
    pub dir: String,
    pub summary: ImportSummary,
}

/// Imports the OpenAPI spec at `source` (a file or an `http(s)://` URL) as a new collection,
/// in `target` or by default in `<workspace>/collections/<title>`, and adds it to the workspace.
#[tauri::command]
#[specta::specta]
pub async fn import_openapi(
    state: State<'_, AppState>,
    source: String,
    target: Option<String>,
    grouping: OpenApiGrouping,
) -> ApiResult<CollectionImported> {
    let ws = state.workspace_dir()?;
    let text = openapi_text(&state, &source).await?;
    let ws_for_import = ws.clone();
    let (dir, summary) = blocking(move || {
        let target = target.map(PathBuf::from);
        Ok(import::import_openapi(
            &ws_for_import,
            &text,
            target.as_deref(),
            grouping,
        )?)
    })
    .await?;
    imported(&state, &ws, dir, summary)
}

fn imported(
    state: &AppState,
    ws: &Path,
    dir: PathBuf,
    summary: ImportSummary,
) -> ApiResult<CollectionImported> {
    let overview = state.refresh_workspace(ws)?;
    // The overview lists canonical folders, so return the same form for the UI to select it.
    let dir = dir.canonicalize().unwrap_or(dir);
    Ok(CollectionImported {
        overview,
        dir: dir.to_string_lossy().to_string(),
        summary,
    })
}

/// What importing the Bruno collection in `dir` (`.bru` or YAML format, a folder or Bruno's
/// collection zip) would create.
#[tauri::command]
#[specta::specta]
pub async fn preview_bruno(dir: String) -> ApiResult<ImportSummary> {
    blocking(move || Ok(import::preview_bruno_dir(Path::new(&dir))?)).await
}

/// Imports the Bruno collection in `source` as a new collection, in `target` or by default in
/// `<workspace>/collections/<name>`, and adds it to the workspace. The Bruno files are not
/// changed.
#[tauri::command]
#[specta::specta]
pub async fn import_bruno(
    state: State<'_, AppState>,
    source: String,
    target: Option<String>,
) -> ApiResult<CollectionImported> {
    let ws = state.workspace_dir()?;
    let ws_for_import = ws.clone();
    let (dir, summary) = blocking(move || {
        let target = target.map(PathBuf::from);
        Ok(import::import_bruno_dir(
            &ws_for_import,
            Path::new(&source),
            target.as_deref(),
        )?)
    })
    .await?;
    imported(&state, &ws, dir, summary)
}
