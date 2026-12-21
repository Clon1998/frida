//! Environments, their secrets, the active selection, runtime variables and cookies.
//!
//! Keychain access is blocking, so every command touching secrets is `async` and runs that
//! part through [`blocking`] (a `spawn_blocking` wrapper).

use std::path::Path;

use frida_core::CoreError;
use frida_core::http::{self, CookieView};
use frida_core::local_state::{AwsSecretProfiles, AwsSecretSources, CollectionState, EnvOverrides};
use frida_core::model::Environment;
use frida_core::model::SecretSource;
use frida_core::secrets;
use frida_core::secrets::AwsSourceCheck;
use frida_core::storage;
use frida_secrets::SecretKey;
use frida_secrets::aws::AwsProfile;
use serde::Serialize;
use specta::Type;
use tauri::State;

use crate::error::{ApiError, ApiResult, ErrorCode, blocking};
use crate::state::{AppState, EnvScope, SecretBackend};

/// An environment plus which of its secrets have a value (the values themselves stay hidden)
/// and this machine's local values (PLAN.md M24). `environment` holds the file's values.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentInfo {
    pub environment: Environment,
    pub set_secrets: Vec<String>,
    pub overrides: EnvOverrides,
}

#[tauri::command]
#[specta::specta]
pub async fn list_environments(
    state: State<'_, AppState>,
    scope: EnvScope,
) -> ApiResult<Vec<EnvironmentInfo>> {
    let (dir, scope_id) = state.env_location(&scope)?;
    let store = state.secrets.store();
    let local = state.local.clone();
    blocking(move || {
        let infos = storage::list_environments(&dir)?
            .into_iter()
            .map(|environment| EnvironmentInfo {
                set_secrets: secrets::set_secret_names(&environment, &scope_id, store.as_ref()),
                overrides: environment
                    .applicable_overrides(&local.load_env_overrides(&scope_id, &environment.name)),
                environment,
            })
            .collect();
        Ok(infos)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub fn create_environment(
    state: State<'_, AppState>,
    scope: EnvScope,
    name: String,
) -> ApiResult<Environment> {
    let (dir, _) = state.env_location(&scope)?;
    Ok(storage::create_environment(&dir, &name)?)
}

/// Saves an environment that was loaded as `original_name`. Secret values in `environment`
/// are ignored (they never go to disk); use [`set_secret`] for those. Renaming moves secrets.
#[tauri::command]
#[specta::specta]
pub async fn save_environment(
    state: State<'_, AppState>,
    scope: EnvScope,
    original_name: String,
    environment: Environment,
) -> ApiResult<()> {
    let (dir, scope_id) = state.env_location(&scope)?;
    storage::save_environment(&dir, &original_name, &environment)?;
    if environment.name != original_name {
        state
            .local
            .rename_env_local(&scope_id, &original_name, &environment.name)?;
        // A renamed active environment stays selected under its new name.
        if active_name(&state, &scope)?.as_deref() == Some(original_name.as_str()) {
            set_active(&state, scope.clone(), Some(environment.name.clone()))?;
        }
        let store = state.secrets.store();
        blocking(move || {
            Ok(secrets::rename_env_secrets(
                &environment,
                &original_name,
                &scope_id,
                store.as_ref(),
            )?)
        })
        .await?;
    }
    Ok(())
}

/// Copies an environment, including its secret values (copied inside Rust, never via the UI).
/// Returns the copy's name.
#[tauri::command]
#[specta::specta]
pub async fn duplicate_environment(
    state: State<'_, AppState>,
    scope: EnvScope,
    name: String,
) -> ApiResult<String> {
    let (dir, scope_id) = state.env_location(&scope)?;
    let store = state.secrets.store();
    let local = state.local.clone();
    blocking(move || {
        let copy = storage::duplicate_environment(&dir, &name)?;
        secrets::copy_env_secrets(&copy, &name, &scope_id, store.as_ref())?;
        local.copy_env_local((&scope_id, &name), (&scope_id, &copy.name))?;
        Ok(copy.name)
    })
    .await
}

/// Saves a new order of the environment list (drag and drop). `names` holds every environment
/// of the scope, in the new order.
#[tauri::command]
#[specta::specta]
pub async fn reorder_environments(
    state: State<'_, AppState>,
    scope: EnvScope,
    names: Vec<String>,
) -> ApiResult<()> {
    let (dir, _) = state.env_location(&scope)?;
    Ok(storage::reorder_environments(&dir, &names)?)
}

/// The environment `name` as YAML, for "Copy to clipboard". Never contains secret values.
#[tauri::command]
#[specta::specta]
pub fn environment_yaml(
    state: State<'_, AppState>,
    scope: EnvScope,
    name: String,
) -> ApiResult<String> {
    let (dir, _) = state.env_location(&scope)?;
    Ok(storage::environment_to_yaml(&dir, &name)?)
}

/// "Paste environment": adds the environment in `yaml` (from the clipboard) to `scope` under a
/// free name. Returns that name. Secret variables arrive without values.
#[tauri::command]
#[specta::specta]
pub fn paste_environment(
    state: State<'_, AppState>,
    scope: EnvScope,
    yaml: String,
) -> ApiResult<String> {
    let (dir, _) = state.env_location(&scope)?;
    let env = storage::environment_from_yaml(&yaml)?;
    Ok(storage::add_environment(&dir, &env)?.name)
}

/// Copies or moves the environment `name` from `from` to `to` (another collection, or between a
/// collection and the global environments), secrets included. Returns its name there. Moving
/// the active environment away clears the selection in `from`.
#[tauri::command]
#[specta::specta]
pub async fn transfer_environment(
    state: State<'_, AppState>,
    from: EnvScope,
    name: String,
    to: EnvScope,
    mode: secrets::TransferMode,
) -> ApiResult<String> {
    let (from_dir, from_id) = state.env_location(&from)?;
    let (to_dir, to_id) = state.env_location(&to)?;
    let store = state.secrets.store();
    let moved_name = name.clone();
    let (overrides_from, overrides_to) = (from_id.clone(), to_id.clone());
    let added = blocking(move || {
        Ok(secrets::transfer_environment(
            &name,
            &secrets::EnvLocation {
                dir: &from_dir,
                scope_id: &from_id,
            },
            &secrets::EnvLocation {
                dir: &to_dir,
                scope_id: &to_id,
            },
            mode,
            store.as_ref(),
        )?)
    })
    .await?;
    state
        .local
        .copy_env_local((&overrides_from, &moved_name), (&overrides_to, &added.name))?;
    if mode == secrets::TransferMode::Move {
        state.local.delete_env_local(&overrides_from, &moved_name)?;
        if active_name(&state, &from)? == Some(moved_name) {
            set_active(&state, from, None)?;
        }
    }
    Ok(added.name)
}

/// Deletes an environment file and its secrets.
#[tauri::command]
#[specta::specta]
pub async fn delete_environment(
    state: State<'_, AppState>,
    scope: EnvScope,
    name: String,
) -> ApiResult<()> {
    let (dir, scope_id) = state.env_location(&scope)?;
    let env = storage::find_environment(&dir, &name)?.ok_or_else(|| {
        ApiError::new(
            ErrorCode::NotFound,
            format!("environment {name:?} not found"),
        )
    })?;
    storage::delete_environment(&dir, &name)?;
    state.local.delete_env_local(&scope_id, &name)?;
    if active_name(&state, &scope)? == Some(name) {
        set_active(&state, scope, None)?;
    }
    let store = state.secrets.store();
    blocking(move || {
        Ok(secrets::delete_env_secrets(
            &env,
            &scope_id,
            store.as_ref(),
        )?)
    })
    .await
}

/// Replaces this machine's local values of environment `environment` (PLAN.md M24). They go
/// to local state, never to the environment file; overrides of secrets or of variables the
/// environment doesn't have are dropped.
#[tauri::command]
#[specta::specta]
pub fn set_env_overrides(
    state: State<'_, AppState>,
    scope: EnvScope,
    environment: String,
    overrides: EnvOverrides,
) -> ApiResult<()> {
    let (dir, scope_id) = state.env_location(&scope)?;
    let env = storage::find_environment(&dir, &environment)?.ok_or_else(|| {
        ApiError::new(
            ErrorCode::NotFound,
            format!("environment {environment:?} not found"),
        )
    })?;
    let overrides = env.applicable_overrides(&overrides);
    Ok(state
        .local
        .save_env_overrides(&scope_id, &environment, &overrides)?)
}

/// Stores a secret value in the keychain (never in YAML).
#[tauri::command]
#[specta::specta]
pub async fn set_secret(
    state: State<'_, AppState>,
    scope: EnvScope,
    environment: String,
    variable: String,
    value: String,
) -> ApiResult<()> {
    let (_, scope_id) = state.env_location(&scope)?;
    let store = state.secrets.store();
    let key = SecretKey::new(scope_id, environment, variable);
    blocking(move || Ok(store.set(&key, &value)?)).await
}

#[tauri::command]
#[specta::specta]
pub async fn delete_secret(
    state: State<'_, AppState>,
    scope: EnvScope,
    environment: String,
    variable: String,
) -> ApiResult<()> {
    let (_, scope_id) = state.env_location(&scope)?;
    let store = state.secrets.store();
    let key = SecretKey::new(scope_id, environment, variable);
    blocking(move || Ok(store.delete(&key)?)).await
}

/// Returns a secret's value. Only called when the user clicks "reveal" (PLAN.md §3).
#[tauri::command]
#[specta::specta]
pub async fn reveal_secret(
    state: State<'_, AppState>,
    scope: EnvScope,
    environment: String,
    variable: String,
) -> ApiResult<Option<String>> {
    let (_, scope_id) = state.env_location(&scope)?;
    let store = state.secrets.store();
    let key = SecretKey::new(scope_id, environment, variable);
    tracing::info!(variable = %key.var, "secret revealed in the UI");
    blocking(move || Ok(store.get(&key)?)).await
}

/// The selected global and collection environment.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ActiveEnvironments {
    pub global: Option<String>,
    pub collection: Option<String>,
}

#[tauri::command]
#[specta::specta]
pub fn get_active_environments(
    state: State<'_, AppState>,
    dir: String,
) -> ApiResult<ActiveEnvironments> {
    let collection_dir = state.collection_dir(&dir)?;
    let active = active_environments(&state, &collection_dir)?;
    // The file may be gone (deleted, or removed by a git pull): then nothing is selected,
    // instead of the picker showing a name that no longer exists.
    let existing = |dir: &Path, name: Option<String>| -> ApiResult<Option<String>> {
        Ok(match name {
            Some(name) if storage::find_environment(dir, &name)?.is_some() => Some(name),
            _ => None,
        })
    };
    Ok(ActiveEnvironments {
        global: existing(&state.workspace_dir()?, active.global)?,
        collection: existing(&collection_dir, active.collection)?,
    })
}

/// Selects an environment (`None` = no environment).
#[tauri::command]
#[specta::specta]
pub fn set_active_environment(
    state: State<'_, AppState>,
    scope: EnvScope,
    name: Option<String>,
) -> ApiResult<()> {
    set_active(&state, scope, name)
}

/// The stored active environment of `scope`, as saved (it may no longer exist on disk).
fn active_name(state: &AppState, scope: &EnvScope) -> ApiResult<Option<String>> {
    match scope {
        EnvScope::Global => {
            let ws = state.workspace_dir()?.to_string_lossy().to_string();
            Ok(state
                .local
                .load_settings()
                .active_global_environments
                .get(&ws)
                .cloned())
        }
        EnvScope::Collection { dir } => {
            let id = storage::load_collection(&state.collection_dir(dir)?)?.id;
            Ok(state.local.load_collection_state(&id)?.active_environment)
        }
    }
}

fn set_active(state: &AppState, scope: EnvScope, name: Option<String>) -> ApiResult<()> {
    match scope {
        EnvScope::Global => {
            let ws = state.workspace_dir()?.to_string_lossy().to_string();
            let mut settings = state.local.load_settings();
            match name {
                Some(name) => settings.active_global_environments.insert(ws, name),
                None => settings.active_global_environments.remove(&ws),
            };
            Ok(state.local.save_settings(&settings)?)
        }
        EnvScope::Collection { dir } => {
            let collection_dir = state.collection_dir(&dir)?;
            let id = storage::load_collection(&collection_dir)?.id;
            let collection_state = CollectionState {
                active_environment: name,
                ..state.local.load_collection_state(&id)?
            };
            Ok(state.local.save_collection_state(&id, &collection_state)?)
        }
    }
}

/// Looks up the active environment names for a collection (used here and when sending).
pub fn active_environments(
    state: &AppState,
    collection_dir: &Path,
) -> ApiResult<ActiveEnvironments> {
    let ws = state.workspace_dir()?.to_string_lossy().to_string();
    let global = state
        .local
        .load_settings()
        .active_global_environments
        .get(&ws)
        .cloned();
    let id = storage::load_collection(collection_dir)?.id;
    let collection = state.local.load_collection_state(&id)?.active_environment;
    Ok(ActiveEnvironments { global, collection })
}

/// How secrets are stored on this machine, for the env editor.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SecretBackendStatus {
    /// `true`: the OS keychain. `false`: the encrypted file fallback.
    pub keychain: bool,
    /// For the file fallback: whether it is unlocked.
    pub unlocked: bool,
    /// For the file fallback: whether it was created already (unlocking checks the password).
    pub file_exists: bool,
}

#[tauri::command]
#[specta::specta]
pub fn secret_backend_status(state: State<'_, AppState>) -> SecretBackendStatus {
    match &state.secrets {
        SecretBackend::Keychain(_) => SecretBackendStatus {
            keychain: true,
            unlocked: true,
            file_exists: false,
        },
        SecretBackend::File(file) => SecretBackendStatus {
            keychain: false,
            unlocked: file.is_unlocked(),
            file_exists: file.exists(),
        },
    }
}

/// Unlocks (or, the first time, creates) the encrypted secret file.
#[tauri::command]
#[specta::specta]
pub async fn unlock_secret_file(state: State<'_, AppState>, password: String) -> ApiResult<()> {
    match &state.secrets {
        SecretBackend::Keychain(_) => Ok(()),
        SecretBackend::File(file) => {
            let file = std::sync::Arc::clone(file);
            // Argon2 key derivation is deliberately slow, so it runs off the async runtime too.
            blocking(move || Ok(file.unlock(&password)?)).await
        }
    }
}

/// Clears what scripts set in this session: the collection's runtime variables (`fri.setVar`)
/// and the in-memory environment changes (`fri.setEnvVar`, `fri.setGlobalEnvVar`).
#[tauri::command]
#[specta::specta]
pub fn clear_runtime_vars(state: State<'_, AppState>, dir: String) -> ApiResult<()> {
    let collection_dir = state.collection_dir(&dir)?;
    state
        .sessions
        .lock()
        .expect("sessions lock poisoned")
        .remove(&collection_dir);
    state.global_overrides.clear();
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn list_cookies(state: State<'_, AppState>, dir: String) -> ApiResult<Vec<CookieView>> {
    let collection_dir = state.collection_dir(&dir)?;
    Ok(http::list_cookies(&state.cookie_jar(&collection_dir)))
}

/// Removes the cookies of `domain`, or all of the collection's cookies when `domain` is `None`.
#[tauri::command]
#[specta::specta]
pub fn clear_cookies(
    state: State<'_, AppState>,
    dir: String,
    domain: Option<String>,
) -> ApiResult<()> {
    let collection_dir = state.collection_dir(&dir)?;
    http::clear_cookies(&state.cookie_jar(&collection_dir), domain.as_deref());
    Ok(())
}

/// The AWS profile chosen for environment `name` (PLAN.md §9.1), from local state.
pub fn aws_profile(state: &AppState, scope: &EnvScope, name: &str) -> ApiResult<Option<String>> {
    match scope {
        EnvScope::Global => {
            let key = global_aws_key(&state.workspace_dir()?, name);
            Ok(state.local.load_settings().aws_profiles.get(&key).cloned())
        }
        EnvScope::Collection { dir } => {
            let id = storage::load_collection(&state.collection_dir(dir)?)?.id;
            Ok(state
                .local
                .load_collection_state(&id)?
                .aws_profiles
                .get(name)
                .cloned())
        }
    }
}

fn global_aws_key(workspace_dir: &Path, env: &str) -> String {
    format!("{}|{env}", workspace_dir.to_string_lossy())
}

/// The AWS profiles in `~/.aws/config` and `~/.aws/credentials` (or the files from the settings).
#[tauri::command]
#[specta::specta]
pub async fn list_aws_profiles(state: State<'_, AppState>) -> ApiResult<Vec<AwsProfile>> {
    let files = state.aws.files();
    blocking(move || Ok(frida_secrets::aws::list_profiles(&files))).await
}

#[tauri::command]
#[specta::specta]
pub fn get_aws_profile(
    state: State<'_, AppState>,
    scope: EnvScope,
    environment: String,
) -> ApiResult<Option<String>> {
    aws_profile(&state, &scope, &environment)
}

/// Chooses (or with `None` forgets) the AWS profile of an environment. Kept in local state:
/// profile names are personal, so they don't go into the shared environment file.
#[tauri::command]
#[specta::specta]
pub fn set_aws_profile(
    state: State<'_, AppState>,
    scope: EnvScope,
    environment: String,
    profile: Option<String>,
) -> ApiResult<()> {
    match scope {
        EnvScope::Global => {
            let key = global_aws_key(&state.workspace_dir()?, &environment);
            let mut settings = state.local.load_settings();
            match profile {
                Some(p) => settings.aws_profiles.insert(key, p),
                None => settings.aws_profiles.remove(&key),
            };
            Ok(state.local.save_settings(&settings)?)
        }
        EnvScope::Collection { dir } => {
            let id = storage::load_collection(&state.collection_dir(&dir)?)?.id;
            let mut collection_state = state.local.load_collection_state(&id)?;
            match profile {
                Some(p) => collection_state.aws_profiles.insert(environment, p),
                None => collection_state.aws_profiles.remove(&environment),
            };
            Ok(state.local.save_collection_state(&id, &collection_state)?)
        }
    }
}

/// Sets (or with `None` removes) the local AWS profile of an account alias (PLAN.md M17).
/// Applies to every workspace on this machine: the alias names an AWS account, not a file.
#[tauri::command]
#[specta::specta]
pub fn set_aws_account_profile(
    state: State<'_, AppState>,
    account: String,
    profile: Option<String>,
) -> ApiResult<()> {
    let account = account.trim().to_string();
    if account.is_empty() {
        return Err(ApiError::new(
            ErrorCode::InvalidInput,
            "the account alias is empty",
        ));
    }
    let mut settings = state.local.load_settings();
    match profile
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
    {
        Some(p) => settings.aws_accounts.insert(account, p),
        None => settings.aws_accounts.remove(&account),
    };
    Ok(state.local.save_settings(&settings)?)
}

/// "Refresh secrets": forgets the cached AWS values, so the next send fetches them again.
#[tauri::command]
#[specta::specta]
pub fn refresh_aws_secrets(state: State<'_, AppState>) {
    state.aws.clear(None);
}

/// "Log in": runs `aws sso login --profile <profile>`, which opens the browser and returns once
/// the user confirmed (or after 5 minutes). Then the next send or check fetches again.
#[tauri::command]
#[specta::specta]
pub async fn aws_sso_login(state: State<'_, AppState>, profile: String) -> ApiResult<()> {
    let files = state.aws.files();
    frida_secrets::aws::sso_login(&files, &profile)
        .await
        .map_err(|e| {
            let hint = match e {
                frida_secrets::aws::AwsError::CliMissing => {
                    "Install the AWS CLI v2, or log in with the command below in a terminal."
                }
                _ => "Try the command below in a terminal to see what goes wrong.",
            };
            ApiError {
                aws: Some(Box::new(crate::error::AwsErrorInfo {
                    environment: String::new(),
                    global: None,
                    fix_command: Some(format!("aws sso login --profile {profile}")),
                    login_profile: None,
                    account: None,
                })),
                ..ApiError::new(ErrorCode::Aws, e.to_string()).with_hint(hint)
            }
        })
}

/// An AWS profile that the active environments read secrets with (PLAN.md M27).
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AwsLoginStatus {
    pub profile: String,
    /// Its SSO session has expired or is missing: "Log in" (`aws sso login`) fixes it. `false`
    /// also when the check itself failed (e.g. offline): sending then shows the real error.
    pub login_needed: bool,
    /// The environments and secrets that use it.
    pub uses: Vec<AwsProfileUse>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AwsProfileUse {
    pub environment: String,
    pub global: bool,
    pub variables: Vec<String>,
}

/// Checks the login of every AWS profile the active environments of `dir` need, so the UI can
/// offer "Log in" before a send fails (PLAN.md M27). Several environments, account aliases
/// and per-value profiles can mean several profiles. Only credentials are asked for, never a
/// secret, and the profiles are checked at the same time.
#[tauri::command]
#[specta::specta]
pub async fn aws_login_status(
    state: State<'_, AppState>,
    dir: String,
) -> ApiResult<Vec<AwsLoginStatus>> {
    let root = state.collection_dir(&dir)?;
    // Hands the current proxy to the AWS client, as a send does.
    crate::commands::http::global_proxy(&state).await?;
    let active = active_environments(&state, &root)?;
    let accounts = state.local.load_settings().aws_accounts;
    let mut statuses: Vec<AwsLoginStatus> = Vec::new();

    let scopes = [
        (EnvScope::Global, active.global, true),
        (
            EnvScope::Collection { dir: dir.clone() },
            active.collection,
            false,
        ),
    ];
    for (scope, name, global) in scopes {
        let Some(name) = name else { continue };
        let (env_dir, scope_id) = state.env_location(&scope)?;
        let Some(env) = storage::find_environment(&env_dir, &name)? else {
            continue;
        };
        let profile = aws_profile(&state, &scope, &env.name)?;
        let own = state.local.load_aws_secret_profiles(&scope_id, &env.name);
        let own_sources = state.local.load_aws_secret_sources(&scope_id, &env.name);
        let profiles = secrets::AwsProfiles {
            environment: profile.as_deref(),
            accounts: &accounts,
            variables: &own,
            sources: &own_sources,
        };
        for (profile, variable) in secrets::aws_profiles_in_use(&env, profiles) {
            // Grouped by profile, then by environment.
            let status = match statuses.iter().position(|s| s.profile == profile) {
                Some(i) => &mut statuses[i],
                None => {
                    statuses.push(AwsLoginStatus {
                        profile,
                        login_needed: false,
                        uses: Vec::new(),
                    });
                    statuses.last_mut().expect("just pushed")
                }
            };
            match status
                .uses
                .iter_mut()
                .find(|u| u.environment == env.name && u.global == global)
            {
                Some(used) => used.variables.push(variable),
                None => status.uses.push(AwsProfileUse {
                    environment: env.name.clone(),
                    global,
                    variables: vec![variable],
                }),
            }
        }
    }

    // One task per profile, so a slow one doesn't hold up the others. Each task gets its own
    // `Arc` clone of the AWS client: a spawned task may outlive this function (`'static`), so
    // it can't borrow `state`.
    let mut checks = tokio::task::JoinSet::new();
    for (index, status) in statuses.iter().enumerate() {
        let aws = state.aws.clone();
        let profile = status.profile.clone();
        checks.spawn(async move { (index, aws.check_login(&profile).await) });
    }
    while let Some(joined) = checks.join_next().await {
        let Ok((index, result)) = joined else {
            continue;
        };
        if let Err(err) = result {
            tracing::debug!(profile = %statuses[index].profile, %err, "AWS login check failed");
            statuses[index].login_needed = err.login_profile().is_some();
        }
    }
    Ok(statuses)
}

/// The AWS profile chosen for single secret values of an environment on this machine
/// (PLAN.md M26), by variable name.
#[tauri::command]
#[specta::specta]
pub fn get_aws_secret_profiles(
    state: State<'_, AppState>,
    scope: EnvScope,
    environment: String,
) -> ApiResult<AwsSecretProfiles> {
    let (_, scope_id) = state.env_location(&scope)?;
    Ok(state
        .local
        .load_aws_secret_profiles(&scope_id, &environment))
}

/// Chooses (or with `None` forgets) the AWS profile of one secret value. Local state only:
/// profile names differ from machine to machine.
#[tauri::command]
#[specta::specta]
pub fn set_aws_secret_profile(
    state: State<'_, AppState>,
    scope: EnvScope,
    environment: String,
    variable: String,
    profile: Option<String>,
) -> ApiResult<()> {
    let (_, scope_id) = state.env_location(&scope)?;
    let mut profiles = state
        .local
        .load_aws_secret_profiles(&scope_id, &environment);
    match profile
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
    {
        Some(p) => profiles.insert(variable, p),
        None => profiles.remove(&variable),
    };
    Ok(state
        .local
        .save_aws_secret_profiles(&scope_id, &environment, &profiles)?)
}

/// The AWS sources only on this machine (PLAN.md M26) of an environment, by variable name.
#[tauri::command]
#[specta::specta]
pub fn get_aws_secret_sources(
    state: State<'_, AppState>,
    scope: EnvScope,
    environment: String,
) -> ApiResult<AwsSecretSources> {
    let (_, scope_id) = state.env_location(&scope)?;
    Ok(state.local.load_aws_secret_sources(&scope_id, &environment))
}

/// Sets (or with `None` removes) the AWS source of one secret value on this machine only, e.g.
/// a developer's own API key. The environment file is not touched.
#[tauri::command]
#[specta::specta]
pub fn set_aws_secret_source(
    state: State<'_, AppState>,
    scope: EnvScope,
    environment: String,
    variable: String,
    source: Option<SecretSource>,
) -> ApiResult<()> {
    let (_, scope_id) = state.env_location(&scope)?;
    let mut sources = state.local.load_aws_secret_sources(&scope_id, &environment);
    match source {
        Some(s) => sources.insert(variable, s),
        None => sources.remove(&variable),
    };
    state
        .local
        .save_aws_secret_sources(&scope_id, &environment, &sources)?;
    // Values read from the previous source may be cached.
    state.aws.clear(None);
    Ok(())
}

/// "Test" in the AWS source dialog: reads `source` once, with `profile` or else the profile the
/// value would use when sending (its alias's, else the environment's). Returns the region and,
/// for a JSON secret, its field names; never the value.
#[tauri::command]
#[specta::specta]
pub async fn check_aws_source(
    state: State<'_, AppState>,
    scope: EnvScope,
    environment: String,
    variable: String,
    source: SecretSource,
    profile: Option<String>,
) -> ApiResult<AwsSourceCheck> {
    crate::commands::http::global_proxy(&state).await?;
    let profile = match profile.filter(|p| !p.trim().is_empty()) {
        Some(p) => p,
        None => match source.account() {
            Some(alias) => state
                .local
                .load_settings()
                .aws_accounts
                .get(alias)
                .cloned()
                .ok_or_else(|| CoreError::AwsAccountRequired {
                    account: alias.to_string(),
                    environment: environment.clone(),
                })?,
            None => aws_profile(&state, &scope, &environment)?.ok_or_else(|| {
                CoreError::AwsProfileRequired {
                    environment: environment.clone(),
                    global: matches!(scope, EnvScope::Global),
                }
            })?,
        },
    };
    secrets::check_aws_source(&source, &profile, &state.aws)
        .await
        .map_err(|source| {
            CoreError::Aws {
                environment,
                variable,
                source,
            }
            .into()
        })
}
