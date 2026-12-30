// Transactional email delivery through Resend, with a console fallback for
// local development and tests without an API key.

const RESEND_ENDPOINT = "https://api.resend.com/emails";

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export async function sendEmail({ to, subject, text, html }, env) {
  const apiKey = env && env.RESEND_API_KEY;
  if (!apiKey) {
    console.log(
      `[boardle email dev] to=${to} subject=${JSON.stringify(subject)}\n${text}`
    );
    return { sent: false, dev: true };
  }

  const from =
    (env && env.RESEND_FROM) || "Boardle <no-reply@boardle.app>";
  let response;
  try {
    response = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject,
        text,
        html: html || `<p>${escapeHtml(text).replace(/\n/g, "<br>")}</p>`,
      }),
    });
  } catch (error) {
    throw new Error(
      `Email provider request failed: ${
        error && error.message ? error.message : String(error)
      }`
    );
  }

  if (!response.ok) {
    let detail = "";
    try {
      detail = await response.text();
    } catch {
      detail = "";
    }
    throw new Error(
      `Email provider returned HTTP ${response.status}${
        detail ? `: ${detail.slice(0, 200)}` : ""
      }`
    );
  }

  return { sent: true };
}

export function appUrl(env, url) {
  const configured = env && env.APP_URL;
  if (typeof configured === "string" && configured.length > 0) {
    return configured.replace(/\/+$/, "");
  }
  return url.origin;
}

export function sendVerificationEmail({ to, username, link }, env) {
  const greeting = username ? `Hi ${username},` : "Hi,";
  const text = `${greeting}

Verify your email address to finish creating your Boardle account:

${link}

This link expires in 24 hours. If you didn't create a Boardle account, you can ignore this email.

— Boardle`;
  return sendEmail(
    {
      to,
      subject: "Verify your Boardle email",
      text,
      html: `<p>${escapeHtml(greeting)}</p>
<p>Verify your email address to finish creating your Boardle account:</p>
<p><a href="${escapeHtml(link)}">Verify your email</a></p>
<p>This link expires in 24 hours. If you didn't create a Boardle account, you can ignore this email.</p>
<p>— Boardle</p>`,
    },
    env
  );
}

export function sendPasswordResetEmail({ to, username, link }, env) {
  const greeting = username ? `Hi ${username},` : "Hi,";
  const text = `${greeting}

We received a request to reset your Boardle password:

${link}

This link expires in 1 hour. If you didn't request a password reset, you can ignore this email.

— Boardle`;
  return sendEmail(
    {
      to,
      subject: "Reset your Boardle password",
      text,
      html: `<p>${escapeHtml(greeting)}</p>
<p>We received a request to reset your Boardle password:</p>
<p><a href="${escapeHtml(link)}">Reset your password</a></p>
<p>This link expires in 1 hour. If you didn't request a password reset, you can ignore this email.</p>
<p>— Boardle</p>`,
    },
    env
  );
}
