//! Local, per-machine state that never goes into a repo (PLAN.md §4.6): app settings and
//! per-collection UI state such as open tabs. Stored as JSON in the app data dir.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::error::{CoreError, Result};
use crate::model::{Collection, Folder, Request, SecretSource};

/// How many recently opened workspaces are remembered.
pub const MAX_RECENT_WORKSPACES: usize = 10;

/// The automatic update check runs at most this often (PLAN.md M14).
pub const UPDATE_CHECK_INTERVAL_SECS: u32 = 24 * 60 * 60;

/// `settings.json`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct AppSettings {
    /// Absolute workspace folders, most recent first.
    pub recent_workspaces: Vec<String>,
    /// Workspaces the user pinned, in the order they were pinned. They stay in the menu and on
    /// the start screen however many others are opened.
    pub pinned_workspaces: Vec<String>,
    /// The workspace that was open when the app quit, opened again on start. `None` after
    /// "Close workspace", so the app then starts on the start screen.
    pub last_open_workspace: Option<String>,
    /// The collection the user last had selected, per workspace folder (both absolute). Opening
    /// the workspace again selects it instead of the first collection.
    pub active_collections: std::collections::BTreeMap<String, String>,
    /// The active global environment per workspace folder.
    pub active_global_environments: std::collections::BTreeMap<String, String>,
    /// The AWS profile per global environment, keyed by `"<workspace folder>|<environment>"`.
    pub aws_profiles: std::collections::BTreeMap<String, String>,
    /// The local AWS profile per account alias (`account: shared-services` on a secret,
    /// PLAN.md M17). Aliases are shared through the files, profile names are per machine.
    pub aws_accounts: std::collections::BTreeMap<String, String>,
    /// When the app last asked for an update on its own (unix seconds), so it asks at most
    /// once a day (PLAN.md M14). `u32` because TypeScript numbers can't hold every `u64`;
    /// seconds fit until 2106.
    pub last_update_check: Option<u32>,
    /// The sidebar lists every collection of the workspace as a section, instead of only the
    /// selected one.
    pub show_all_collections: bool,
    /// What the user chooses in the Settings dialog. The fields above are state the app keeps
    /// by itself.
    pub preferences: Preferences,
}

/// The Settings dialog. Every field has a default, so older `settings.json` files load fine.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct Preferences {
    pub theme: ThemePreference,
    pub accent: Accent,
    /// Size of the whole UI in percent (100 = normal).
    pub ui_scale: u32,
    /// Font size of the code editors (URL bar, body, scripts, responses) in pixels.
    pub editor_font_size: u32,
    /// How many history entries are kept (PLAN.md §13).
    pub history_size: u32,
    /// The git program. `None` runs `git` from the PATH.
    pub git_path: Option<String>,
    pub aws: AwsPreferences,
    /// Look for a new Frida version on start (at most once a day).
    pub check_for_updates: bool,
    /// The HTTP proxy (PLAN.md M16). Its password is in the keychain, not here.
    pub proxy: crate::network::ProxyPreferences,
    /// The terminal app for "Open in Terminal" (PLAN.md M24): an app name on macOS (`iTerm`),
    /// a program elsewhere. `None` uses the system's default terminal.
    pub terminal: Option<String>,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            theme: ThemePreference::default(),
            accent: Accent::default(),
            ui_scale: 100,
            editor_font_size: 13,
            history_size: crate::history::DEFAULT_RETENTION as u32,
            git_path: None,
            aws: AwsPreferences::default(),
            check_for_updates: true,
            proxy: crate::network::ProxyPreferences::default(),
            terminal: None,
        }
    }
}

impl Preferences {
    /// Allowed ranges (the UI offers only these, but the file can be edited by hand).
    pub const UI_SCALE: std::ops::RangeInclusive<u32> = 75..=150;
    pub const EDITOR_FONT_SIZE: std::ops::RangeInclusive<u32> = 10..=24;
    pub const HISTORY_SIZE: std::ops::RangeInclusive<u32> = 0..=100_000;
    pub const AWS_CACHE_MINUTES: std::ops::RangeInclusive<u32> = 1..=24 * 60;

