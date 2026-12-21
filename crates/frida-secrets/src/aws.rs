//! Secret values from AWS (PLAN.md §9.1, M17): Secrets Manager secrets, Cognito app client
//! secrets and API Gateway API keys (see [`AwsTarget`]).
//!
//! - [`list_profiles`] reads the profile names from `~/.aws/config` and `~/.aws/credentials`
//!   (or the files chosen in the settings, see [`AwsFiles`]).
//! - [`AwsSecrets`] fetches secret values with a profile, caches them in memory (15 minutes by
//!   default, changeable in the settings) and picks a key out of JSON secrets. The actual AWS call sits behind [`SecretFetcher`], so
//!   tests use a fake instead of the SDK.
//! - Errors say what to do; an expired SSO session offers `aws sso login`, which
//!   [`sso_login`] can run (it opens the browser; PLAN.md decision 2026-12-18).

use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// How long fetched values are reused before asking AWS again.
pub const CACHE_TTL: Duration = Duration::from_secs(15 * 60);

/// Where the AWS config and credentials files are. `None` means the usual place:
/// `AWS_CONFIG_FILE` / `AWS_SHARED_CREDENTIALS_FILE` if set, else `~/.aws/config` and
/// `~/.aws/credentials`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AwsFiles {
    pub config: Option<PathBuf>,
    pub credentials: Option<PathBuf>,
}

impl AwsFiles {
    /// The config file that is actually used.
    pub fn config_path(&self) -> PathBuf {
        self.config.clone().unwrap_or_else(|| {
            std::env::var_os("AWS_CONFIG_FILE")
                .map(PathBuf::from)
                .unwrap_or_else(|| home_dir().join(".aws/config"))
        })
    }

    /// The credentials file that is actually used.
    pub fn credentials_path(&self) -> PathBuf {
        self.credentials.clone().unwrap_or_else(|| {
            std::env::var_os("AWS_SHARED_CREDENTIALS_FILE")
                .map(PathBuf::from)
                .unwrap_or_else(|| home_dir().join(".aws/credentials"))
        })
    }
}

fn home_dir() -> PathBuf {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_default()
}

/// A profile from the AWS config files.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AwsProfile {
    pub name: String,
    /// Uses IAM Identity Center (SSO) login.
    pub sso: bool,
    pub region: Option<String>,
}

/// Why an AWS secret couldn't be read. The messages are meant for the user.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum AwsError {
    #[error("the AWS SSO session of profile {profile:?} has expired or is missing")]
    SsoLogin { profile: String },

    #[error("no AWS credentials found for profile {profile:?}")]
    NoCredentials { profile: String },

    /// `what` is [`AwsTarget::describe`], e.g. `secret "prod/db"`.
    #[error("{what} was not found (check the id and the region)")]
    NotFound { what: String },

    /// `permission` is the IAM action the profile's role needs.
    #[error("profile {profile:?} is not allowed to read {what} (it needs {permission})")]
    AccessDenied {
        profile: String,
        what: String,
        permission: String,
    },

    #[error("{what} is not JSON, so its key {key:?} can't be read")]
    NotJson { what: String, key: String },

    #[error("{what} has no key {key:?}")]
    MissingKey { what: String, key: String },

    #[error("asking AWS for {what} took too long")]
    Timeout { what: String },

    /// The app client exists but was created without a secret.
    #[error("{what} has no client secret")]
    NoClientSecret { what: String },

    #[error("the AWS CLI (aws) was not found; install it, or log in from a terminal")]
    CliMissing,

    /// `aws sso login` ended with an error; its output, which holds no secrets.
    #[error("aws sso login failed: {0}")]
    LoginFailed(String),

    #[error("AWS error: {0}")]
    Other(String),
}

impl AwsError {
    /// The command that fixes the problem, if there is one (for a copy button).
    pub fn fix_command(&self) -> Option<String> {
        match self {
            AwsError::SsoLogin { profile } => Some(format!("aws sso login --profile {profile}")),
            _ => None,
        }
    }

    /// The profile to log in with [`sso_login`] to fix this, if that is the fix.
    pub fn login_profile(&self) -> Option<&str> {
        match self {
            AwsError::SsoLogin { profile } => Some(profile),
            _ => None,
        }
    }
}

/// What to read from AWS (PLAN.md M17).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum AwsTarget {
    /// A Secrets Manager secret string (`GetSecretValue`).
    Secret { secret_id: String },
    /// The client secret of a Cognito app client (`DescribeUserPoolClient`), e.g. for the OAuth2
    /// client credentials grant.
    CognitoClientSecret {
        user_pool_id: String,
        client_id: String,
    },
    /// The value of an API Gateway API key (`GetApiKey` with `includeValue`).
    ApiGatewayKey { api_key_id: String },
}

impl AwsTarget {
    /// For messages: `secret "prod/db"`, `Cognito app client "abc" of pool "eu-…"`, …
    pub fn describe(&self) -> String {
        match self {
            Self::Secret { secret_id } => format!("secret {secret_id:?}"),
            Self::CognitoClientSecret {
                user_pool_id,
                client_id,
            } => format!("Cognito app client {client_id:?} of user pool {user_pool_id:?}"),
            Self::ApiGatewayKey { api_key_id } => format!("API Gateway key {api_key_id:?}"),
        }
    }

    /// The IAM permission reading this needs, for "access denied" messages.
    pub fn permission(&self) -> &'static str {
        match self {
            Self::Secret { .. } => "secretsmanager:GetSecretValue",
            Self::CognitoClientSecret { .. } => "cognito-idp:DescribeUserPoolClient",
            Self::ApiGatewayKey { .. } => "apigateway:GET",
        }
    }

    /// The region when none is set: a Cognito user pool id starts with its region
    /// (`eu-central-1_AbCdEf`). Otherwise the profile's region.
    pub fn default_region(&self) -> Option<String> {
        match self {
            Self::CognitoClientSecret { user_pool_id, .. } => user_pool_id
                .split_once('_')
                .map(|(region, _)| region.to_string())
                .filter(|r| !r.is_empty()),
            _ => None,
        }
    }
}

