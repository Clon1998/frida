import { describe, expect, it } from "vitest";
import { type AwsSource, newSource, shortId, sourceSummary } from "./awsSource";

describe("AWS source summaries", () => {
  it("shows the readable part of an ARN", () => {
    expect(shortId("arn:aws:secretsmanager:eu-west-1:111122223333:secret:shop/dev/db-AbCdEf")).toBe(
      "shop/dev/db-AbCdEf",
    );
    expect(shortId("arn:aws:cognito-idp:eu-west-1:111122223333:userpool/eu-west-1_AbC")).toBe(
      "eu-west-1_AbC",
    );
    expect(shortId("arn:aws:apigateway:us-east-1::/apikeys/a1b2c3")).toBe("a1b2c3");
    expect(shortId(" shop/dev/db ")).toBe("shop/dev/db");
  });

  it("names the field of a JSON secret, or says the whole secret is used", () => {
    const secret: AwsSource = {
      type: "aws-secrets-manager",
      secretId: "shop/dev/db",
      jsonKey: null,
      region: null,
      account: null,
    };
    expect(sourceSummary(secret)).toBe("shop/dev/db (whole secret)");
    expect(sourceSummary({ ...secret, jsonKey: "password" })).toBe("shop/dev/db › password");
    expect(
      sourceSummary({
        type: "cognito-client-secret",
        userPoolId: "arn:aws:cognito-idp:eu-west-1:1:userpool/eu-west-1_AbC",
        clientId: "app",
        region: null,
        account: null,
      }),
    ).toBe("app in eu-west-1_AbC");
  });

  it("keeps region and account when the kind changes", () => {
    const cognito: AwsSource = {
      type: "cognito-client-secret",
      userPoolId: "",
      clientId: "",
      region: "eu-west-1",
      account: "shared",
    };
    expect(newSource("api-gateway-key", cognito)).toEqual({
      type: "api-gateway-key",
      apiKeyId: "",
      region: "eu-west-1",
      account: "shared",
    });
  });
});