    /// A copy with every number in its allowed range and blank paths turned into `None`.
    pub fn sanitized(&self) -> Self {
        fn clamp(value: u32, range: &std::ops::RangeInclusive<u32>) -> u32 {
            value.clamp(*range.start(), *range.end())
        }
        /// `"  "` → `None`, `" /usr/bin/git "` → `Some("/usr/bin/git")`.
        fn path(value: &Option<String>) -> Option<String> {
            value
                .as_deref()
                .map(str::trim)
                .filter(|p| !p.is_empty())
                .map(str::to_string)
        }
        Self {
            theme: self.theme,
            accent: self.accent,
            ui_scale: clamp(self.ui_scale, &Self::UI_SCALE),
            editor_font_size: clamp(self.editor_font_size, &Self::EDITOR_FONT_SIZE),
            history_size: clamp(self.history_size, &Self::HISTORY_SIZE),
            git_path: path(&self.git_path),
            aws: AwsPreferences {
                config_file: path(&self.aws.config_file),
                credentials_file: path(&self.aws.credentials_file),
                cache_minutes: clamp(self.aws.cache_minutes, &Self::AWS_CACHE_MINUTES),
            },
            check_for_updates: self.check_for_updates,
            proxy: crate::network::ProxyPreferences {
                mode: self.proxy.mode,
                url: self.proxy.url.trim().to_string(),
                username: self.proxy.username.trim().to_string(),
                bypass: self.proxy.bypass.trim().to_string(),
            },
            terminal: path(&self.terminal),
        }
    }
}

/// AWS settings (PLAN.md §9).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct AwsPreferences {
    /// `None`: `AWS_CONFIG_FILE`, else `~/.aws/config`.
    pub config_file: Option<String>,
    /// `None`: `AWS_SHARED_CREDENTIALS_FILE`, else `~/.aws/credentials`.
    pub credentials_file: Option<String>,
    /// How long fetched secret values are reused before asking AWS again.
    pub cache_minutes: u32,
}

impl Default for AwsPreferences {
    fn default() -> Self {
        Self {
            config_file: None,
            credentials_file: None,
            cache_minutes: 15,
        }
    }
}

/// The UI's accent color (buttons, focus rings, selection).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum Accent {
    /// Black on light, white on dark.
    #[default]
    Neutral,
    Blue,
    Green,
    Violet,
    Orange,
    Rose,
}

impl AppSettings {
    /// Moves `workspace` to the top of the recent list.
    pub fn remember_workspace(&mut self, workspace: &str) {
        self.last_open_workspace = Some(workspace.to_string());
        self.recent_workspaces.retain(|w| w != workspace);
        self.recent_workspaces.insert(0, workspace.to_string());
        self.recent_workspaces.truncate(MAX_RECENT_WORKSPACES);
    }

    /// Takes `workspace` off the recent and pinned lists ("Remove from list"). The folder
    /// itself is not touched.
    pub fn forget_workspace(&mut self, workspace: &str) {
        self.recent_workspaces.retain(|w| w != workspace);
        self.pinned_workspaces.retain(|w| w != workspace);
        self.active_collections.remove(workspace);
        if self.last_open_workspace.as_deref() == Some(workspace) {
            self.last_open_workspace = None;
        }
    }

    /// Whether the app should look for an update on its own at `now` (unix seconds): switched on
    /// in the settings and not done in the last 24 hours. A clock that went backwards counts as
    /// due, so a wrong timestamp can't switch the check off for good.
    pub fn update_check_due(&self, now: u32) -> bool {
        if !self.preferences.check_for_updates {
            return false;
        }
        match self.last_update_check {
            Some(last) if last <= now => now - last >= UPDATE_CHECK_INTERVAL_SECS,
            _ => true,
        }
    }