/// The parts of an ARN, `arn:<partition>:<service>:<region>:<account>:<resource>` (PLAN.md M26).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Arn {
    pub service: String,
    /// Empty for global resources.
    pub region: String,
    /// Empty for some services, e.g. API Gateway.
    pub account: String,
    pub resource: String,
}

/// Reads an ARN; `None` when `text` isn't one (then it is a plain id).
pub fn parse_arn(text: &str) -> Option<Arn> {
    // `splitn(6, ':')`: the resource itself may contain `:` (Secrets Manager: `secret:name-AbCd`).
    let mut parts = text.trim().splitn(6, ':');
    if parts.next()? != "arn" {
        return None;
    }
    let _partition = parts.next()?;
    let arn = Arn {
        service: parts.next()?.to_string(),
        region: parts.next()?.to_string(),
        account: parts.next()?.to_string(),
        resource: parts.next()?.to_string(),
    };
    (!arn.service.is_empty() && !arn.resource.is_empty()).then_some(arn)
}

/// What a secret source reads, built from what the user entered: an id or an ARN. Also returns
/// the region the ARN names, which is used when the source sets none.
pub fn secret_target(secret_id_or_arn: &str) -> (AwsTarget, Option<String>) {
    let input = secret_id_or_arn.trim();
    // `GetSecretValue` takes the ARN itself as the secret id.
    let region = parse_arn(input)
        .filter(|a| a.service == "secretsmanager")
        .map(|a| a.region);
    (
        AwsTarget::Secret {
            secret_id: input.to_string(),
        },
        region.filter(|r| !r.is_empty()),
    )
}

/// See [`secret_target`]. `arn:aws:cognito-idp:<region>:<account>:userpool/<pool id>`.
pub fn cognito_target(user_pool_id_or_arn: &str, client_id: &str) -> (AwsTarget, Option<String>) {
    let input = user_pool_id_or_arn.trim();
    let arn = parse_arn(input).filter(|a| a.service == "cognito-idp");
    let user_pool_id = arn
        .as_ref()
        .and_then(|a| a.resource.strip_prefix("userpool/"))
        .unwrap_or(input)
        .to_string();
    (
        AwsTarget::CognitoClientSecret {
            user_pool_id,
            client_id: client_id.trim().to_string(),
        },
        arn.map(|a| a.region).filter(|r| !r.is_empty()),
    )
}

/// See [`secret_target`]. `arn:aws:apigateway:<region>::/apikeys/<key id>`.
pub fn api_gateway_target(api_key_id_or_arn: &str) -> (AwsTarget, Option<String>) {
    let input = api_key_id_or_arn.trim();
    let arn = parse_arn(input).filter(|a| a.service == "apigateway");
    let api_key_id = arn
        .as_ref()
        .and_then(|a| a.resource.strip_prefix("/apikeys/"))
        .unwrap_or(input)
        .to_string();
    (
        AwsTarget::ApiGatewayKey { api_key_id },
        arn.map(|a| a.region).filter(|r| !r.is_empty()),
    )
}

/// Which value to read, and how.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct AwsSecretRef {
    pub profile: String,
    /// `None` uses [`AwsTarget::default_region`], then the profile's region.
    pub region: Option<String>,
    pub target: AwsTarget,
    /// Read this key from a JSON value instead of using the whole string (Secrets Manager).
    pub json_key: Option<String>,
}

/// A boxed future that can move between threads (`async fn` can't be used in a `dyn` trait).
pub type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send>>;

/// How AWS calls reach AWS (PLAN.md M16): through the proxy from `HTTPS_PROXY`/`NO_PROXY`
/// (the default), directly, or through a manual proxy. Built by the app from its network
/// settings. `Debug` is written by hand so the password never shows.
#[derive(Clone, Default, PartialEq, Eq)]
pub enum AwsProxy {
    #[default]
    FromEnv,
    Disabled,
    Manual {
        /// `http://host:port` or `https://host:port`, without credentials.
        url: String,
        username: Option<String>,
        password: Option<String>,
        /// `NO_PROXY` syntax: `localhost,.internal,10.0.0.0/8`.
        no_proxy: String,
    },
}

impl std::fmt::Debug for AwsProxy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::FromEnv => write!(f, "FromEnv"),
            Self::Disabled => write!(f, "Disabled"),
            Self::Manual {
                url,
                username,
                no_proxy,
                ..
            } => f
                .debug_struct("Manual")
                .field("url", url)
                .field("username", username)
                .field("no_proxy", no_proxy)
                .finish_non_exhaustive(),
        }
    }
}

/// Reads one secret string from AWS. [`SdkFetcher`] is the real one.
pub trait SecretFetcher: Send + Sync {
    fn fetch(
        &self,
        files: &AwsFiles,
        proxy: &AwsProxy,
        profile: &str,
        region: Option<&str>,
        target: &AwsTarget,
    ) -> BoxFuture<Result<String, AwsError>>;

    /// Whether `profile` has working credentials right now (an SSO profile: a session that
    /// isn't expired), without reading any secret. `Ok` unless overridden, for test fakes.
    fn check_login(
        &self,
        _files: &AwsFiles,
        _proxy: &AwsProxy,
        _profile: &str,
    ) -> BoxFuture<Result<(), AwsError>> {
        Box::pin(async { Ok(()) })
    }
}

/// `(profile, region, target)`: one AWS value, whatever JSON key is read from it.
type CacheKey = (String, Option<String>, AwsTarget);

