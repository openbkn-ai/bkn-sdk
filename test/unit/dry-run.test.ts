import { describe, expect, it, vi } from "vitest";
import { tlsFetch } from "../../src/api/tls.js";
import { resources } from "../../src/resources/resources.js";
import { DryRunSignal, enableDryRun, previewRequest } from "../../src/utils/dry-run.js";
import { Decimal, stringifyBigIntJSON } from "../../src/utils/json-bigint.js";

function preview(input: Parameters<typeof previewRequest>[0]) {
  enableDryRun();
  try {
    previewRequest(input);
  } catch (err) {
    if (err instanceof DryRunSignal) return err.request;
    throw err;
  }
  throw new Error("preview did not stop the request");
}

describe("--dry-run preview", () => {
  it("previews an API draft without sending it or printing configured header values", async () => {
    enableDryRun();
    const fetch = vi.fn();
    const client = resources({
      baseUrl: "https://example.test",
      token: "local-test-token",
      insecure: false,
      fetch,
    });
    const result = await client
      .preview({
        catalog_id: "c1",
        category: "api",
        api_effect_type: "read",
        api_definition: {
          request: {
            method: "GET",
            path: "/records",
            headers: {
              Authorization: "literal-authorization",
              "X-API-Key": "literal-api-key",
              "X-Client-Secret": "literal-client-secret",
              "X-Custom-Header": "{{ custom_header }}",
              Accept: "application/json",
            },
          },
          variables: { parameter: { value: "literal-private-variable", sensitive: true } },
        },
      })
      .catch((error: unknown) => error);

    expect(result).toBeInstanceOf(DryRunSignal);
    const request = (result as DryRunSignal).request;
    expect(request).toMatchObject({
      method: "POST",
      url: "https://example.test/api/vega-backend/v1/resources/preview",
      body: {
        api_definition: {
          request: {
            headers: {
              Authorization: "<redacted>",
              "X-API-Key": "<redacted>",
              "X-Client-Secret": "<redacted>",
              "X-Custom-Header": "<redacted>",
              Accept: "<redacted>",
            },
          },
          variables: { parameter: { value: "<redacted>", sensitive: true } },
        },
      },
    });
    expect(stringifyBigIntJSON(request)).not.toContain("literal-");
    expect(stringifyBigIntJSON(request)).not.toContain("{{ custom_header }}");
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["fixture-value", ["fixture-value"], 42, null])(
    "safely previews an API request with non-object headers: %j",
    (headers) => {
      const req = preview({
        method: "POST",
        url: "https://x/resources/preview",
        body: JSON.stringify({ api_definition: { request: { method: "GET", headers } } }),
      });
      expect(req.body).toEqual({
        api_definition: {
          request: { method: "GET", headers: headers === null ? null : "<redacted>" },
        },
      });
    },
  );

  it("hides API query parameter credentials without changing ordinary parameters", () => {
    const parameters = [
      { name: "api_key", value: "fixture-key", default_value: "fixture-default", required: true },
      { name: "X-API-KEY", default_value: "fixture-prefixed-key" },
      { name: "Access-Token", value: "fixture-token" },
      { name: "apiKey", value: "fixture-camel-key" },
      { name: "accessToken", default_value: "fixture-camel-token" },
      { name: "client_secret", value: "fixture-client-secret" },
      {
        name: "threshold",
        value: new Decimal("0.000000000000000001"),
        default_value: 9007199254740993n,
      },
      { name: "token_count", value: 12 },
    ];
    const req = preview({
      method: "POST",
      url: "https://x/resources/preview",
      body: stringifyBigIntJSON({ api_definition: { request: { method: "GET", parameters } } }),
    });

    expect(req.body).toEqual({
      api_definition: {
        request: {
          method: "GET",
          parameters: [
            { name: "api_key", value: "<redacted>", default_value: "<redacted>", required: true },
            { name: "X-API-KEY", default_value: "<redacted>" },
            { name: "Access-Token", value: "<redacted>" },
            { name: "apiKey", value: "<redacted>" },
            { name: "accessToken", default_value: "<redacted>" },
            { name: "client_secret", value: "<redacted>" },
            ...parameters.slice(6),
          ],
        },
      },
    });
    expect(stringifyBigIntJSON(req)).not.toContain("fixture-");
    expect(parameters[0]?.value).toBe("fixture-key");
  });

  it("preserves non-credential headers for the destination and Catalog requests", () => {
    const req = preview({
      method: "POST",
      url: "https://x/catalogs",
      headers: { authorization: "fixture-token", accept: "application/json" },
      body: {
        connector_config: {
          request: { headers: { Authorization: "fixture-auth", Accept: "application/json" } },
        },
      },
    });
    expect(req.headers).toEqual({ authorization: "<redacted>", accept: "application/json" });
    expect(req.body).toEqual({
      connector_config: {
        request: { headers: { Authorization: "<redacted>", Accept: "application/json" } },
      },
    });
  });

  it("keeps exact decimal and bigint literals while hiding Resource secrets", () => {
    const req = preview({
      method: "POST",
      url: "https://x/resources",
      body: '{"api_definition":{"variables":{"secret":{"value":"example-private","sensitive":true},"public":{"value":1234567890123456.78,"sensitive":false}}},"api_validation":{"filter_condition":{"value":9007199254740993}}}',
    });
    const wire = stringifyBigIntJSON(req);
    expect(wire).not.toContain("example-private");
    expect(wire).toContain("1234567890123456.78");
    expect(wire).toContain("9007199254740993");
    const body = req.body as { api_definition: { variables: { public: { value: unknown } } } };
    expect(body.api_definition.variables.public.value).toBeInstanceOf(Decimal);
  });
  it("redacts sensitive wrapper values independently of names without changing metadata or input", () => {
    const config = {
      options: { timeout_seconds: 30, max_response_mib: 10 },
      variables: {
        tenant: { value: "public" },
        disabled: { value: false, sensitive: false },
        count: { value: 0 },
        empty: { value: "" },
        nested: { value: { value: "business-data", sensitive: true, values: [false, null] } },
        arbitrary: { value: "private-option", sensitive: true },
        api_key: { value: "private-key" },
        token: { value: "private-token", sensitive: false },
      },
    };
    const req = preview({
      method: "POST",
      url: "https://x/catalogs",
      body: { connector_config: config },
    });
    expect(req.body).toEqual({
      connector_config: {
        options: config.options,
        variables: {
          tenant: { value: "public" },
          disabled: { value: false, sensitive: false },
          count: { value: 0 },
          empty: { value: "" },
          nested: config.variables.nested,
          arbitrary: { value: "<redacted>", sensitive: true },
          api_key: { value: "<redacted>" },
          token: { value: "<redacted>", sensitive: false },
        },
      },
    });
    expect(config.variables.arbitrary.value).toBe("private-option");
    expect(config.variables.token.value).toBe("private-token");
    expect(JSON.stringify(req)).not.toContain("private-");
  });

  it("keeps sensitive metadata when ordinary reads omit the value", () => {
    expect(
      preview({
        method: "PUT",
        url: "https://x/catalogs/id",
        body: {
          connector_config: { variables: { arbitrary: { sensitive: true } } },
        },
      }).body,
    ).toEqual({ connector_config: { variables: { arbitrary: { sensitive: true } } } });
  });

  it.each([
    { value: null },
    { value: null, sensitive: false },
    { value: null, sensitive: true },
    { value: undefined },
    { value: undefined, sensitive: false },
    { value: undefined, sensitive: true },
    {},
    { sensitive: false },
  ])("hides Catalog declarations without a non-null value %j", (spec) => {
    const req = preview({
      method: "POST",
      url: "https://x/catalogs",
      body: { connector_config: { variables: { tenant: spec } } },
    });
    expect(req.body).toEqual({ connector_config: { variables: { tenant: "<redacted>" } } });
  });

  it("preserves case-sensitive names and flags through parsed JSON previews", () => {
    const req = preview({
      method: "POST",
      url: "https://x/catalogs",
      body: JSON.stringify({
        connector_config: {
          variables: {
            Client_key2: { value: "private-option", sensitive: true },
            client_key2: { value: "public", sensitive: false },
          },
        },
      }),
    });
    expect(req.body).toEqual({
      connector_config: {
        variables: {
          Client_key2: { value: "<redacted>", sensitive: true },
          client_key2: { value: "public", sensitive: false },
        },
      },
    });
  });

  it.each(["_secret", "__paging", "1key"])(
    "hides wrappers with invalid variable names: %s",
    (name) => {
      const req = preview({
        method: "POST",
        url: "https://x/catalogs",
        body: {
          connector_config: {
            variables: { [name]: { value: "private-option" }, tenant: { value: "public" } },
          },
        },
      });
      expect(req.body).toEqual({
        connector_config: { variables: { [name]: "<redacted>", tenant: { value: "public" } } },
      });
    },
  );

  it.each([null, "false", "true", 0, 1, [], {}])(
    "fails closed for invalid sensitive flags %j",
    (sensitive) => {
      const req = preview({
        method: "POST",
        url: "https://x/catalogs",
        body: {
          connector_config: { variables: { arbitrary: { value: "private-option", sensitive } } },
        },
      });
      expect(req.body).toEqual({ connector_config: { variables: { arbitrary: "<redacted>" } } });
      expect(JSON.stringify(req)).not.toContain("private-option");
    },
  );

  it.each([
    "private-option",
    false,
    null,
    [],
    { value: "private-option", type: "string" },
    { value: "private-option", sensitive: true, extra: "private-extra" },
    { sensitive: false },
    { value: { nested: "private-option" }, sensitive: true },
    { value: 42, sensitive: true },
  ])("fails closed for malformed or bare Catalog variable values %j", (value) => {
    const req = preview({
      method: "POST",
      url: "https://x/catalogs",
      body: {
        connector_config: { variables: { arbitrary: value } },
      },
    });
    expect(req.body).toEqual({ connector_config: { variables: { arbitrary: "<redacted>" } } });
    expect(JSON.stringify(req)).not.toContain("private-");
  });

  it.each([null, false, ["private-option"], "private-option"])(
    "hides malformed Catalog variable maps %j",
    (variables) => {
      expect(
        preview({
          method: "POST",
          url: "https://x/catalogs",
          body: {
            connector_config: { variables },
          },
        }).body,
      ).toEqual({ connector_config: { variables: "<redacted>" } });
    },
  );

  it("protects Resource variable wrappers while leaving unrelated business objects independent", () => {
    const resourceVariables = {
      public: { value: { optional: null, values: [null, false] }, sensitive: false },
      private: { value: "private-resource-value", sensitive: true },
    };
    const businessVariables = {
      arbitrary: { value: "business-data", sensitive: true },
      optional: { value: null },
    };
    const req = preview({
      method: "POST",
      url: "https://x/catalogs",
      body: {
        connector_config: {
          variables: {
            arbitrary: { value: "private-variable", sensitive: true },
            tenant: { value: "public" },
          },
          options: { arbitrary: "database-option", password: "database-password" },
        },
        api_definition: { variables: resourceVariables },
        result: { variables: businessVariables },
      },
    });
    expect(req.body).toEqual({
      connector_config: {
        variables: {
          arbitrary: { value: "<redacted>", sensitive: true },
          tenant: { value: "public" },
        },
        options: { arbitrary: "database-option", password: "<redacted>" },
      },
      api_definition: {
        variables: {
          public: resourceVariables.public,
          private: { value: "<redacted>", sensitive: true },
        },
      },
      result: { variables: businessVariables },
    });
    expect(JSON.stringify(req)).not.toContain("private-resource-value");
    expect(resourceVariables.private.value).toBe("private-resource-value");
  });

  it("still redacts credential-shaped fields inside public wrapped JSON values", () => {
    const req = preview({
      method: "POST",
      url: "https://x/catalogs",
      body: {
        connector_config: {
          variables: {
            tenant: {
              value: {
                password: "private-password",
                items: [{ token: "private-token", enabled: false }],
              },
            },
          },
        },
      },
    });
    expect(req.body).toEqual({
      connector_config: {
        variables: {
          tenant: {
            value: { password: "<redacted>", items: [{ token: "<redacted>", enabled: false }] },
          },
        },
      },
    });
  });

  it("previews Catalog wrapper protection without sending a request", async () => {
    enableDryRun();
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("must not send"));
    try {
      await expect(
        tlsFetch(false, "https://x/catalogs", {
          method: "POST",
          body: JSON.stringify({
            connector_config: {
              variables: { arbitrary: { value: "private-option", sensitive: true } },
            },
          }),
        }),
      ).rejects.toMatchObject({
        name: "DryRunSignal",
        request: {
          body: {
            connector_config: {
              variables: { arbitrary: { value: "<redacted>", sensitive: true } },
            },
          },
        },
      });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });

  it("previews complete Vega primary keys with exact integers and redacted credentials", async () => {
    enableDryRun();
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("must not send"));
    try {
      const request = await tlsFetch(false, "https://x/api/vega-backend/v1/build-tasks", {
        method: "POST",
        headers: { authorization: "Bearer example-token" },
        body: '{"resource_id":"r-1","mode":"batch","execute_type":"keys","keys":[{"tenant_id":"north","__proto__":18446744073709551615,"password":"example-private"}]}',
      }).catch((error: unknown) => {
        if (!(error instanceof DryRunSignal)) throw error;
        return error.request;
      });
      const wire = stringifyBigIntJSON(request);
      expect(wire).toContain(
        '"keys":[{"tenant_id":"north","__proto__":18446744073709551615,"password":"<redacted>"}]',
      );
      expect(wire).toContain('"authorization":"<redacted>"');
      expect(wire).not.toContain("example-token");
      expect(wire).not.toContain("example-private");
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });

  it("redacts the header that identifies the caller", () => {
    const req = preview({
      method: "GET",
      url: "https://x/api/y",
      headers: { authorization: "Bearer ory_at_secret" },
    });
    expect(req.headers.authorization).toBe("<redacted>");
  });

  it("redacts a credential carried as a body field, not only as a header", () => {
    // `sandbox run --pass-token` puts one in `bkn_token`, and a preview is
    // something a caller pastes into a terminal, an issue, or a log.
    const req = preview({
      method: "POST",
      url: "https://x/api/y",
      body: JSON.stringify({
        code: "print(1)",
        bkn_token: "ory_at_secret",
        bkn_conversation_id: "conv-1",
      }),
    });
    const body = req.body as Record<string, unknown>;
    expect(body.bkn_token).toBe("<redacted>");
    expect(body.code).toBe("print(1)");
    expect(body.bkn_conversation_id).toBe("conv-1");
  });

  it("reaches a credential nested inside the body", () => {
    const req = preview({
      method: "POST",
      url: "https://x/api/y",
      body: { items: [{ name: "a", password: "hunter2" }] },
    });
    expect(req.body).toEqual({ items: [{ name: "a", password: "<redacted>" }] });
  });
  it("redacts Eval run and task credentials in a participant RPC preview", () => {
    const req = preview({
      method: "POST",
      url: "https://x/api/bkn-backend/v1/eval/mcp/",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "bkn_eval_submit_result",
          arguments: {
            run_id: "run-1",
            run_token: "private-eval-run-token",
            task_token: "private-eval-task-token",
            answer: "Business answer",
            structured_output: { leadtime_days: 14 },
          },
        },
      }),
    });
    expect(req.body).toMatchObject({
      params: {
        arguments: {
          run_token: "<redacted>",
          task_token: "<redacted>",
          answer: "Business answer",
        },
      },
    });
    expect(JSON.stringify(req)).not.toContain("private-eval");
  });

  it("redacts Eval OAuth credentials carried in management requests", () => {
    const base = "https://x/api/bkn-backend/v1/knowledge-networks/kn/evals";
    const oauth = { code: "mock-oauth-code", state: "mock-oauth-state" };
    const start = preview({
      method: "POST",
      url: `${base}/runs/multi`,
      body: { authorization: oauth },
    });
    const complete = preview({
      method: "POST",
      url: `${base}/run-plans/p/authorization/complete`,
      body: oauth,
    });
    expect(start.body).toEqual({ authorization: "<redacted>" });
    expect(complete.body).toEqual({ code: "<redacted>", state: "<redacted>" });
  });
});
