import { describe, expect, test } from "bun:test";
import {
  ClientEventSchema,
  DraftEventSchema,
  EVENT_TYPES,
  PostEventsRequestSchema,
  SCHEMA_VERSION,
  errorSignature,
  isCritical,
  issueFromBranch,
  issueRefsFromPrText,
  issueRefsFromText,
  normalizeRemoteUrl,
  payloadSchemas,
  redactSecrets,
  sanitizeText,
} from "./index.ts";

const base = {
  schema_version: SCHEMA_VERSION,
  id: "0b6f2c8e-2d1b-4c7a-9a43-1f1e2d3c4b5a",
  ts: "2026-12-12T01:00:00.000Z",
  session_id: "s1",
  project: "github.com/team/repo",
  issue: 42,
  provider: "claude-code" as const,
};

describe("event schema", () => {
  test("every type has a payload schema", () => {
    expect(EVENT_TYPES.length).toBe(Object.keys(payloadSchemas).length);
    expect(EVENT_TYPES).toContain("summary.published");
  });

  test("valid connector event parses", () => {
    const e = { ...base, type: "tool.failed", payload: { tool: "Bash", tool_use_id: "t1", error: "Exit code 1", error_signature: "bash:exit code <n>", detected_by: "hook" } };
    expect(ClientEventSchema.parse(e).type).toBe("tool.failed");
  });

  test("unknown payload fields are rejected (nothing leaks by accident)", () => {
    const e = { ...base, type: "tool.succeeded", payload: { tool: "Read", tool_use_id: "t1", tool_response: "file contents" } };
    expect(ClientEventSchema.safeParse(e).success).toBe(false);
  });

  test("unknown envelope fields are rejected – client cannot set identity, person, seq", () => {
    const e = { ...base, type: "session.ended", payload: { reason: "other" }, identity: "someone-else", seq: 1 };
    expect(ClientEventSchema.safeParse(e).success).toBe(false);
  });

  test("connector may not send relay/GitHub types", () => {
    const e = { ...base, type: "alert.threshold", payload: { rule: "same_error", count: 3, window_s: 600, target_session: "s1" } };
    expect(ClientEventSchema.safeParse(e).success).toBe(false);
    expect(DraftEventSchema.safeParse(e).success).toBe(true);
  });

  test("oversized error text is rejected", () => {
    const e = { ...base, type: "tool.failed", payload: { tool: "Bash", tool_use_id: "t1", error: "x".repeat(501), error_signature: "s", detected_by: "hook" } };
    expect(ClientEventSchema.safeParse(e).success).toBe(false);
  });

  test("batch request limits", () => {
    const e = { ...base, type: "session.ended", payload: { reason: "other" } };
    expect(PostEventsRequestSchema.safeParse({ events: [] }).success).toBe(false);
    expect(PostEventsRequestSchema.safeParse({ events: [e] }).success).toBe(true);
  });

  test("critical types", () => {
    expect(isCritical("alert.threshold")).toBe(true);
    expect(isCritical("tool.succeeded")).toBe(false);
  });
});

describe("redaction", () => {
  const cases: [string, string][] = [
    // fake secrets are split so the repo guard (scripts/guard.ts) does not see them as real ones
    ["token " + "ghp_" + "abcdefghijklmnopqrstuvwxyz0123456789 end", "ghp_"],
    ["key " + "sk-ant-" + "api03-abcdefghijklmnopqrstuv", "sk-ant"],
    ["AKIA" + "ABCDEFGHIJKLMNOP", "AKIA"],
    ["Authorization: Bearer abc.def.ghijklmnopqrstu", "abc.def"],
    ["https://user:hunter2@example.com/x", "hunter2"],
    ["DB_PASSWORD=hunter2 npm start", "hunter2"],
    ['api_key: "abc123"', "abc123"],
    ["-----BEGIN OPENSSH " + "PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----", "AAAA"],
  ];
  for (const [input, secret] of cases) {
    test(`redacts ${secret}`, () => {
      const out = redactSecrets(input);
      expect(out).not.toContain(secret);
      expect(out).toContain("[REDACTED]");
    });
  }

  test("keeps normal error text readable", () => {
    const msg = "Exit code 2\nls: cannot access './no-such-dir': No such file or directory";
    expect(redactSecrets(msg)).toBe(msg);
  });

  test("sanitizeText truncates", () => {
    expect(sanitizeText("a".repeat(50), 10)).toHaveLength(10);
  });
});

describe("error signature", () => {
  test("same problem in different paths/lines matches", () => {
    const a = errorSignature("Bash", "Exit code 2\nls: cannot access './a/b': No such file or directory");
    const b = errorSignature("Bash", "Exit code 2\nls: cannot access '/tmp/x/y': No such file or directory");
    expect(a).toBe(b);
  });
  test("different tools differ", () => {
    expect(errorSignature("Read", "File does not exist.")).not.toBe(errorSignature("Bash", "File does not exist."));
  });
  test("numbers normalized", () => {
    expect(errorSignature("Bash", "error TS2345 at line 12")).toBe(errorSignature("Bash", "error TS2345 at line 99"));
  });
});

describe("issue detection (E13)", () => {
  test("from text", () => {
    expect(issueRefsFromText("Context: issue #42 (see also #7, but not color #fff or C# or &#39;)")).toEqual([42, 7]);
    expect(issueRefsFromText("see https://github.com/o/r/issues/13 and issue 5")).toEqual([13, 5]);
    expect(issueRefsFromText("no refs here")).toEqual([]);
  });
  test("from branch", () => {
    expect(issueFromBranch("42-login-page")).toBe(42);
    expect(issueFromBranch("feature/17-x")).toBe(17);
    expect(issueFromBranch("issue-9")).toBe(9);
    expect(issueFromBranch("gh_12_fix")).toBe(12);
    expect(issueFromBranch("main")).toBeNull();
    expect(issueFromBranch("v2-release")).toBeNull();
  });
  test("known ambiguity: a branch that starts with a year is read as that issue number", () => {
    expect(issueFromBranch("2026-12-release")).toBe(2026);
  });
  test("from PR text, closing keywords first", () => {
    expect(issueRefsFromPrText("Refs #3. Closes #42")).toEqual([42, 3]);
  });
});

describe("normalizeRemoteUrl", () => {
  test("variants map to the same project", () => {
    const want = "github.com/team/repo";
    expect(normalizeRemoteUrl("git@github.com:Team/repo.git")).toBe(want);
    expect(normalizeRemoteUrl("https://github.com/team/repo.git")).toBe(want);
    expect(normalizeRemoteUrl("https://x-access-token:ghs_secret@github.com/team/repo")).toBe(want);
    expect(normalizeRemoteUrl("ssh://git@github.com/team/repo.git")).toBe(want);
  });
  test("rejects garbage", () => {
    expect(normalizeRemoteUrl("not a url")).toBeNull();
    expect(normalizeRemoteUrl("/local/path")).toBeNull();
  });
});