/// Secret values from AWS, cached in memory (with when they were fetched). Share one per app.
pub struct AwsSecrets {
    fetcher: Arc<dyn SecretFetcher>,
    /// The settings can change while the app runs, hence the locks (read often, written rarely).
    ttl: RwLock<Duration>,
    files: RwLock<AwsFiles>,
    proxy: RwLock<AwsProxy>,
    cache: Mutex<HashMap<CacheKey, (Instant, String)>>,
}

impl AwsSecrets {
    pub fn new(fetcher: Arc<dyn SecretFetcher>) -> Self {
        Self::with_ttl(fetcher, CACHE_TTL)
    }

    pub fn with_ttl(fetcher: Arc<dyn SecretFetcher>, ttl: Duration) -> Self {
        Self {
            fetcher,
            ttl: RwLock::new(ttl),
            files: RwLock::new(AwsFiles::default()),
            proxy: RwLock::new(AwsProxy::default()),
            cache: Mutex::new(HashMap::new()),
        }
    }

    /// Applies the settings. Other files can mean other credentials, so changing them empties
    /// the cache.
    pub fn configure(&self, ttl: Duration, files: AwsFiles) {
        *self.ttl.write().expect("aws ttl lock poisoned") = ttl;
        let mut current = self.files.write().expect("aws files lock poisoned");
        if *current != files {
            *current = files;
            self.clear(None);
        }
    }

    /// Sets how later AWS calls reach AWS. Cached values stay valid (same credentials).
    pub fn set_proxy(&self, proxy: AwsProxy) {
        *self.proxy.write().expect("aws proxy lock poisoned") = proxy;
    }

    /// The config files in use (for listing profiles).
    pub fn files(&self) -> AwsFiles {
        self.files.read().expect("aws files lock poisoned").clone()
    }

    /// With the real AWS SDK.
    pub fn with_sdk() -> Self {
        Self::new(Arc::new(SdkFetcher))
    }

    /// The value from the cache, without asking AWS (`None` when not cached or expired).
    pub fn cached(&self, secret: &AwsSecretRef) -> Option<Result<String, AwsError>> {
        let cache = self.cache.lock().expect("aws cache lock poisoned");
        let (fetched, raw) = cache.get(&cache_key(secret))?;
        let ttl = *self.ttl.read().expect("aws ttl lock poisoned");
        (fetched.elapsed() < ttl).then(|| pick(raw, secret))
    }

    /// The secret's value: from the cache when fresh, otherwise from AWS.
    pub async fn get(&self, secret: &AwsSecretRef) -> Result<String, AwsError> {
        if let Some(value) = self.cached(secret) {
            return value;
        }
        let raw = self.fetch_raw(secret).await?;
        pick(&raw, secret)
    }

    /// The field names of a JSON secret, for "pick a field" in the UI (PLAN.md M26). Never the
    /// values. Empty when the secret isn't a JSON object.
    pub async fn json_fields(&self, secret: &AwsSecretRef) -> Result<Vec<String>, AwsError> {
        let raw = match self.cached_raw(secret) {
            Some(raw) => raw,
            None => self.fetch_raw(secret).await?,
        };
        Ok(match serde_json::from_str::<serde_json::Value>(&raw) {
            Ok(serde_json::Value::Object(map)) => map.keys().cloned().collect(),
            _ => Vec::new(),
        })
    }

    /// The whole secret string from the cache, if fresh.
    fn cached_raw(&self, secret: &AwsSecretRef) -> Option<String> {
        let cache = self.cache.lock().expect("aws cache lock poisoned");
        let (fetched, raw) = cache.get(&cache_key(secret))?;
        let ttl = *self.ttl.read().expect("aws ttl lock poisoned");
        (fetched.elapsed() < ttl).then(|| raw.clone())
    }

    /// Asks AWS for the whole secret string and caches it.
    async fn fetch_raw(&self, secret: &AwsSecretRef) -> Result<String, AwsError> {
        let files = self.files();
        let proxy = self.proxy.read().expect("aws proxy lock poisoned").clone();
        let raw = self
            .fetcher
            .fetch(
                &files,
                &proxy,
                &secret.profile,
                secret
                    .region
                    .clone()
                    .or_else(|| secret.target.default_region())
                    .as_deref(),
                &secret.target,
            )
            .await?;
        // The lock is taken only after the await, never held across it.
        self.cache
            .lock()
            .expect("aws cache lock poisoned")
            .insert(cache_key(secret), (Instant::now(), raw.clone()));
        Ok(raw)
    }

    /// Whether `profile` can log in to AWS right now, e.g. [`AwsError::SsoLogin`] when its SSO
    /// session has expired (PLAN.md M27). Asks AWS for credentials only, never for a secret.
    pub async fn check_login(&self, profile: &str) -> Result<(), AwsError> {
        let files = self.files();
        let proxy = self.proxy.read().expect("aws proxy lock poisoned").clone();
        self.fetcher.check_login(&files, &proxy, profile).await
    }

    /// Forgets cached values ("refresh secrets"), all or those of one profile.
    pub fn clear(&self, profile: Option<&str>) {
        let mut cache = self.cache.lock().expect("aws cache lock poisoned");
        match profile {
            Some(p) => cache.retain(|(profile, _, _), _| profile != p),
            None => cache.clear(),
        }
    }
}

fn cache_key(secret: &AwsSecretRef) -> CacheKey {
    (
        secret.profile.clone(),
        secret.region.clone(),
        secret.target.clone(),
    )
}

/// The whole secret string, or one key of a JSON secret.
fn pick(raw: &str, secret: &AwsSecretRef) -> Result<String, AwsError> {
    let Some(key) = secret.json_key.as_deref().filter(|k| !k.is_empty()) else {
        return Ok(raw.to_string());
    };
    let json: serde_json::Value = serde_json::from_str(raw).map_err(|_| AwsError::NotJson {
        what: secret.target.describe(),
        key: key.to_string(),
    })?;
    match json.get(key) {
        Some(serde_json::Value::String(s)) => Ok(s.clone()),
        Some(other) => Ok(other.to_string()),
        None => Err(AwsError::MissingKey {
            what: secret.target.describe(),
            key: key.to_string(),
        }),
    }
}

