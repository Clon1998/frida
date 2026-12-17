/**
 * The AWS secret sources (PLAN.md §9.1, M17, M26): their names, a new empty source and the
 * one-line summary the secrets table shows.
 */
import type { EnvVar } from "@/stores/envs";

export type AwsSource = NonNullable<EnvVar["source"]>;
export type AwsKind = AwsSource["type"];

export const KINDS: { value: AwsKind; label: string; hint: string }[] = [
  {
    value: "aws-secrets-manager",
    label: "Secrets Manager",
    hint: "A secret string, or one field of a JSON secret.",
  },
  {
    value: "cognito-client-secret",
    label: "Cognito client secret",
    hint: "The secret of a Cognito app client, e.g. for OAuth2 client credentials.",
  },
  {
    value: "api-gateway-key",
    label: "API Gateway key",
    hint: "The value of an API Gateway API key, e.g. for an x-api-key header.",
  },
];

/** The kinds' names, for the secrets table. */
export const AWS_KIND_LABEL: Record<AwsKind, string> = Object.fromEntries(
  KINDS.map((k) => [k.value, k.label]),
) as Record<AwsKind, string>;

/** An empty source of `kind`, keeping the region and account of `previous` when switching. */
export function newSource(kind: AwsKind, previous: AwsSource | null): AwsSource {
  const shared = { region: previous?.region ?? null, account: previous?.account ?? null };
  switch (kind) {
    case "aws-secrets-manager":
      return { type: kind, secretId: "", jsonKey: null, ...shared };
    case "cognito-client-secret":
      return { type: kind, userPoolId: "", clientId: "", ...shared };
    case "api-gateway-key":
      return { type: kind, apiKeyId: "", ...shared };
  }
}

/**
 * The readable part of an id that may be an ARN, for display only: `shop/dev/db` for
 * `arn:aws:secretsmanager:…:secret:shop/dev/db`, the pool id for a user pool ARN, the key id for
 * an API key ARN. Fetching uses the full value (Rust parses the ARN).
 */
export function shortId(id: string): string {
  const trimmed = id.trim();
  if (!trimmed.startsWith("arn:")) return trimmed;
  const resource = trimmed.split(":").slice(5).join(":");
  return resource.replace(/^(secret:|userpool\/|\/apikeys\/)/, "") || trimmed;
}

/** One line for the secrets table: what is read, e.g. `shop/dev/db › password`. */
export function sourceSummary(source: AwsSource): string {
  switch (source.type) {
    case "aws-secrets-manager":
      return source.jsonKey
        ? `${shortId(source.secretId) || "?"} › ${source.jsonKey}`
        : `${shortId(source.secretId) || "?"} (whole secret)`;
    case "cognito-client-secret":
      return `${source.clientId || "?"} in ${shortId(source.userPoolId) || "?"}`;
    case "api-gateway-key":
      return shortId(source.apiKeyId) || "?";
  }
}

/** The id (or ARN) as entered, for the summary's tooltip. */
export function sourceId(source: AwsSource): string {
  switch (source.type) {
    case "aws-secrets-manager":
      return source.secretId;
    case "cognito-client-secret":
      return `${source.userPoolId} / ${source.clientId}`;
    case "api-gateway-key":
      return source.apiKeyId;
  }
}