    /// Pins or unpins `workspace`.
    pub fn pin_workspace(&mut self, workspace: &str, pinned: bool) {
        self.pinned_workspaces.retain(|w| w != workspace);
        if pinned {
            self.pinned_workspaces.push(workspace.to_string());
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum ThemePreference {
    #[default]
    System,
    Light,
    Dark,
}

/// `state/{collectionId}.json`: what the user had open in a collection.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default, rename_all = "camelCase")]
pub struct CollectionState {
    /// Collection-relative paths of the open request tabs, in tab order.
    pub open_tabs: Vec<String>,
    /// For each of `open_tabs`, its position in the tab bar shared by all collections (the
    /// "all collections" view, PLAN.md M25), so that order survives a restart. Positions of
    /// different collections are compared with each other; empty in older files.
    pub tab_ranks: Vec<u32>,
    pub active_tab: Option<String>,
    /// Folders expanded in the sidebar tree.
    pub expanded_folders: Vec<String>,
    /// The active collection environment.
    pub active_environment: Option<String>,
    /// The AWS profile per collection environment (PLAN.md §9.1), for AWS-backed secrets.
    pub aws_profiles: std::collections::BTreeMap<String, String>,
    /// "Don't use the proxy" for this collection on this computer (PLAN.md M16), e.g. for
    /// APIs on the local network.
    pub bypass_proxy: bool,
}

/// An open tab with unsaved edits (PLAN.md M23), kept in `state/{collectionId}.drafts.json` so
/// the edits survive closing the app, like Postman and Bruno do.
///
/// Both versions are kept: `original` is the file as it was when editing started. If the file
/// on disk differs from it when the app starts again (git pull, another editor), the UI shows
/// the usual conflict banner instead of silently overwriting either side.
///
/// `#[serde(tag = "kind")]` writes the variant as a field (`{"kind": "request", ...}`), the
/// same shape the UI's tab kinds use.
///
/// Why `Box`: a Rust enum value is as large as its largest variant, stored inline (unlike Java,
/// where fields are references to heap objects). A `Request` is much larger than a `Folder`, so
/// clippy asks to put the documents on the heap; `Box<T>` is that pointer. Serde and the
/// generated TypeScript don't see it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Draft {
    Request {
        /// Collection-relative path of the request file.
        path: String,
        original: Box<Request>,
        draft: Box<Request>,
    },
    Folder {
        path: String,
        original: Box<Folder>,
        draft: Box<Folder>,
    },
    /// The collection's own settings (its tab has the path `""`).
    Collection {
        original: Box<Collection>,
        draft: Box<Collection>,
    },
}

/// Local values of environment variables, by variable name (PLAN.md M24): what this machine
/// uses instead of the value in the environment file.
pub type EnvOverrides = BTreeMap<String, String>;

/// The AWS profile per secret variable of one environment, on this machine (PLAN.md M26).
pub type AwsSecretProfiles = BTreeMap<String, String>;

/// The AWS source per secret variable of one environment, on this machine only (PLAN.md M26).
pub type AwsSecretSources = BTreeMap<String, SecretSource>;

/// The files that keep something per environment, all shaped alike: scope id (collection id or
/// workspace hash, as for the keychain) → environment name → variable name → entry. The entry is
/// a text (a value, a profile name) or a secret source.
type EnvMapsFile<T> = BTreeMap<String, BTreeMap<String, BTreeMap<String, T>>>;

/// What an [`EnvMapsFile`] can hold. A trait with no methods of its own that just bundles the
/// abilities the helpers need (like a Java interface that extends several others); the blanket
/// `impl` below gives it to every type that has them, here `String` and `SecretSource`.
trait EnvEntry: Serialize + DeserializeOwned + Clone + PartialEq {}
impl<T: Serialize + DeserializeOwned + Clone + PartialEq> EnvEntry for T {}

/// Which per-environment file. All of them follow an environment when it is renamed, copied or
/// deleted.
#[derive(Debug, Clone, Copy)]
enum EnvFile {
    /// Values only on this machine (M24).
    Overrides,
    /// The AWS profile of single secret values (M26).
    AwsSecretProfiles,
    /// The AWS source of single secret values, when it is only on this machine (M26).
    AwsSecretSources,
}

impl EnvFile {
    fn name(self) -> &'static str {
        match self {
            EnvFile::Overrides => "env-overrides.json",
            EnvFile::AwsSecretProfiles => "aws-secret-profiles.json",
            EnvFile::AwsSecretSources => "aws-secret-sources.json",
        }
    }
}

/// Reads and writes the local state files below one base directory (the app data dir).
#[derive(Debug, Clone)]
pub struct LocalStore {
    dir: PathBuf,
}

impl LocalStore {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    pub fn load_settings(&self) -> AppSettings {
        load_or_default(&self.dir.join("settings.json"))
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<()> {
        save_json(&self.dir.join("settings.json"), settings)
    }