/// The real fetcher: the AWS SDK with the named profile (credentials, SSO and region come from
/// the AWS config files, exactly like the AWS CLI).
pub struct SdkFetcher;

impl SecretFetcher for SdkFetcher {
    fn fetch(
        &self,
        files: &AwsFiles,
        proxy: &AwsProxy,
        profile: &str,
        region: Option<&str>,
        target: &AwsTarget,
    ) -> BoxFuture<Result<String, AwsError>> {
        let files = files.clone();
        let http_client = http_client(proxy);
        let profile = profile.to_string();
        let region = region.map(str::to_string);
        let target = target.clone();
        Box::pin(async move {
            let what = target.describe();
            let call = async {
                // The HTTP client is used for AWS and for the credential providers (SSO too).
                let mut loader = aws_config::defaults(aws_config::BehaviorVersion::latest())
                    .http_client(http_client)
                    .profile_name(&profile);
                if let Some(region) = region {
                    loader = loader.region(aws_config::Region::new(region));
                }
                if files != AwsFiles::default() {
                    loader = loader.profile_files(profile_files(&files));
                }
                let config = loader.load().await;
                call_aws(&config, &target).await
            };
            tokio::time::timeout(Duration::from_secs(30), call)
                .await
                .map_err(|_| AwsError::Timeout { what: what.clone() })?
                .map_err(|failure| match failure {
                    Failure::Sdk(message) => classify(&message, &profile, &target),
                    Failure::Value(err) => err,
                })
        })
    }
    fn check_login(
        &self,
        files: &AwsFiles,
        proxy: &AwsProxy,
        profile: &str,
    ) -> BoxFuture<Result<(), AwsError>> {
        // `ProvideCredentials` is a trait: it must be in scope to call `provide_credentials`.
        use aws_sdk_secretsmanager::config::ProvideCredentials;

        let files = files.clone();
        let http_client = http_client(proxy);
        let profile = profile.to_string();
        Box::pin(async move {
            let call = async {
                let mut loader = aws_config::defaults(aws_config::BehaviorVersion::latest())
                    .http_client(http_client)
                    .profile_name(&profile);
                if files != AwsFiles::default() {
                    loader = loader.profile_files(profile_files(&files));
                }
                let config = loader.load().await;
                let Some(provider) = config.credentials_provider() else {
                    return Err(AwsError::NoCredentials {
                        profile: profile.clone(),
                    });
                };
                // For an SSO profile this reads the cached token and trades it for role
                // credentials, which fails once the session is gone.
                provider
                    .provide_credentials()
                    .await
                    .map(|_| ())
                    .map_err(|e| classify_credentials(&error_chain(&e), &profile))
            };
            tokio::time::timeout(Duration::from_secs(15), call)
                .await
                .map_err(|_| AwsError::Timeout {
                    what: format!("the login of profile {profile:?}"),
                })?
        })
    }
}

/// Why an AWS call failed: the SDK's error (to be classified) or a problem with the value.
enum Failure {
    Sdk(String),
    Value(AwsError),
}

/// One call to the service behind `target`. Each SDK has its own error type, so errors are
/// turned into their message (with causes) right here.
async fn call_aws(config: &aws_config::SdkConfig, target: &AwsTarget) -> Result<String, Failure> {
    let what = target.describe();
    match target {
        AwsTarget::Secret { secret_id } => {
            let output = aws_sdk_secretsmanager::Client::new(config)
                .get_secret_value()
                .secret_id(secret_id)
                .send()
                .await
                .map_err(|e| Failure::Sdk(error_chain(&e)))?;
            match (output.secret_string(), output.secret_binary()) {
                (Some(text), _) => Ok(text.to_string()),
                (None, Some(blob)) => String::from_utf8(blob.as_ref().to_vec()).map_err(|_| {
                    Failure::Value(AwsError::Other(format!("{what} is binary, not text")))
                }),
                (None, None) => Err(Failure::Value(AwsError::Other(format!(
                    "{what} has no value"
                )))),
            }
        }
        AwsTarget::CognitoClientSecret {
            user_pool_id,
            client_id,
        } => {
            let output = aws_sdk_cognitoidentityprovider::Client::new(config)
                .describe_user_pool_client()
                .user_pool_id(user_pool_id)
                .client_id(client_id)
                .send()
                .await
                .map_err(|e| Failure::Sdk(error_chain(&e)))?;
            output
                .user_pool_client()
                .and_then(|client| client.client_secret())
                .map(str::to_string)
                .ok_or(Failure::Value(AwsError::NoClientSecret { what }))
        }
        AwsTarget::ApiGatewayKey { api_key_id } => {
            let output = aws_sdk_apigateway::Client::new(config)
                .get_api_key()
                .api_key(api_key_id)
                .include_value(true)
                .send()
                .await
                .map_err(|e| Failure::Sdk(error_chain(&e)))?;
            output
                .value()
                .map(str::to_string)
                .ok_or(Failure::Value(AwsError::Other(format!(
                    "{what} has no value"
                ))))
        }
    }
}

