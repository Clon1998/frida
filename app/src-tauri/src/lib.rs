//! Frida desktop app. This crate contains only Tauri glue: commands live in [`commands`] and
//! forward to the `frida-*` crates, where all the real logic lives.

mod commands;
mod error;
mod logging;
mod quit;
mod state;

use frida_core::watch::FsWatcher;
use serde::{Deserialize, Serialize};
use tauri::Manager;
use tauri_specta::{Builder, Event, collect_commands, collect_events};

use crate::state::AppState;

/// Where the generated TypeScript bindings are written, relative to this crate's directory.
///
/// Exporting only happens in debug builds and tests, so release builds compile it out
/// (otherwise the compiler warns about unused code).
#[cfg(any(debug_assertions, test))]
const BINDINGS_PATH: &str = "../ui/src/bindings.ts";

/// Emitted when files in a watched collection change on disk (git pull, an editor, or Frida
/// itself). The UI reloads the tree and checks open tabs.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct FsChanged {
    /// Absolute paths of the changed files and folders.
    pub paths: Vec<String>,
}

/// Emitted after every send (successful or not): the raw request and response for the console.
/// Secret values are already masked.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleLogged {
    pub entry: frida_core::http::ConsoleEntry,
}

/// Emitted for every `console.log` of a script, as it happens. Secret values are masked.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct ScriptLogged {
    pub log: frida_core::http::ScriptLog,
}

/// Builds the tauri-specta builder that knows every command and event.
///
/// It's a separate function so both [`run`] and the `export_bindings` test can use it.
/// The `tauri::Wry` type parameter is the concrete webview runtime Tauri uses on desktop.
fn specta_builder() -> Builder<tauri::Wry> {
    use commands::{app, archive, collection, env, git, history, http, runner, update, workspace};

    Builder::<tauri::Wry>::new()
        .commands(collect_commands![
            app::get_about_info,
            update::check_for_update,
            update::install_update,
            update::cancel_update,
            app::get_settings,
            app::list_snippets,
            app::open_link,
            app::save_preferences,
            app::set_proxy_password,
            app::has_proxy_password,
            app::set_collection_bypass_proxy,
            app::check_git,
            app::clear_aws_cache,
            app::get_collection_state,
            app::save_collection_state,
            app::get_drafts,
            app::save_drafts,
            quit::quit_app,
            workspace::create_workspace,
            workspace::open_workspace,
            workspace::reload_workspace,
            workspace::close_workspace,
            workspace::create_collection,
            workspace::add_collection,
            workspace::remove_collection,
            archive::export_archive,
            archive::preview_archive,
            archive::is_frida_archive,
            archive::import_archive,
            workspace::forget_workspace,
            workspace::pin_workspace,
            workspace::set_active_collection,
            workspace::set_show_all_collections,
            workspace::move_collection,
            workspace::preview_openapi,
            workspace::import_openapi,
            git::git_info,
            git::git_init,
            git::git_stage,
            git::git_unstage,
            git::git_file_versions,
            git::git_commit,
            git::git_fetch,
            git::git_pull,
            git::git_push,
            git::git_branches,
            git::git_switch,
            git::git_create_branch,
            git::git_remotes,
            git::git_add_remote,
            git::git_update_remote,
            git::git_remove_remote,
            git::git_clone,
            git::git_repo_name,
            workspace::preview_bruno,
            workspace::import_bruno,
            collection::read_collection,
            collection::save_collection,
            collection::get_tree,
            collection::read_request,
            collection::save_request,
            collection::read_folder,
            collection::save_folder,
            collection::create_request,
            collection::create_request_from,
            collection::create_folder,
            collection::rename_item,
            collection::duplicate_request,
            collection::delete_item,
            collection::move_item,
            collection::reveal_item,
            collection::open_terminal,
            env::list_environments,
            env::create_environment,
            env::save_environment,
            env::duplicate_environment,
            env::reorder_environments,
            env::list_aws_profiles,
            env::get_aws_profile,
            env::set_aws_profile,
            env::set_aws_account_profile,
            env::refresh_aws_secrets,
            env::aws_sso_login,
            env::aws_login_status,
            env::delete_environment,
            env::set_secret,
            env::delete_secret,
            env::reveal_secret,
            env::set_env_overrides,
            env::get_aws_secret_profiles,
            env::set_aws_secret_profile,
            env::get_aws_secret_sources,
            env::set_aws_secret_source,
            env::check_aws_source,
            env::get_active_environments,
            env::set_active_environment,
            env::environment_yaml,
            env::paste_environment,
            env::transfer_environment,
            env::secret_backend_status,
            env::unlock_secret_file,
            env::clear_runtime_vars,
            env::list_cookies,
            env::clear_cookies,
            history::list_history,
            history::get_history_entry,
            history::clear_history,
            history::restore_history_entry,
            history::export_curl,
            history::import_curl,
            http::send_request,
            http::inspect_request,
            http::fetch_oauth2_tokens,
            http::list_oauth2_tokens,
            http::clear_oauth2_tokens,
            http::cancel_request,
            http::save_response_body,
            http::filter_response,
            runner::plan_run,
            runner::run_collection,
        ])
        .events(collect_events![
            FsChanged,
            ConsoleLogged,
            ScriptLogged,
            runner::RunProgress,
            update::UpdateProgress,
            quit::QuitRequested
        ])
}