    pub fn load_collection_state(&self, collection_id: &str) -> Result<CollectionState> {
        Ok(load_or_default(&self.collection_state_path(collection_id)?))
    }

    pub fn save_collection_state(
        &self,
        collection_id: &str,
        state: &CollectionState,
    ) -> Result<()> {
        save_json(&self.collection_state_path(collection_id)?, state)
    }

    /// Saves what the UI owns (open tabs, expanded folders) and keeps the rest, such as the
    /// active environment, which is set separately. Overwriting it here used to "forget" the
    /// selected environment whenever a tab was opened, switched or closed.
    pub fn save_view_state(&self, collection_id: &str, view: &CollectionState) -> Result<()> {
        let current = self.load_collection_state(collection_id)?;
        self.save_collection_state(
            collection_id,
            &CollectionState {
                active_environment: current.active_environment,
                aws_profiles: current.aws_profiles,
                bypass_proxy: current.bypass_proxy,
                ..view.clone()
            },
        )
    }

    /// The unsaved tab edits of a collection. A draft that can't be read (for example one
    /// written by a newer version of Frida) is skipped, so it doesn't take the others with it.
    pub fn load_drafts(&self, collection_id: &str) -> Result<Vec<Draft>> {
        // Read as plain JSON values first, then convert one by one: deserializing straight into
        // `Vec<Draft>` would fail as a whole on the first bad entry.
        let values: Vec<serde_json::Value> = load_or_default(&self.drafts_path(collection_id)?);
        Ok(values
            .into_iter()
            .filter_map(|value| {
                serde_json::from_value(value)
                    .inspect_err(|err| tracing::warn!(%err, "ignoring unreadable unsaved draft"))
                    .ok()
            })
            .collect())
    }

    /// Replaces the unsaved tab edits of a collection. No drafts: the file is removed.
    pub fn save_drafts(&self, collection_id: &str, drafts: &[Draft]) -> Result<()> {
        let path = self.drafts_path(collection_id)?;
        if !drafts.is_empty() {
            return save_json(&path, &drafts);
        }
        match std::fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(CoreError::io(&path, e)),
            _ => Ok(()),
        }
    }

    /// The local overrides of environment `env` in `scope_id` (empty when there are none).
    pub fn load_env_overrides(&self, scope_id: &str, env: &str) -> EnvOverrides {
        self.load_env_map(EnvFile::Overrides, scope_id, env)
    }

    /// Replaces the overrides of an environment; empty `overrides` removes its entry.
    pub fn save_env_overrides(
        &self,
        scope_id: &str,
        env: &str,
        overrides: &EnvOverrides,
    ) -> Result<()> {
        self.save_env_map(EnvFile::Overrides, scope_id, env, overrides)
    }

    /// The AWS profile chosen for single secret values of environment `env` on this machine
    /// (PLAN.md M26), by variable name.
    pub fn load_aws_secret_profiles(&self, scope_id: &str, env: &str) -> AwsSecretProfiles {
        self.load_env_map(EnvFile::AwsSecretProfiles, scope_id, env)
    }

    pub fn save_aws_secret_profiles(
        &self,
        scope_id: &str,
        env: &str,
        profiles: &AwsSecretProfiles,
    ) -> Result<()> {
        self.save_env_map(EnvFile::AwsSecretProfiles, scope_id, env, profiles)
    }

    /// The AWS source of single secret values on this machine only (PLAN.md M26), by variable
    /// name: each developer's own API key or Cognito client. It wins over the file's source.
    pub fn load_aws_secret_sources(&self, scope_id: &str, env: &str) -> AwsSecretSources {
        self.load_env_map(EnvFile::AwsSecretSources, scope_id, env)
    }

    pub fn save_aws_secret_sources(
        &self,
        scope_id: &str,
        env: &str,
        sources: &AwsSecretSources,
    ) -> Result<()> {
        self.save_env_map(EnvFile::AwsSecretSources, scope_id, env, sources)
    }