/// The SDK's HTTP client with Frida's proxy setting. The SDK's default client ignores proxies,
/// so it is built here like the default one (rustls with aws-lc), plus the proxy.
///
/// `build_with_connector_fn` is the hook the SDK offers for custom connectors; the closure
/// copies what the SDK's own builder passes on (connector settings, the sleep source), so
/// timeouts keep working.
fn http_client(proxy: &AwsProxy) -> aws_sdk_secretsmanager::config::SharedHttpClient {
    use aws_smithy_http_client::proxy::ProxyConfig;
    use aws_smithy_http_client::tls::{Provider, rustls_provider::CryptoMode};
    use aws_smithy_http_client::{Builder, Connector};

    let config = match proxy {
        AwsProxy::FromEnv => ProxyConfig::from_env(),
        AwsProxy::Disabled => ProxyConfig::disabled(),
        AwsProxy::Manual {
            url,
            username,
            password,
            no_proxy,
        } => match ProxyConfig::all(url.as_str()) {
            Ok(mut config) => {
                if let Some(username) = username {
                    config = config
                        .with_basic_auth(username.as_str(), password.as_deref().unwrap_or(""));
                }
                config.no_proxy(no_proxy)
            }
            // e.g. a SOCKS proxy, which the SDK doesn't support.
            Err(err) => {
                tracing::warn!(%err, "AWS calls can't use this proxy; using HTTPS_PROXY instead");
                ProxyConfig::from_env()
            }
        },
    };
    Builder::new().build_with_connector_fn(move |settings, components| {
        let mut builder = Connector::builder().proxy_config(config.clone());
        builder.set_connector_settings(settings.cloned());
        if let Some(components) = components {
            builder.set_sleep_impl(components.sleep_impl());
        }
        builder
            .tls_provider(Provider::Rustls(CryptoMode::AwsLc))
            .build()
    })
}

/// The SDK's view of [`AwsFiles`]: a chosen file replaces the usual one, the other stays.
fn profile_files(files: &AwsFiles) -> aws_runtime::env_config::file::EnvConfigFiles {
    use aws_runtime::env_config::file::{EnvConfigFileKind as ProfileFileKind, EnvConfigFiles};
    let mut builder = EnvConfigFiles::builder();
    builder = match &files.config {
        Some(path) => builder.with_file(ProfileFileKind::Config, path),
        None => builder.include_default_config_file(true),
    };
    builder = match &files.credentials {
        Some(path) => builder.with_file(ProfileFileKind::Credentials, path),
        None => builder.include_default_credentials_file(true),
    };
    builder.build()
}

/// The error and all its causes in one line (the SDK nests the interesting part).
fn error_chain(error: &dyn std::error::Error) -> String {
    let mut message = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        message.push_str(": ");
        message.push_str(&cause.to_string());
        source = cause.source();
    }
    message
}

/// Turns an SDK error message into an actionable [`AwsError`].
pub(crate) fn classify(message: &str, profile: &str, target: &AwsTarget) -> AwsError {
    let lower = message.to_lowercase();
    let what = target.describe();
    if sso_session_gone(&lower) {
        AwsError::SsoLogin {
            profile: profile.to_string(),
        }
    } else if lower.contains("resourcenotfound")
        || lower.contains("notfoundexception")
        || lower.contains("can't find the specified secret")
        || lower.contains("user pool client")
            && (lower.contains("does not exist") || lower.contains("not found"))
    {
        AwsError::NotFound { what }
    } else if lower.contains("accessdenied")
        || lower.contains("not authorized")
        || lower.contains("unauthorizedoperation")
    {
        AwsError::AccessDenied {
            profile: profile.to_string(),
            what,
            permission: target.permission().to_string(),
        }
    } else if lower.contains("no credentials")
        || lower.contains("credentialsnotloaded")
        || lower.contains("failed to load credentials")
        || lower.contains("could not find profile")
    {
        AwsError::NoCredentials {
            profile: profile.to_string(),
        }
    } else {
        AwsError::Other(message.to_string())
    }
}

/// Whether a (lowercased) SDK message means the SSO login is gone. Loading SSO credentials
/// fails in several ways then: an expired or missing token in `~/.aws/sso/cache`, or the portal
/// refusing the cached token ("UnauthorizedException: Session token not found or invalid",
/// which doesn't say "SSO").
fn sso_session_gone(lower: &str) -> bool {
    let sso_expired = lower.contains("sso")
        && (lower.contains("expired")
            || lower.contains("token")
            || lower.contains("session")
            || lower.contains("cache"));
    let credentials_refused = (lower.contains("loading credentials")
        || lower.contains("credentials provider"))
        && (lower.contains("session token not found or invalid")
            || lower.contains("unauthorizedexception")
            || lower.contains("token is expired")
            || lower.contains("token has expired"));
    sso_expired || credentials_refused
}

/// Turns a failed credentials lookup ([`SecretFetcher::check_login`]) into an [`AwsError`].
pub(crate) fn classify_credentials(message: &str, profile: &str) -> AwsError {
    let lower = message.to_lowercase();
    if sso_session_gone(&lower) {
        AwsError::SsoLogin {
            profile: profile.to_string(),
        }
    } else if lower.contains("no credentials")
        || lower.contains("credentialsnotloaded")
        || lower.contains("could not find profile")
    {
        AwsError::NoCredentials {
            profile: profile.to_string(),
        }
    } else {
        AwsError::Other(message.to_string())
    }
}

/// How long [`sso_login`] waits for the user to confirm the login in the browser.
const LOGIN_TIMEOUT: Duration = Duration::from_secs(5 * 60);

/// Runs `aws sso login --profile <profile>`: the AWS CLI opens the browser, waits until the
/// user confirms, and writes the new token to `~/.aws/sso/cache`, where the SDK finds it on the
/// next fetch. Cached values of the profile are kept; failed fetches were never cached.
///
/// The profile is passed as its own argument (no shell), so a name can't inject commands. The
/// output can contain the device code and URL, never credentials, so it may go into errors.
pub async fn sso_login(files: &AwsFiles, profile: &str) -> Result<(), AwsError> {
    let aws = find_aws_cli().ok_or(AwsError::CliMissing)?;
    let mut command = tokio::process::Command::new(aws);
    command
        .args(["sso", "login", "--profile", profile])
        .stdin(std::process::Stdio::null())
        // Ends the CLI if the login is abandoned (the future is dropped on timeout).
        .kill_on_drop(true);
    if let Some(config) = &files.config {
        command.env("AWS_CONFIG_FILE", config);
    }
    if let Some(credentials) = &files.credentials {
        command.env("AWS_SHARED_CREDENTIALS_FILE", credentials);
    }
    tracing::info!(profile, "running aws sso login");
    let output = tokio::time::timeout(LOGIN_TIMEOUT, command.output())
        .await
        .map_err(|_| AwsError::LoginFailed("no login was confirmed within 5 minutes".into()))?
        .map_err(|e| AwsError::LoginFailed(e.to_string()))?;
    if output.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    let message = [stderr.trim(), stdout.trim()]
        .into_iter()
        .find(|m| !m.is_empty())
        .unwrap_or("it exited with an error")
        .to_string();
    Err(AwsError::LoginFailed(message))
}

