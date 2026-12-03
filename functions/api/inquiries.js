const INQUIRY_PLANS = new Set([
  "Free 2-Minute Website Audit",
  "Essential Care ($129/mo)",
  "Standard Care ($249/mo)",
  "Priority Support ($449/mo)",
  "One-Time Cleanup ($199) / Ad-Hoc",
]);

const MAX_BODY_BYTES = 32 * 1024;
const TEST_SECRET = "1x0000000000000000000000000000000AA";
const UNAVAILABLE = "The form is temporarily unavailable. Please try again or email me directly.";
const RETRY_CHALLENGE = "The security check expired or failed. Please complete it and try again.";
const EMAIL_PATTERN = /^[^\s@,;<>"\\]+@[^\s@,;<>"\\.]+(?:\.[^\s@,;<>"\\.]+)+$/u;
const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function reply(status, body, headers = {}) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

async function readBody(request) {
  const reader = request.body?.getReader();
  if (!reader) return { status: 400 };

  const decoder = new TextDecoder();
  let length = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) {
        await reader.cancel();
        return { status: 413 };
      }
      text += decoder.decode(value, { stream: true });
    }
    return { data: JSON.parse(text + decoder.decode()) };
  } catch {
    return { status: 400 };
  } finally {
    reader.releaseLock();
  }
}

function isWebsite(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function validate(data) {
  if (!data || typeof data !== "object") return null;

  const limits = {
    submissionId: 36,
    firmName: 160,
    email: 254,
    firmUrl: 2048,
    planInterest: 80,
    message: 2000,
    turnstileToken: 2048,
  };
  const fields = {};
  for (const [name, maxLength] of Object.entries(limits)) {
    const value = data[name];
    if (typeof value !== "string" || value.length > maxLength) return null;
    fields[name] = value.trim();
    if (!fields[name] && name !== "message") return null;
  }

  if (
    !UUID_V4_PATTERN.test(fields.submissionId) ||
    /[\r\n]/.test(fields.firmName) ||
    !EMAIL_PATTERN.test(fields.email) ||
    !isWebsite(fields.firmUrl) ||
    !INQUIRY_PLANS.has(fields.planInterest)
  ) return null;

  return fields;
}

async function verifyTurnstile(token, secret, hostname, localTest) {
  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: new URLSearchParams({ secret, response: token }),
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) throw new Error("Turnstile request failed");

  const verification = await response.json();
  const errors = verification["error-codes"] ?? [];
  if (errors.some((error) => ["internal-error", "invalid-input-secret", "missing-input-secret"].includes(error))) {
    throw new Error("Turnstile unavailable");
  }
  return verification.success === true && (
    localTest || (verification.hostname === hostname && verification.action === "inquiry")
  );
}

async function notifyInbox(env, inquiry) {
  let resendId = null;
  try {
    if (!env.RESEND_API_KEY) throw new Error("Missing Resend API key");
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + env.RESEND_API_KEY,
        "Content-Type": "application/json",
        "Idempotency-Key": "inquiry/" + inquiry.submissionId,
      },
      body: JSON.stringify({
        from: "Legal Web Care <forms@" + env.SITE_DOMAIN + ">",
        to: ["hello@" + env.SITE_DOMAIN],
        reply_to: inquiry.email,
        subject: "Website care inquiry — " + inquiry.firmName,
        text: [
          "Name & firm: " + inquiry.firmName,
          "Reply email: " + inquiry.email,
          "Website: " + inquiry.firmUrl,
          "Interested in: " + inquiry.planInterest,
          "",
          "Notes: " + (inquiry.message || "None"),
        ].join("\n"),
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error("Resend request failed");

    const result = await response.json();
    if (typeof result.id !== "string" || !result.id) throw new Error("Missing Resend email ID");
    resendId = result.id;
  } catch {
    console.warn("Inquiry notification failed", inquiry.submissionId);
  }

  try {
    await env.DB.prepare(
      "UPDATE inquiries SET notification_status = ?, resend_id = ? WHERE id = ?",
    ).bind(resendId ? "accepted" : "failed", resendId, inquiry.submissionId).run();
  } catch {
    console.error("Unable to record inquiry notification status", inquiry.submissionId);
  }
}

export async function onRequest({ request, env, waitUntil }) {
  if (request.method !== "POST") {
    return reply(405, { error: "Method not allowed." }, { Allow: "POST" });
  }
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return reply(415, { error: "Please submit the inquiry from the website." });
  }

  const hostname = new URL(request.url).hostname;
  const localTest = ["localhost", "127.0.0.1"].includes(hostname) && env.TURNSTILE_SECRET_KEY === TEST_SECRET;
  if (!env.DB || !env.TURNSTILE_SECRET_KEY || !env.SITE_DOMAIN || (!localTest && (
    hostname !== env.SITE_DOMAIN || env.TURNSTILE_SECRET_KEY === TEST_SECRET
  ))) {
    return reply(503, { error: UNAVAILABLE });
  }

  const { status, data } = await readBody(request);
  if (status === 413) return reply(413, { error: "The request is too long." });

  const inquiry = validate(data);
  if (!inquiry) {
    return reply(400, { error: "Check your name, email address, website URL, and selected plan." });
  }

  try {
    if (!(await verifyTurnstile(inquiry.turnstileToken, env.TURNSTILE_SECRET_KEY, hostname, localTest))) {
      return reply(400, { error: RETRY_CHALLENGE });
    }
  } catch {
    console.warn("Inquiry security check unavailable");
    return reply(503, { error: UNAVAILABLE });
  }

  try {
    const result = await env.DB.prepare(
      "INSERT INTO inquiries (id, firm_name, email, firm_url, plan_interest, message) " +
      "VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING",
    ).bind(
      inquiry.submissionId, inquiry.firmName, inquiry.email,
      inquiry.firmUrl, inquiry.planInterest, inquiry.message,
    ).run();
    if (result.meta.changes === 0) {
      const saved = await env.DB.prepare(
        "SELECT id FROM inquiries WHERE id = ? AND firm_name = ? AND email = ? AND firm_url = ? " +
        "AND plan_interest = ? AND message = ?",
      ).bind(
        inquiry.submissionId, inquiry.firmName, inquiry.email,
        inquiry.firmUrl, inquiry.planInterest, inquiry.message,
      ).first();
      return saved
        ? reply(200, { ok: true })
        : reply(409, { error: "Reload the page and send your request again." });
    }
  } catch {
    console.error("Unable to save inquiry", inquiry.submissionId);
    return reply(503, { error: UNAVAILABLE });
  }

  waitUntil(notifyInbox(env, inquiry));
  return reply(201, { ok: true });
}