    /// Moves an environment's local values, AWS profiles and AWS sources along when it is
    /// renamed.
    pub fn rename_env_local(&self, scope_id: &str, old: &str, new: &str) -> Result<()> {
        self.rename_in::<String>(EnvFile::Overrides, scope_id, old, new)?;
        self.rename_in::<String>(EnvFile::AwsSecretProfiles, scope_id, old, new)?;
        self.rename_in::<SecretSource>(EnvFile::AwsSecretSources, scope_id, old, new)
    }

    /// Gives the copy of a duplicated (or transferred) environment the same local state.
    pub fn copy_env_local(&self, from: (&str, &str), to: (&str, &str)) -> Result<()> {
        self.copy_in::<String>(EnvFile::Overrides, from, to)?;
        self.copy_in::<String>(EnvFile::AwsSecretProfiles, from, to)?;
        self.copy_in::<SecretSource>(EnvFile::AwsSecretSources, from, to)
    }

    /// Forgets an environment's local state (it was deleted or moved away).
    pub fn delete_env_local(&self, scope_id: &str, env: &str) -> Result<()> {
        self.save_env_map::<String>(EnvFile::Overrides, scope_id, env, &BTreeMap::new())?;
        self.save_env_map::<String>(EnvFile::AwsSecretProfiles, scope_id, env, &BTreeMap::new())?;
        self.save_env_map::<SecretSource>(
            EnvFile::AwsSecretSources,
            scope_id,
            env,
            &BTreeMap::new(),
        )
    }

    fn rename_in<T: EnvEntry>(
        &self,
        file: EnvFile,
        scope_id: &str,
        old: &str,
        new: &str,
    ) -> Result<()> {
        self.update_env_file::<T>(file, scope_id, |envs| {
            if let Some(entries) = envs.remove(old) {
                envs.insert(new.to_string(), entries);
            }
        })
    }

    fn copy_in<T: EnvEntry>(
        &self,
        file: EnvFile,
        from: (&str, &str),
        to: (&str, &str),
    ) -> Result<()> {
        let entries = self.load_env_map::<T>(file, from.0, from.1);
        if entries.is_empty() {
            return Ok(());
        }
        self.save_env_map(file, to.0, to.1, &entries)
    }

    fn load_env_map<T: EnvEntry>(
        &self,
        file: EnvFile,
        scope_id: &str,
        env: &str,
    ) -> BTreeMap<String, T> {
        let mut content: EnvMapsFile<T> = load_or_default(&self.dir.join(file.name()));
        content
            .get_mut(scope_id)
            .and_then(|envs| envs.remove(env))
            .unwrap_or_default()
    }

    fn save_env_map<T: EnvEntry>(
        &self,
        file: EnvFile,
        scope_id: &str,
        env: &str,
        entries: &BTreeMap<String, T>,
    ) -> Result<()> {
        self.update_env_file::<T>(file, scope_id, |envs| {
            if entries.is_empty() {
                envs.remove(env);
            } else {
                envs.insert(env.to_string(), entries.clone());
            }
        })
    }

    /// Read, change and write one of the per-environment files, skipping the write when nothing
    /// changed. `change` gets the environments of one scope; `FnOnce` means it is called at most
    /// once.
    fn update_env_file<T: EnvEntry>(
        &self,
        file: EnvFile,
        scope_id: &str,
        change: impl FnOnce(&mut BTreeMap<String, BTreeMap<String, T>>),
    ) -> Result<()> {
        let path = self.dir.join(file.name());
        let mut content: EnvMapsFile<T> = load_or_default(&path);
        let before = content.clone();
        let envs = content.entry(scope_id.to_string()).or_default();
        change(envs);
        if envs.is_empty() {
            content.remove(scope_id);
        }
        if content == before {
            return Ok(());
        }
        save_json(&path, &content)
    }

    fn drafts_path(&self, collection_id: &str) -> Result<PathBuf> {
        Ok(self
            .collection_state_path(collection_id)?
            .with_extension("drafts.json"))
    }