/// The `aws` program: from the PATH, or from where its installers put it. An app started from
/// the macOS Dock or Finder gets a short PATH (`/usr/bin:/bin:...`) without Homebrew's or the
/// AWS installer's folder, so those are tried too.
fn find_aws_cli() -> Option<PathBuf> {
    let name = if cfg!(windows) { "aws.exe" } else { "aws" };
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect())
        .unwrap_or_default();
    if cfg!(windows) {
        dirs.push(PathBuf::from(r"C:\Program Files\Amazon\AWSCLIV2"));
    } else {
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
        if let Some(home) = std::env::var_os("HOME") {
            dirs.push(PathBuf::from(home).join(".local/bin"));
        }
    }
    dirs.into_iter()
        .map(|dir| dir.join(name))
        .find(|path| path.is_file())
}

/// The profiles in the AWS config and credentials files (see [`AwsFiles`]), sorted by name.
pub fn list_profiles(files: &AwsFiles) -> Vec<AwsProfile> {
    parse_profiles(
        &std::fs::read_to_string(files.config_path()).unwrap_or_default(),
        &std::fs::read_to_string(files.credentials_path()).unwrap_or_default(),
    )
}

/// The position of profile `name`, added if it isn't there yet. (A plain function rather than
/// a closure: a closure capturing `profiles` mutably would keep it borrowed for the whole loop.)
fn profile_index(profiles: &mut Vec<AwsProfile>, name: String) -> usize {
    match profiles.iter().position(|p| p.name == name) {
        Some(i) => i,
        None => {
            profiles.push(AwsProfile {
                name,
                sso: false,
                region: None,
            });
            profiles.len() - 1
        }
    }
}

