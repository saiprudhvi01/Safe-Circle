import crypto from 'node:crypto';
import { Router } from 'express';
import { config } from '../config.js';
import {
  getEffectiveGmailRefreshToken,
  setRuntimeGmailRefreshToken,
} from '../services/notificationService.js';

function parseEmailSenderSafe(rawFrom: string): string {
  const m = rawFrom.trim().match(/<([^<>]+@[^<>]+)>/);
  return (m ? m[1] : rawFrom).trim();
}

export const gmailAuthRouter = Router();

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function createSignedState(): string {
  const exp = Date.now() + 10 * 60 * 1000;
  const nonce = crypto.randomBytes(12).toString('hex');
  const payload = `${exp}.${nonce}`;
  const sig = crypto.createHmac('sha256', config.signedUrlSecret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySignedState(state: string): boolean {
  const parts = state.split('.');
  if (parts.length !== 3) return false;
  const [expStr, nonce, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Date.now() || !nonce || !sig) return false;
  const payload = `${expStr}.${nonce}`;
  const expected = crypto.createHmac('sha256', config.signedUrlSecret).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

function resolveRedirectUri(req: { protocol: string; get(name: string): string | undefined }): string {
  if (process.env.GMAIL_REDIRECT_URI) return process.env.GMAIL_REDIRECT_URI.trim();
  if (process.env.RENDER_EXTERNAL_URL) {
    return `${process.env.RENDER_EXTERNAL_URL.replace(/\/$/, '')}/api/auth/gmail/callback`;
  }
  const host = req.get('x-forwarded-host') || req.get('host') || `localhost:${config.port}`;
  const proto = req.get('x-forwarded-proto') || req.protocol || 'http';
  return `${proto}://${host}/api/auth/gmail/callback`;
}

function renderPage(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)} — SafeCircle AI</title>
  <style>
    body { margin:0; font-family:system-ui,-apple-system,sans-serif; background:#070b14; color:#e2e8f0; display:flex; align-items:center; justify-content:center; min-height:100vh; padding:24px; }
    .card { max-width:560px; width:100%; background:#0f172a; border:1px solid rgba(148,163,184,.2); border-radius:18px; padding:28px; box-shadow:0 20px 60px rgba(0,0,0,.45); }
    h1 { margin:0 0 10px; font-size:22px; color:#fff; }
    p { line-height:1.55; color:#94a3b8; font-size:14px; }
    code, textarea { font-family:ui-monospace,SFMono-Regular,Consolas,monospace; background:#020617; border:1px solid #334155; color:#7dd3fc; border-radius:10px; }
    textarea { width:100%; min-height:92px; padding:12px; box-sizing:border-box; font-size:12px; resize:vertical; margin:10px 0; }
    button { background:#f43f5e; color:#fff; border:none; border-radius:10px; padding:10px 18px; font-weight:700; cursor:pointer; }
    .ok { color:#34d399; font-weight:700; }
    .err { color:#fb7185; font-weight:700; }
  </style>
</head>
<body><div class="card">${bodyHtml}</div></body>
</html>`;
}

/**
 * Step 1: One-time Google OAuth2 authorization link.
 * Locked automatically (403) once GMAIL_REFRESH_TOKEN is permanently set in environment variables.
 */
gmailAuthRouter.get('/start', (req, res) => {
  if (config.notifications.gmail.refreshToken) {
    res
      .status(403)
      .type('html')
      .send(
        renderPage(
          'Gmail Already Connected',
          `<h1 class="ok">Gmail API Already Configured</h1>
           <p><code>GMAIL_REFRESH_TOKEN</code> is already set in your server environment. To re-authorize with a different account, remove <code>GMAIL_REFRESH_TOKEN</code> in Render Environment first.</p>`
        )
      );
    return;
  }

  const { clientId, clientSecret } = config.notifications.gmail;
  if (!clientId || !clientSecret) {
    res
      .status(400)
      .type('html')
      .send(
        renderPage(
          'Missing Credentials',
          `<h1 class="err">Missing Google OAuth Credentials</h1>
           <p>Add <code>GMAIL_CLIENT_ID</code> and <code>GMAIL_CLIENT_SECRET</code> in Render → Environment first, save changes, and revisit this URL.</p>`
        )
      );
    return;
  }

  const redirectUri = resolveRedirectUri(req);
  const state = createSignedState();
  const loginHint = parseEmailSenderSafe(config.notifications.gmail.senderEmail);
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'https://www.googleapis.com/auth/gmail.send',
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    login_hint: loginHint,
    state,
  });

  res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
});

/**
 * Step 2: OAuth2 callback. Validates HMAC-signed state, exchanges code for refresh_token,
 * activates Gmail sending immediately in memory, and displays GMAIL_REFRESH_TOKEN for Render env.
 */
gmailAuthRouter.get('/callback', async (req, res) => {
  const error = typeof req.query.error === 'string' ? req.query.error : '';
  if (error) {
    res
      .status(400)
      .type('html')
      .send(renderPage('Authorization Cancelled', `<h1 class="err">Google Authorization Error</h1><p>${escapeHtml(error)}</p>`));
    return;
  }

  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';

  if (!code || !state || !verifySignedState(state)) {
    res
      .status(403)
      .type('html')
      .send(
        renderPage(
          'Invalid State',
          `<h1 class="err">Invalid or Expired Authorization State</h1><p>Please restart from <code>/api/auth/gmail/start</code>.</p>`
        )
      );
    return;
  }

  if (config.notifications.gmail.refreshToken) {
    res
      .status(403)
      .type('html')
      .send(
        renderPage(
          'Already Configured',
          `<h1 class="ok">Already Configured</h1><p><code>GMAIL_REFRESH_TOKEN</code> is already locked in environment variables.</p>`
        )
      );
    return;
  }

  const { clientId, clientSecret } = config.notifications.gmail;
  const redirectUri = resolveRedirectUri(req);

  try {
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }).toString(),
    });
    const json = (await tokenRes.json().catch(() => ({}))) as {
      refresh_token?: string;
      error?: string;
      error_description?: string;
    };

    if (!tokenRes.ok || !json.refresh_token) {
      const detail = json.error_description || json.error || `HTTP ${tokenRes.status}`;
      res
        .status(400)
        .type('html')
        .send(
          renderPage(
            'Token Exchange Failed',
            `<h1 class="err">Could Not Obtain Refresh Token</h1>
             <p>${escapeHtml(detail)}</p>
             <p>Make sure the exact Redirect URI below is added in Google Cloud Console → Credentials → OAuth 2.0 Client ID → Authorized redirect URIs:</p>
             <p><code>${escapeHtml(redirectUri)}</code></p>`
          )
        );
      return;
    }

    setRuntimeGmailRefreshToken(json.refresh_token);
    const active = Boolean(getEffectiveGmailRefreshToken());

    res
      .status(200)
      .type('html')
      .send(
        renderPage(
          'Gmail Connected',
          `<h1 class="ok">Gmail API Connected${active ? ' & Active!' : ''}</h1>
           <p>Email alerts are now active immediately over HTTPS port 443.</p>
           <p><strong>Important (survive Render restarts):</strong> Copy this value and add it as <code>GMAIL_REFRESH_TOKEN</code> in <strong>Render Dashboard → Environment</strong>, then click <strong>Save Changes</strong>:</p>
           <textarea id="rt" readonly>${escapeHtml(json.refresh_token)}</textarea>
           <button onclick="navigator.clipboard.writeText(document.getElementById('rt').value);this.textContent='Copied!';">Copy GMAIL_REFRESH_TOKEN</button>
           <p style="margin-top:16px;font-size:12px">Do not share this token publicly. After saving it in Render, <code>/api/auth/gmail/start</code> locks itself automatically.</p>`
        )
      );
  } catch (err) {
    res
      .status(500)
      .type('html')
      .send(
        renderPage(
          'Connection Error',
          `<h1 class="err">Token Exchange Error</h1><p>${escapeHtml((err as Error).message)}</p>`
        )
      );
  }
});