/// Writes `app/ui/src/bindings.ts` from the registered commands and their types.
#[cfg(any(debug_assertions, test))]
fn export_bindings(builder: &Builder<tauri::Wry>) -> anyhow::Result<()> {
    use anyhow::Context;
    // `CARGO_MANIFEST_DIR` makes the path independent of the working directory.
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(BINDINGS_PATH);
    builder
        .export(specta_typescript::Typescript::default(), &path)
        .with_context(|| format!("failed to export TypeScript bindings to {}", path.display()))
}

/// Starts the desktop app. Called from `main.rs`.
pub fn run() {
    // Two TLS backends end up in the build: reqwest's `aws-lc-rs` and the updater's `ring`.
    // Whoever needs TLS first without naming one would install "theirs" as the process
    // default, so sends could switch backend after the first update check. Choosing it here,
    // before anything runs, keeps every connection on the same one. (`install_default` only
    // fails if a default is already set, which is fine.)
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();

    let builder = specta_builder();

    // Regenerate bindings on every debug start so the UI types never drift from Rust.
    #[cfg(debug_assertions)]
    export_bindings(&builder).expect("failed to export TypeScript bindings");

    let app = tauri::Builder::default();
    // On macOS, ⌘Q goes through the UI too (see `quit::menu`).
    #[cfg(target_os = "macos")]
    let app = app.menu(quit::menu);
    app.on_menu_event(|app, event| {
        if event.id() == quit::QUIT_MENU_ID {
            quit::request_quit(app);
        }
    })
    // Closing the window waits for the UI to save open tabs and unsaved edits (PLAN.md M23).
    .on_window_event(|window, event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            quit::request_quit(window.app_handle());
        }
    })
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_opener::init())
    .plugin(tauri_plugin_updater::Builder::new().build())
    .invoke_handler(builder.invoke_handler())
    .setup(move |app| {
        builder.mount_events(app);

        let data_dir = app.path().app_data_dir()?;
        let guard = logging::init(&data_dir.join("logs"))?;
        // Keep the guard alive for the whole app lifetime (see `logging::init`).
        app.manage(guard);

        let state = AppState::new(data_dir);
        // The watcher calls back on its own thread. `AppHandle` is cheap to clone and
        // safe to use from any thread, so the closure owns its own copy.
        let handle = app.handle().clone();
        let watcher = FsWatcher::new(move |paths| {
            let paths = paths
                .iter()
                .map(|p| p.to_string_lossy().to_string())
                .collect();
            if let Err(err) = (FsChanged { paths }).emit(&handle) {
                tracing::warn!(%err, "could not emit fs-changed event");
            }
        });
        match watcher {
            Ok(watcher) => {
                *state.watcher.lock().expect("watcher lock poisoned") = Some(watcher);
            }
            Err(err) => tracing::warn!(%err, "file watcher disabled"),
        }
        app.manage(state);

        tracing::info!(version = env!("CARGO_PKG_VERSION"), "Frida started");
        Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while running the Frida application");
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Running `cargo test` regenerates the bindings. CI then fails if the committed
    /// `bindings.ts` differs, which catches forgotten regenerations.
    #[test]
    fn export_bindings_succeeds() {
        export_bindings(&specta_builder()).unwrap();
    }
}