/// Profile names from the two INI files. In `config` sections are `[profile name]` (and
/// `[default]`); in `credentials` just `[name]`. `[sso-session x]` sections aren't profiles.
pub fn parse_profiles(config: &str, credentials: &str) -> Vec<AwsProfile> {
    let mut profiles: Vec<AwsProfile> = Vec::new();
    for (text, in_config) in [(config, true), (credentials, false)] {
        let mut current: Option<usize> = None;
        for line in text.lines() {
            let line = line.trim();
            if line.starts_with('#') || line.starts_with(';') || line.is_empty() {
                continue;
            }
            if let Some(section) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
                let section = section.trim();
                let name = if in_config {
                    if section == "default" {
                        Some("default".to_string())
                    } else {
                        section
                            .strip_prefix("profile ")
                            .map(|n| n.trim().to_string())
                    }
                } else {
                    Some(section.to_string())
                };
                current = name
                    .filter(|n| !n.is_empty())
                    .map(|n| profile_index(&mut profiles, n));
                continue;
            }
            let (Some(index), Some((key, value))) = (current, line.split_once('=')) else {
                continue;
            };
            let (key, value) = (key.trim(), value.trim());
            if key.starts_with("sso_") {
                profiles[index].sso = true;
            } else if key == "region" {
                profiles[index].region = Some(value.to_string());
            }
        }
    }
    profiles.sort_by(|a, b| a.name.cmp(&b.name));
    profiles
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    #[test]
    fn arns_give_the_id_and_the_region() {
        let arn =
            parse_arn("arn:aws:secretsmanager:eu-west-1:111122223333:secret:shop/dev/db-AbCdEf")
                .unwrap();
        assert_eq!(arn.service, "secretsmanager");
        assert_eq!(arn.region, "eu-west-1");
        assert_eq!(arn.account, "111122223333");
        // The resource keeps its own colon.
        assert_eq!(arn.resource, "secret:shop/dev/db-AbCdEf");
        assert_eq!(parse_arn("shop/dev/db"), None);
        assert_eq!(parse_arn("arn:aws"), None);

        // Secrets Manager takes the ARN as it is; the region comes from it.
        let (target, region) = secret_target(
            " arn:aws:secretsmanager:eu-west-1:111122223333:secret:shop/dev/db-AbCdEf ",
        );
        assert_eq!(
            target,
            AwsTarget::Secret {
                secret_id:
                    "arn:aws:secretsmanager:eu-west-1:111122223333:secret:shop/dev/db-AbCdEf".into()
            }
        );
        assert_eq!(region.as_deref(), Some("eu-west-1"));
        assert_eq!(secret_target("shop/dev/db").1, None);

        let (target, region) = cognito_target(
            "arn:aws:cognito-idp:eu-central-1:111122223333:userpool/eu-central-1_AbC123",
            " client ",
        );
        assert_eq!(
            target,
            AwsTarget::CognitoClientSecret {
                user_pool_id: "eu-central-1_AbC123".into(),
                client_id: "client".into()
            }
        );
        assert_eq!(region.as_deref(), Some("eu-central-1"));
        // A plain pool id: the region comes from its prefix later (`default_region`).
        assert_eq!(cognito_target("eu-central-1_AbC123", "c").1, None);

        let (target, region) = api_gateway_target("arn:aws:apigateway:us-east-1::/apikeys/a1b2c3");
        assert_eq!(
            target,
            AwsTarget::ApiGatewayKey {
                api_key_id: "a1b2c3".into()
            }
        );
        assert_eq!(region.as_deref(), Some("us-east-1"));
        // An ARN of another service is taken as an id (and will fail with "not found").
        assert_eq!(
            api_gateway_target("arn:aws:s3:::bucket").0,
            AwsTarget::ApiGatewayKey {
                api_key_id: "arn:aws:s3:::bucket".into()
            }
        );
    }

    /// Counts calls, remembers the regions asked for, and answers from a fixed map keyed by
    /// the secret id, the Cognito client id or the API key id.
    struct FakeFetcher {
        calls: AtomicUsize,
        regions: Mutex<Vec<Option<String>>>,
        answers: HashMap<String, Result<String, AwsError>>,
    }

    impl SecretFetcher for FakeFetcher {
        fn fetch(
            &self,
            _: &AwsFiles,
            _: &AwsProxy,
            _: &str,
            region: Option<&str>,
            target: &AwsTarget,
        ) -> BoxFuture<Result<String, AwsError>> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.regions
                .lock()
                .unwrap()
                .push(region.map(str::to_string));
            let id = match target {
                AwsTarget::Secret { secret_id } => secret_id,
                AwsTarget::CognitoClientSecret { client_id, .. } => client_id,
                AwsTarget::ApiGatewayKey { api_key_id } => api_key_id,
            };
            let answer = self.answers.get(id).cloned().unwrap_or_else(|| {
                Err(AwsError::NotFound {
                    what: target.describe(),
                })
            });
            Box::pin(async move { answer })
        }
    }

    fn secret(id: &str, key: Option<&str>) -> AwsSecretRef {
        AwsSecretRef {
            profile: "dev".into(),
            region: None,
            target: AwsTarget::Secret {
                secret_id: id.into(),
            },
            json_key: key.map(str::to_string),
        }
    }

    fn fake() -> Arc<FakeFetcher> {
        Arc::new(FakeFetcher {
            calls: AtomicUsize::new(0),
            regions: Mutex::new(Vec::new()),
            answers: HashMap::from([
                ("app-client".to_string(), Ok("cl1ent-s3cret".to_string())),
                ("key-id".to_string(), Ok("ap1-key".to_string())),
                ("plain".to_string(), Ok("s3cr3t".to_string())),
                (
                    "json".to_string(),
                    Ok(r#"{"password":"pw","port":5432}"#.to_string()),
                ),
            ]),
        })
    }

    #[tokio::test]
    async fn caches_values_until_the_ttl_or_a_refresh() {
        let fetcher = fake();
        let aws = AwsSecrets::new(fetcher.clone());
        assert_eq!(aws.get(&secret("plain", None)).await.unwrap(), "s3cr3t");
        assert_eq!(aws.get(&secret("plain", None)).await.unwrap(), "s3cr3t");
        assert_eq!(fetcher.calls.load(Ordering::SeqCst), 1);

        aws.clear(Some("dev"));
        aws.get(&secret("plain", None)).await.unwrap();
        assert_eq!(fetcher.calls.load(Ordering::SeqCst), 2);

        let expired = AwsSecrets::with_ttl(fetcher.clone(), Duration::ZERO);
        expired.get(&secret("plain", None)).await.unwrap();
        assert!(expired.cached(&secret("plain", None)).is_none());

        // Settings: a longer cache time applies to values already cached; other files empty it.
        expired.configure(Duration::from_secs(60), AwsFiles::default());
        assert!(expired.cached(&secret("plain", None)).is_some());
        let other = AwsFiles {
            config: Some("/elsewhere/config".into()),
            credentials: None,
        };
        expired.configure(Duration::from_secs(60), other.clone());
        assert!(expired.cached(&secret("plain", None)).is_none());
        assert_eq!(expired.files(), other);
    }

    #[tokio::test]
    async fn json_keys_are_picked_from_one_fetch() {
        let fetcher = fake();
        let aws = AwsSecrets::new(fetcher.clone());
        assert_eq!(
            aws.get(&secret("json", Some("password"))).await.unwrap(),
            "pw"
        );
        assert_eq!(
            aws.get(&secret("json", Some("port"))).await.unwrap(),
            "5432"
        );
        assert_eq!(fetcher.calls.load(Ordering::SeqCst), 1);
        assert!(matches!(
            aws.get(&secret("json", Some("user"))).await,
            Err(AwsError::MissingKey { .. })
        ));
        assert!(matches!(
            aws.get(&secret("plain", Some("x"))).await,
            Err(AwsError::NotJson { .. })
        ));
        assert!(matches!(
            aws.get(&secret("missing", None)).await,
            Err(AwsError::NotFound { .. })
        ));
    }

    #[tokio::test]
    async fn json_field_names_come_from_the_cached_fetch_and_never_values() {
        let fetcher = fake();
        let aws = AwsSecrets::new(fetcher.clone());
        let mut fields = aws.json_fields(&secret("json", None)).await.unwrap();
        fields.sort();
        assert_eq!(fields, ["password", "port"]);
        // Reading a field afterwards uses the same fetch.
        assert_eq!(
            aws.get(&secret("json", Some("password"))).await.unwrap(),
            "pw"
        );
        assert_eq!(fetcher.calls.load(Ordering::SeqCst), 1);
        // A plain secret has no fields.
        assert!(
            aws.json_fields(&secret("plain", None))
                .await
                .unwrap()
                .is_empty()
        );
    }

    #[tokio::test]
    async fn cognito_and_api_gateway_values_are_cached_per_target() {
        let fetcher = fake();
        let aws = AwsSecrets::new(fetcher.clone());
        let cognito = AwsSecretRef {
            profile: "dev".into(),
            region: None,
            target: AwsTarget::CognitoClientSecret {
                user_pool_id: "eu-central-1_AbC123".into(),
                client_id: "app-client".into(),
            },
            json_key: None,
        };
        let api_key = AwsSecretRef {
            region: Some("us-east-1".into()),
            target: AwsTarget::ApiGatewayKey {
                api_key_id: "key-id".into(),
            },
            ..cognito.clone()
        };
        assert_eq!(aws.get(&cognito).await.unwrap(), "cl1ent-s3cret");
        assert_eq!(aws.get(&api_key).await.unwrap(), "ap1-key");
        assert_eq!(aws.get(&cognito).await.unwrap(), "cl1ent-s3cret");
        assert_eq!(
            fetcher.calls.load(Ordering::SeqCst),
            2,
            "one fetch per target"
        );
        // The pool id names its region; an explicit region wins.
        assert_eq!(
            *fetcher.regions.lock().unwrap(),
            [
                Some("eu-central-1".to_string()),
                Some("us-east-1".to_string())
            ]
        );
        assert_eq!(
            AwsTarget::Secret {
                secret_id: "x".into()
            }
            .default_region(),
            None
        );
        let missing = AwsSecretRef {
            target: AwsTarget::ApiGatewayKey {
                api_key_id: "nope".into(),
            },
            ..api_key
        };
        assert_eq!(
            aws.get(&missing).await.unwrap_err().to_string(),
            "API Gateway key \"nope\" was not found (check the id and the region)"
        );
    }

    fn db() -> AwsTarget {
        AwsTarget::Secret {
            secret_id: "db".into(),
        }
    }

    #[test]
    fn access_denied_names_the_missing_permission() {
        let key = AwsTarget::ApiGatewayKey {
            api_key_id: "k1".into(),
        };
        let err = classify(
            "service error: AccessDeniedException: User is not authorized to perform: apigateway:GET",
            "dev",
            &key,
        );
        assert_eq!(
            err.to_string(),
            "profile \"dev\" is not allowed to read API Gateway key \"k1\" (it needs apigateway:GET)"
        );
        let cognito = AwsTarget::CognitoClientSecret {
            user_pool_id: "p".into(),
            client_id: "c".into(),
        };
        assert_eq!(cognito.permission(), "cognito-idp:DescribeUserPoolClient");
    }

    #[test]
    fn failed_credential_checks_say_whether_to_log_in() {
        let refused = "the credentials provider was not properly configured: \
            UnauthorizedException: Session token not found or invalid";
        assert_eq!(
            classify_credentials(refused, "dev"),
            AwsError::SsoLogin {
                profile: "dev".into()
            }
        );
        assert_eq!(
            classify_credentials(
                "the SSO session has expired or is invalid: token cache missing",
                "dev"
            ),
            AwsError::SsoLogin {
                profile: "dev".into()
            }
        );
        assert_eq!(
            classify_credentials("ProfileFile error: could not find profile dev", "dev"),
            AwsError::NoCredentials {
                profile: "dev".into()
            }
        );
        // No network says nothing about the login.
        assert!(matches!(
            classify_credentials("dispatch failure: io error: connection refused", "dev"),
            AwsError::Other(_)
        ));
    }

    #[test]
    fn a_refused_sso_session_token_means_logging_in() {
        let message = "dispatch failure: other: an error occurred while loading credentials: an error \
            occurred while loading credentials: service error: UnauthorizedException: Session token \
            not found or invalid: UnauthorizedException: Session token not found or invalid";
        let err = classify(message, "prod", &db());
        assert_eq!(err.login_profile(), Some("prod"));
        // A role that may not read the secret is something else.
        let denied = classify(
            "service error: AccessDeniedException: not authorized to perform secretsmanager:GetSecretValue",
            "prod",
            &db(),
        );
        assert_eq!(denied.login_profile(), None);
    }

    #[test]
    fn sdk_errors_become_actionable() {
        let sso = classify(
            "dispatch failure: other: the credential provider was not enabled: SSO token for profile dev has expired",
            "dev",
            &db(),
        );
        assert_eq!(
            sso,
            AwsError::SsoLogin {
                profile: "dev".into()
            }
        );
        assert_eq!(
            sso.fix_command().as_deref(),
            Some("aws sso login --profile dev")
        );
        assert!(matches!(
            classify(
                "service error: ResourceNotFoundException: Secrets Manager can't find the specified secret.",
                "dev",
                &db()
            ),
            AwsError::NotFound { .. }
        ));
        // API Gateway and Cognito say it their own way.
        for message in [
            "service error: NotFoundException: Invalid API Key identifier specified",
            "service error: ResourceNotFoundException: User pool client abc does not exist.",
        ] {
            assert!(
                matches!(classify(message, "dev", &db()), AwsError::NotFound { .. }),
                "{message}"
            );
        }
        assert!(matches!(
            classify(
                "service error: AccessDeniedException: User is not authorized",
                "dev",
                &db()
            ),
            AwsError::AccessDenied { .. }
        ));
        assert!(matches!(
            classify(
                "failed to load credentials: no credentials in the property bag",
                "dev",
                &db()
            ),
            AwsError::NoCredentials { .. }
        ));
    }

    #[test]
    fn profiles_come_from_both_files() {
        let config = "
[default]
region = eu-central-1

[profile work]
sso_session = corp
sso_account_id = 123
region = eu-west-1

[sso-session corp]
sso_start_url = https://corp.awsapps.com/start

[profile ci]
role_arn = arn:aws:iam::1:role/ci
";
        let credentials = "
[default]
aws_access_key_id = AKIA

[legacy]
aws_access_key_id = AKIB
";
        let profiles = parse_profiles(config, credentials);
        let names: Vec<&str> = profiles.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, vec!["ci", "default", "legacy", "work"]);
        let work = profiles.iter().find(|p| p.name == "work").unwrap();
        assert!(work.sso);
        assert_eq!(work.region.as_deref(), Some("eu-west-1"));
    }
}