    fn collection_state_path(&self, collection_id: &str) -> Result<PathBuf> {
        // The id comes from collection.yaml, which anyone can edit. Only allow UUID-like ids
        // so it can't be used to write outside the state folder.
        let is_safe = !collection_id.is_empty()
            && collection_id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-');
        if !is_safe {
            return Err(CoreError::InvalidInput(format!(
                "invalid collection id {collection_id:?}"
            )));
        }
        Ok(self.dir.join("state").join(format!("{collection_id}.json")))
    }
}

/// Missing or unreadable state is not an error: the app starts with defaults instead.
/// Losing open tabs is better than refusing to start.
fn load_or_default<T: DeserializeOwned + Default>(path: &Path) -> T {
    let Ok(text) = std::fs::read_to_string(path) else {
        return T::default();
    };
    serde_json::from_str(&text).unwrap_or_else(|err| {
        tracing::warn!(path = %path.display(), %err, "ignoring unreadable local state file");
        T::default()
    })
}

fn save_json<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    let text =
        serde_json::to_string_pretty(value).map_err(|e| CoreError::InvalidInput(e.to_string()))?;
    let dir = path
        .parent()
        .expect("state files always have a parent folder");
    std::fs::create_dir_all(dir).map_err(|e| CoreError::io(dir, e))?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|e| CoreError::io(dir, e))?;
    std::io::Write::write_all(&mut temp, text.as_bytes()).map_err(|e| CoreError::io(path, e))?;
    temp.persist(path)
        .map_err(|e| CoreError::io(path, e.error))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn env_overrides_and_aws_profiles_are_saved_renamed_copied_and_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let store = LocalStore::new(dir.path());
        assert!(store.load_env_overrides("col", "dev").is_empty());

        let overrides = EnvOverrides::from([("user".to_string(), "patrick".to_string())]);
        store.save_env_overrides("col", "dev", &overrides).unwrap();
        assert_eq!(store.load_env_overrides("col", "dev"), overrides);
        // Same environment name, other scope: separate.
        assert!(store.load_env_overrides("ws-1", "dev").is_empty());

        let profiles = AwsSecretProfiles::from([("apiKey".to_string(), "shared-sso".to_string())]);
        store
            .save_aws_secret_profiles("col", "dev", &profiles)
            .unwrap();
        assert_eq!(store.load_aws_secret_profiles("col", "dev"), profiles);

        let sources = AwsSecretSources::from([(
            "apiKey".to_string(),
            SecretSource::ApiGatewayKey {
                api_key_id: "my-own-key".into(),
                region: None,
                account: None,
            },
        )]);
        store
            .save_aws_secret_sources("col", "dev", &sources)
            .unwrap();

        store.rename_env_local("col", "dev", "local").unwrap();
        assert_eq!(store.load_aws_secret_profiles("col", "local"), profiles);
        assert_eq!(store.load_aws_secret_sources("col", "local"), sources);
        assert!(store.load_env_overrides("col", "dev").is_empty());
        assert_eq!(store.load_env_overrides("col", "local"), overrides);

        store
            .copy_env_local(("col", "local"), ("ws-1", "local copy"))
            .unwrap();
        assert_eq!(store.load_env_overrides("ws-1", "local copy"), overrides);
        assert_eq!(
            store.load_aws_secret_profiles("ws-1", "local copy"),
            profiles
        );

        store.delete_env_local("col", "local").unwrap();
        store.delete_env_local("ws-1", "local copy").unwrap();
        // Nothing left: empty scopes are dropped from the files.
        for file in [
            "env-overrides.json",
            "aws-secret-profiles.json",
            "aws-secret-sources.json",
        ] {
            let text = std::fs::read_to_string(dir.path().join(file)).unwrap();
            assert_eq!(text.trim(), "{}", "{file}");
        }
    }

    #[test]
    fn preferences_are_kept_in_range() {
        let prefs = Preferences {
            ui_scale: 500,
            editor_font_size: 2,
            git_path: Some("   ".into()),
            aws: AwsPreferences {
                config_file: Some(" /x/config ".into()),
                credentials_file: None,
                cache_minutes: 0,
            },
            ..Preferences::default()
        }
        .sanitized();
        assert_eq!(prefs.ui_scale, 150);
        assert_eq!(prefs.editor_font_size, 10);
        assert_eq!(prefs.git_path, None);
        assert_eq!(prefs.aws.config_file.as_deref(), Some("/x/config"));
        assert_eq!(prefs.aws.cache_minutes, 1);
        assert_eq!(Preferences::default().sanitized(), Preferences::default());
    }

    #[test]
    fn collection_state_from_before_tab_ranks_loads() {
        let state: CollectionState =
            serde_json::from_str(r#"{ "openTabs": ["a.yaml"], "activeTab": "a.yaml" }"#).unwrap();
        assert_eq!(state.open_tabs, ["a.yaml"]);
        assert!(state.tab_ranks.is_empty());
    }

    #[test]
    fn settings_from_before_a_field_existed_load_with_its_default() {
        let settings: AppSettings =
            serde_json::from_str(r#"{ "recentWorkspaces": ["/a"] }"#).unwrap();
        assert_eq!(settings.recent_workspaces, ["/a"]);
        assert!(!settings.show_all_collections);

        let settings: AppSettings =
            serde_json::from_str(r#"{ "showAllCollections": true }"#).unwrap();
        assert!(settings.show_all_collections);
    }

    #[test]
    fn update_check_runs_at_most_once_a_day() {
        let day = UPDATE_CHECK_INTERVAL_SECS;
        let mut settings = AppSettings::default();
        assert!(settings.update_check_due(1_000), "never checked");

        settings.last_update_check = Some(1_000);
        assert!(!settings.update_check_due(1_000 + day - 1));
        assert!(settings.update_check_due(1_000 + day));
        assert!(settings.update_check_due(10), "clock went backwards");

        settings.preferences.check_for_updates = false;
        assert!(!settings.update_check_due(1_000 + 2 * day), "switched off");
    }

    #[test]
    fn older_settings_files_still_load() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("settings.json"),
            r#"{"recentWorkspaces":["/w"],"theme":"dark","historySize":50}"#,
        )
        .unwrap();
        let settings = LocalStore::new(dir.path()).load_settings();
        assert_eq!(settings.recent_workspaces, ["/w"]);
        assert_eq!(settings.preferences, Preferences::default());
    }

    #[test]
    fn missing_or_corrupt_files_give_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let store = LocalStore::new(dir.path());
        assert_eq!(store.load_settings(), AppSettings::default());

        std::fs::write(dir.path().join("settings.json"), "{ not json").unwrap();
        assert_eq!(store.load_settings(), AppSettings::default());
    }

    #[test]
    fn settings_and_collection_state_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let store = LocalStore::new(dir.path());

        let mut settings = AppSettings::default();
        settings.remember_workspace("/a");
        settings.preferences.theme = ThemePreference::Dark;
        settings.preferences.git_path = Some("/opt/git".into());
        store.save_settings(&settings).unwrap();
        assert_eq!(store.load_settings(), settings);

        let id = "7f1c2e4a-0b5e-4a8e-9f1a-2c3d4e5f6a7b";
        let state = CollectionState {
            open_tabs: vec!["a.yaml".into(), "orders/b.yaml".into()],
            tab_ranks: vec![3, 0],
            active_tab: Some("a.yaml".into()),
            expanded_folders: vec!["orders".into()],
            active_environment: Some("dev".into()),
            aws_profiles: [("prod".to_string(), "work-sso".to_string())].into(),
            bypass_proxy: true,
        };
        store.save_collection_state(id, &state).unwrap();
        assert_eq!(store.load_collection_state(id).unwrap(), state);
    }

    fn request(name: &str) -> Box<Request> {
        serde_json::from_value(serde_json::json!({
            "version": 1, "name": name, "seq": 1, "method": "GET", "url": "https://example.com"
        }))
        .unwrap()
    }

    #[test]
    fn drafts_round_trip_and_an_empty_list_removes_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let store = LocalStore::new(dir.path());
        let id = "7f1c2e4a-0b5e-4a8e-9f1a-2c3d4e5f6a7b";
        assert!(store.load_drafts(id).unwrap().is_empty());

        let drafts = vec![Draft::Request {
            path: "orders/get.yaml".into(),
            original: request("Get order"),
            draft: request("Get one order"),
        }];
        store.save_drafts(id, &drafts).unwrap();
        assert_eq!(store.load_drafts(id).unwrap(), drafts);
        let file = dir.path().join("state").join(format!("{id}.drafts.json"));
        assert!(file.exists());
        // Next to the tab state, not instead of it.
        assert!(
            store
                .load_collection_state(id)
                .unwrap()
                .open_tabs
                .is_empty()
        );

        store.save_drafts(id, &[]).unwrap();
        assert!(!file.exists());
        store.save_drafts(id, &[]).unwrap(); // nothing to remove: still fine
    }

    #[test]
    fn an_unreadable_draft_does_not_lose_the_others() {
        let dir = tempfile::tempdir().unwrap();
        let store = LocalStore::new(dir.path());
        let id = "7f1c2e4a-0b5e-4a8e-9f1a-2c3d4e5f6a7b";
        let good = Draft::Request {
            path: "a.yaml".into(),
            original: request("A"),
            draft: request("A2"),
        };
        let file = dir.path().join("state").join(format!("{id}.drafts.json"));
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        let json = serde_json::json!([{ "kind": "somethingNew" }, good]);
        std::fs::write(&file, json.to_string()).unwrap();
        assert_eq!(store.load_drafts(id).unwrap(), vec![good]);
        assert!(store.load_drafts("../escape").is_err());
    }

    #[test]
    fn pinned_workspaces_can_be_pinned_unpinned_and_forgotten() {
        let mut settings = AppSettings::default();
        settings.remember_workspace("/a");
        settings.remember_workspace("/b");
        settings.pin_workspace("/a", true);
        settings.pin_workspace("/a", true);
        settings.pin_workspace("/c", true);
        assert_eq!(settings.pinned_workspaces, ["/a", "/c"]);
        settings.pin_workspace("/c", false);
        assert_eq!(settings.pinned_workspaces, ["/a"]);
        settings
            .active_collections
            .insert("/a".into(), "/a/collections/x".into());
        settings.remember_workspace("/a");
        assert_eq!(settings.last_open_workspace.as_deref(), Some("/a"));
        settings.forget_workspace("/a");
        assert!(settings.pinned_workspaces.is_empty());
        assert!(settings.active_collections.is_empty());
        assert_eq!(settings.last_open_workspace, None);
        assert_eq!(settings.recent_workspaces, ["/b"]);
    }

    #[test]
    fn recent_workspaces_are_deduplicated_and_capped() {
        let mut settings = AppSettings::default();
        for i in 0..15 {
            settings.remember_workspace(&format!("/ws{i}"));
        }
        settings.remember_workspace("/ws10");
        assert_eq!(settings.recent_workspaces.len(), MAX_RECENT_WORKSPACES);
        assert_eq!(settings.recent_workspaces[0], "/ws10");
        assert_eq!(
            settings
                .recent_workspaces
                .iter()
                .filter(|w| *w == "/ws10")
                .count(),
            1
        );
    }

    #[test]
    fn collection_ids_cannot_escape_the_state_folder() {
        let store = LocalStore::new("/data");
        assert!(store.load_collection_state("../../etc/passwd").is_err());
        assert!(
            store
                .save_collection_state("", &CollectionState::default())
                .is_err()
        );
    }

    #[test]
    fn saving_tabs_keeps_the_active_environment() {
        let dir = tempfile::tempdir().unwrap();
        let store = LocalStore::new(dir.path());
        let id = "0d6c2a4e-8f1b-4c3d-9e5a-7b8c9d0e1f2a";
        store
            .save_collection_state(
                id,
                &CollectionState {
                    active_environment: Some("dev".into()),
                    aws_profiles: [("prod".to_string(), "work".to_string())].into(),
                    bypass_proxy: true,
                    ..CollectionState::default()
                },
            )
            .unwrap();
        // The UI sends its tab state without the environment.
        store
            .save_view_state(
                id,
                &CollectionState {
                    open_tabs: vec!["a.yaml".into()],
                    ..CollectionState::default()
                },
            )
            .unwrap();
        let loaded = store.load_collection_state(id).unwrap();
        assert_eq!(loaded.active_environment.as_deref(), Some("dev"));
        assert!(loaded.bypass_proxy, "the proxy switch survives tab changes");
        assert_eq!(
            loaded.aws_profiles.get("prod").map(String::as_str),
            Some("work")
        );
        assert_eq!(loaded.open_tabs, vec!["a.yaml"]);
    }
}
