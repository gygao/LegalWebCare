import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { onRequest } from "../functions/api/inquiries.js";

const schema = readFileSync(new URL("../migrations/0001_create_inquiries.sql", import.meta.url), "utf8");
const hostname = "legal-web-care.example";
const defaultInquiry = {
  submissionId: "6ca4085b-84ea-4287-b79f-562f6ad64a25",
  firmName: "Jane Smith — Example Law",
  email: "jane@example.com",
  firmUrl: "https://example.com",
  planInterest: "Free 2-Minute Website Audit",
  message: "Check the contact form.",
  turnstileToken: "example-turnstile-token",
};

function setup(t, { verify = { success: true, hostname, action: "inquiry" }, sendStatus = 200 } = {}) {
  const database = new DatabaseSync(":memory:");
  database.exec(schema);
  t.after(() => database.close());

  const db = {
    prepare(query) {
      const statement = database.prepare(query);
      return {
        bind(...values) {
          return {
            async run() {
              return { meta: { changes: statement.run(...values).changes } };
            },
            async first() {
              return statement.get(...values) ?? null;
            },
          };
        },
      };
    },
  };
  const emails = [];
  const verifyRequests = [];
  const background = [];

  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      verifyRequests.push(options.body);
      return Response.json(verify);
    }
    assert.equal(url, "https://api.resend.com/emails");
    assert.equal(database.prepare("SELECT notification_status FROM inquiries").get().notification_status, "pending");
    emails.push({ body: JSON.parse(options.body), key: options.headers["Idempotency-Key"] });
    return Response.json(sendStatus === 200 ? { id: "test-email-id" } : {}, { status: sendStatus });
  });

  function handle(inquiry = defaultInquiry, options = {}) {
    return onRequest({
      request: new Request("https://" + (options.host ?? hostname) + "/api/inquiries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(inquiry),
      }),
      env: {
        DB: db,
        SITE_DOMAIN: hostname,
        TURNSTILE_SECRET_KEY: "test-fixture-secret",
        RESEND_API_KEY: "test-fixture-api-key",
        ...options.env,
      },
      waitUntil(promise) { background.push(promise); },
    });
  }

  return {
    handle,
    emails,
    verifyRequests,
    background,
    records: () => database.prepare("SELECT * FROM inquiries").all(),
  };
}

test("stores the inquiry before notifying the Resend Inbox and uses the visitor as Reply-To", async (t) => {
  const context = setup(t);
  const response = await context.handle();
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { ok: true });
  await Promise.all(context.background);

  assert.equal(context.verifyRequests[0].get("response"), defaultInquiry.turnstileToken);
  assert.equal(context.records().length, 1);
  assert.equal(context.records()[0].email, defaultInquiry.email);
  assert.equal(context.records()[0].notification_status, "accepted");
  assert.equal(context.records()[0].resend_id, "test-email-id");
  assert.equal(context.emails.length, 1);
  assert.equal(context.emails[0].body.from, "Legal Web Care <forms@" + hostname + ">");
  assert.deepEqual(context.emails[0].body.to, ["hello@" + hostname]);
  assert.equal(context.emails[0].body.reply_to, defaultInquiry.email);
  assert.equal(context.emails[0].key, "inquiry/" + defaultInquiry.submissionId);
});

test("keeps the saved inquiry when Resend rejects a notification", async (t) => {
  t.mock.method(console, "warn", () => {});
  const context = setup(t, { sendStatus: 429 });
  const response = await context.handle();
  assert.equal(response.status, 201);
  await Promise.all(context.background);
  assert.equal(context.records()[0].message, defaultInquiry.message);
  assert.equal(context.records()[0].notification_status, "failed");
  assert.equal(context.records()[0].resend_id, null);
});

test("rejects invalid submissions and oversized bodies without contacting either provider", async (t) => {
  const context = setup(t);
  assert.equal((await context.handle({ ...defaultInquiry, email: "invalid" })).status, 400);
  assert.equal((await context.handle({ ...defaultInquiry, firmUrl: "ftp://example.com" })).status, 400);
  assert.equal((await context.handle({ ...defaultInquiry, planInterest: "invalid" })).status, 400);
  assert.equal((await context.handle({ ...defaultInquiry, message: "x".repeat(32768) })).status, 413);
  assert.equal(context.records().length, 0);
  assert.equal(context.verifyRequests.length, 0);
  assert.equal(context.emails.length, 0);
});

test("rejects invalid Turnstile tokens, hostnames, and actions", async (t) => {
  for (const verify of [
    { success: false },
    { success: true, hostname: "unrelated.example", action: "inquiry" },
    { success: true, hostname, action: "unrelated" },
  ]) {
    await t.test(JSON.stringify(verify), async (subtest) => {
      const context = setup(subtest, { verify });
      const response = await context.handle();
      assert.equal(response.status, 400);
      assert.match((await response.json()).error, /security check/);
      assert.equal(context.records().length, 0);
      assert.equal(context.emails.length, 0);
    });
  }
});

test("accepts a retry with identical content without resending and rejects conflicting content", async (t) => {
  const context = setup(t);
  assert.equal((await context.handle()).status, 201);
  assert.equal((await context.handle()).status, 200);
  assert.equal((await context.handle({ ...defaultInquiry, message: "different" })).status, 409);
  await Promise.all(context.background);
  assert.equal(context.records().length, 1);
  assert.equal(context.emails.length, 1);
});

test("the public app refuses local test credentials and requests to preview hostnames", async (t) => {
  const context = setup(t);
  assert.equal((await context.handle(defaultInquiry, { host: "some-project.pages.dev" })).status, 503);
  assert.equal((await context.handle(defaultInquiry, {
    env: { TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA" },
  })).status, 503);
  assert.equal(context.verifyRequests.length, 0);
});
