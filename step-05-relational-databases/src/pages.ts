import type { CompanyRole } from "./auth";

export interface CompanyChoice {
  id: string;
  name: string;
  role: CompanyRole;
  isActive: boolean;
}

export interface ConsentPageData {
  userEmail: string;
  userName: string;
  clientId: string;
  clientName: string;
  clientUri: string | null;
  scopes: string[];
  company: {
    id: string;
    name: string;
    role: CompanyRole;
  };
  hasMultipleCompanies: boolean;
  oauthQuery: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function layout(title: string, body: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — Stockroom MCP</title>
  <style>
    :root { color-scheme: light dark; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; padding: 24px; background: #0f172a0d; display: flex; min-height: 100vh; align-items: center; justify-content: center; box-sizing: border-box; }
    main { width: 100%; max-width: 440px; background: canvas; border: 1px solid #94a3b844; border-radius: 12px; padding: 24px; box-shadow: 0 8px 30px #00000012; }
    h1 { margin: 0 0 8px; font-size: 1.25rem; }
    p.sub { margin: 0 0 20px; opacity: 0.78; font-size: 0.92rem; line-height: 1.45; }
    .tabs { display: flex; gap: 8px; margin-bottom: 16px; }
    .tabs button { flex: 1; padding: 8px 12px; border-radius: 8px; border: 1px solid #94a3b855; background: transparent; cursor: pointer; font-weight: 600; }
    .tabs button[aria-selected="true"] { background: #2563eb; color: #fff; border-color: #2563eb; }
    label { display: block; font-size: 0.85rem; font-weight: 600; margin-bottom: 4px; }
    input[type="text"], input[type="email"], input[type="password"] { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 8px; border: 1px solid #94a3b866; margin-bottom: 12px; font-size: 0.95rem; }
    .btn { width: 100%; padding: 10px 14px; border-radius: 8px; border: 0; font-size: 0.95rem; font-weight: 600; cursor: pointer; }
    .btn-primary { background: #2563eb; color: #fff; }
    .btn-secondary { background: #94a3b826; color: inherit; }
    .row { display: flex; gap: 10px; margin-top: 16px; }
    .card { border: 1px solid #94a3b844; border-radius: 8px; padding: 12px; margin-bottom: 12px; }
    .badge { display: inline-block; font-size: 0.75rem; padding: 2px 8px; border-radius: 999px; background: #2563eb22; color: #2563eb; font-weight: 600; text-transform: uppercase; }
    ul { margin: 8px 0 0; padding-left: 18px; font-size: 0.9rem; }
    .error { color: #dc2626; font-size: 0.88rem; margin-top: 10px; min-height: 1.2em; }
    .choice { display: flex; align-items: center; justify-content: space-between; gap: 10px; border: 1px solid #94a3b844; border-radius: 8px; padding: 10px 12px; margin-bottom: 10px; cursor: pointer; }
    .meta { font-size: 0.85rem; opacity: 0.8; word-break: break-word; }
    a.link { color: #2563eb; font-size: 0.85rem; text-decoration: none; }
  </style>
</head>
<body>
  <main>${body}</main>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export function renderSignInPage(oauthQuery: string): Response {
  const safeQueryJson = JSON.stringify(oauthQuery);
  return layout(
    "Sign in",
    `<h1>Stockroom MCP</h1>
    <p class="sub">Sign in or create an account to connect your AI assistant to your company's Stockroom sales data.</p>
    <div class="tabs" role="tablist">
      <button type="button" id="tab-signin" aria-selected="true">Sign in</button>
      <button type="button" id="tab-signup" aria-selected="false">Create account</button>
    </div>
    <form id="auth-form">
      <div id="name-wrap" hidden>
        <label for="name">Full name</label>
        <input id="name" name="name" type="text" autocomplete="name" placeholder="Ayesha Khan" />
      </div>
      <label for="email">Work email</label>
      <input id="email" name="email" type="email" autocomplete="email" required placeholder="you@company.com" />
      <label for="password">Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" minlength="8" required />
      <button type="submit" class="btn btn-primary" id="submit-btn">Sign in</button>
      <div class="error" id="error" role="alert"></div>
    </form>
    <script>
      const oauthQuery = ${safeQueryJson};
      let mode = "signin";
      const tabSignin = document.getElementById("tab-signin");
      const tabSignup = document.getElementById("tab-signup");
      const nameWrap = document.getElementById("name-wrap");
      const nameInput = document.getElementById("name");
      const passwordInput = document.getElementById("password");
      const submitBtn = document.getElementById("submit-btn");
      const errorEl = document.getElementById("error");

      function setMode(next) {
        mode = next;
        const isSignup = next === "signup";
        tabSignin.setAttribute("aria-selected", String(!isSignup));
        tabSignup.setAttribute("aria-selected", String(isSignup));
        nameWrap.hidden = !isSignup;
        nameInput.required = isSignup;
        passwordInput.autocomplete = isSignup ? "new-password" : "current-password";
        submitBtn.textContent = isSignup ? "Create account & continue" : "Sign in";
        errorEl.textContent = "";
      }

      tabSignin.addEventListener("click", () => setMode("signin"));
      tabSignup.addEventListener("click", () => setMode("signup"));

      document.getElementById("auth-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        errorEl.textContent = "";
        submitBtn.disabled = true;
        try {
          const email = document.getElementById("email").value.trim();
          const password = passwordInput.value;
          const name = nameInput.value.trim();
          const endpoint = mode === "signup" ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email";
          const payload = mode === "signup" ? { name, email, password } : { email, password };
          if (oauthQuery) payload.oauth_query = oauthQuery;

          const res = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            credentials: "include",
            body: JSON.stringify(payload),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            errorEl.textContent = data.message || data.error_description || "Authentication failed.";
            return;
          }
          if (data.url) {
            window.location.href = data.url;
            return;
          }
          if (oauthQuery) {
            window.location.href = "/api/auth/oauth2/authorize?" + oauthQuery;
            return;
          }
          submitBtn.textContent = "Signed in";
        } catch {
          errorEl.textContent = "Network error while signing in.";
        } finally {
          submitBtn.disabled = false;
        }
      });
    </script>`,
  );
}

export function renderSelectCompanyPage(
  userEmail: string,
  companies: CompanyChoice[],
  oauthQuery: string,
): Response {
  const safeQueryJson = JSON.stringify(oauthQuery);
  const items = companies
    .map(
      (company, idx) => `<label class="choice">
        <span>
          <input type="radio" name="organizationId" value="${escapeHtml(company.id)}" ${company.isActive || idx === 0 ? "checked" : ""} />
          <strong>${escapeHtml(company.name)}</strong>
        </span>
        <span class="badge">${escapeHtml(company.role)}</span>
      </label>`,
    )
    .join("");

  return layout(
    "Select Company",
    `<h1>Choose a company</h1>
    <p class="sub">Signed in as <strong>${escapeHtml(userEmail)}</strong>. Pick the company workspace to scope this MCP connection to.</p>
    <form id="company-form">
      ${items}
      <button type="submit" class="btn btn-primary" id="continue-btn">Continue</button>
      <div class="error" id="error" role="alert"></div>
    </form>
    <script>
      const oauthQuery = ${safeQueryJson};
      const errorEl = document.getElementById("error");
      const btn = document.getElementById("continue-btn");
      document.getElementById("company-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        errorEl.textContent = "";
        btn.disabled = true;
        try {
          const selected = document.querySelector('input[name="organizationId"]:checked');
          if (!selected) {
            errorEl.textContent = "Select a company to continue.";
            return;
          }
          const setRes = await fetch("/api/auth/organization/set-active", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            credentials: "include",
            body: JSON.stringify({ organizationId: selected.value }),
          });
          if (!setRes.ok) {
            const err = await setRes.json().catch(() => ({}));
            errorEl.textContent = err.message || "Could not set active company.";
            return;
          }
          if (!oauthQuery) {
            btn.textContent = "Active company updated";
            return;
          }
          const contRes = await fetch("/api/auth/oauth2/continue", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            credentials: "include",
            body: JSON.stringify({ postLogin: true, oauth_query: oauthQuery }),
          });
          const data = await contRes.json().catch(() => ({}));
          if (!contRes.ok || !data.url) {
            errorEl.textContent = data.error_description || data.message || "Could not continue authorization.";
            return;
          }
          window.location.href = data.url;
        } catch {
          errorEl.textContent = "Network error while selecting company.";
        } finally {
          btn.disabled = false;
        }
      });
    </script>`,
  );
}

export function renderConsentPage(data: ConsentPageData): Response {
  const safeQueryJson = JSON.stringify(data.oauthQuery);
  const scopeList =
    data.scopes.length > 0
      ? data.scopes.map((s) => `<li><code>${escapeHtml(s)}</code></li>`).join("")
      : "<li>Access your Stockroom sales data</li>";

  const switchLink = data.hasMultipleCompanies
    ? ` <a class="link" href="/select-company?${escapeHtml(data.oauthQuery)}">Switch company</a>`
    : "";

  return layout(
    "Authorize Access",
    `<h1>Authorize ${escapeHtml(data.clientName)}</h1>
    <p class="sub">Signed in as <strong>${escapeHtml(data.userName || data.userEmail)}</strong> (${escapeHtml(data.userEmail)}).</p>
    <div class="card">
      <div><strong>Company:</strong> ${escapeHtml(data.company.name)} <span class="badge">${escapeHtml(data.company.role)}</span>${switchLink}</div>
      <div class="meta" style="margin-top:6px;">Client ID: <code>${escapeHtml(data.clientId)}</code></div>
      ${data.clientUri ? `<div class="meta">URL: ${escapeHtml(data.clientUri)}</div>` : ""}
    </div>
    <div class="card">
      <strong>Requested permissions</strong>
      <ul>${scopeList}</ul>
    </div>
    <div class="row">
      <button type="button" class="btn btn-secondary" id="deny-btn">Deny</button>
      <button type="button" class="btn btn-primary" id="allow-btn">Approve</button>
    </div>
    <div class="error" id="error" role="alert"></div>
    <script>
      const oauthQuery = ${safeQueryJson};
      const errorEl = document.getElementById("error");
      const allowBtn = document.getElementById("allow-btn");
      const denyBtn = document.getElementById("deny-btn");

      async function submitConsent(accept) {
        errorEl.textContent = "";
        allowBtn.disabled = true;
        denyBtn.disabled = true;
        try {
          const res = await fetch("/api/auth/oauth2/consent", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            credentials: "include",
            body: JSON.stringify({ accept, oauth_query: oauthQuery }),
          });
          const payload = await res.json().catch(() => ({}));
          if (!res.ok || !payload.url) {
            errorEl.textContent = payload.error_description || payload.message || "Failed to record consent.";
            return;
          }
          window.location.href = payload.url;
        } catch {
          errorEl.textContent = "Network error while submitting consent.";
        } finally {
          allowBtn.disabled = false;
          denyBtn.disabled = false;
        }
      }

      allowBtn.addEventListener("click", () => submitConsent(true));
      denyBtn.addEventListener("click", () => submitConsent(false));
    </script>`,
  );
}
