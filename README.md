# Pocket ID App Launcher

A clean, simple, and aesthetically pleasing application launcher designed for families and friends. It integrates directly with your self-hosted **Pocket ID** instance to fetch applications and handle authentication.

![Dashboard Screenshot](./assets/screenshot.png)

## Features
- **OIDC Authentication:** Secured by your own Pocket ID instance.
- **Dynamic App List:** Automatically fetches applications you have access to via the Pocket ID API.
- **Light & Dark Mode:** Matches the official Pocket ID Zinc-style themes with a manual toggle.
- **Clean UI:** Responsive grid that automatically adjusts based on screen width.
- **Customizable:** Change titles and descriptions via environment variables.
- **Unraid Optimized:** Structured JSON logging designed for RAM-based log protection and persistent file storage.

---

## 🚀 Setup Instructions

### 1. Pocket ID Configuration

Before deploying the launcher, you need to configure two things in your Pocket ID administration panel:

> These instructions follow the **Pocket ID 3.x** UI. Pocket ID 2.x remains supported automatically (the launcher detects the older API), though menu names may differ.

#### A. Create an OIDC Client
1. Go to **Administration** > **Clients** > **Add Client** (called *OIDC Clients* in Pocket ID 2.x).
2. **Name:** `App Launcher` (or whatever you prefer).
3. **Callback URLs:** `https://launcher.yourdomain.com/callback` (Replace with your actual URL).
4. **Logout Callback URLs:** `https://launcher.yourdomain.com` (Optional, recommended for clean RP-initiated logout).
5. **Client ID & Secret:** Note these down; you'll need them for the environment variables.

> Pocket ID 3.x requires HTTPS for callback URLs (except `localhost`). If you are testing over plain HTTP on a non-localhost hostname, set `ALLOW_INSECURE_CALLBACK_URLS=true` in Pocket ID.

#### B. Grant API Access (Choose One)
The launcher needs to read the client list from Pocket ID's API. Pick **one** of these options:

**Option 1: User-Scoped OAuth (Recommended for Pocket ID 3.x)**
1. Enable **APIs** under **Administration** > **Configuration** > **Features**.
2. Go to **Administration** > **APIs** > **Pocket ID** > **Clients**.
3. Add the launcher client and grant **On behalf of people** > **My apps** (`account:apps`).
   - Users only see the apps they can access — disabled clients, group-restricted clients they can't use, and clients without a launch URL are hidden automatically.
   - *(Optional)* Enable **Skip Consent** on the launcher client so users aren't asked to approve access on first login.
4. Leave `POCKET_ID_API_KEY` **unset**. The launcher uses each signed-in user's delegated OAuth token and refreshes it automatically.

> Pocket ID 2.x does not support user-delegated OAuth for this endpoint — use Option 3 (API Key) instead.

**Option 2: OAuth Client Credentials — `As itself` (Deprecated on Pocket ID 3.x)**
1. Enable **APIs** under **Administration** > **Configuration** > **Features**.
2. Go to **Administration** > **APIs** > **Pocket ID** > **Clients**.
3. Add the launcher client with **As itself** access and grant **Clients: Read** (`clients:read`).
4. Leave `POCKET_ID_API_KEY` **unset**.

Existing setups keep working: if Pocket ID rejects `account:apps` during login, the launcher automatically falls back to this mode and logs a deprecation warning. You should migrate to Option 1 when convenient.

> This mode only works with Pocket ID 3.x's `/api/admin/clients` endpoint. Pocket ID 2.x requires an API key (Option 3).

**Option 3: API Key (Required for Pocket ID 2.x / Deprecated on Pocket ID 3.x)**
1. Enable **API keys** under **Administration** > **Configuration** > **Features** (if not already enabled).
2. Go to **My account** > **Developers** > **API keys** and create a new key with **Clients: Read** access (or configure `STATIC_API_KEY` in Pocket ID).
   - In Pocket ID 3.x, API keys must have an expiration date — remember to rotate the key before it expires.
3. Note this token down and set it as `POCKET_ID_API_KEY`.

On Pocket ID 3.x this mode is deprecated but still supported (the launcher logs a one-time deprecation warning). On Pocket ID 2.x it remains required.

### Discord Webhook Setup
1. Go to your Discord server **Server Settings > Integrations > Webhooks**.
2. Click **New Webhook** and copy the **Webhook URL**.
3. Paste the URL into the `DISCORD_WEBHOOK_URL` environment variable.
4. *(Optional)* Add a `DISCORD_USER_ID` to ping a specific user when tickets are submitted.

### 2. Environment Variables

| Variable | Requirement | Description | Example |
| :--- | :--- | :--- | :--- |
| `POCKET_ID_URL` | **Required** | The URL of your Pocket ID instance | `https://auth.example.com` |
| `POCKET_ID_API_KEY` | Optional on v3 (deprecated) / **Required** on v2 | The API Token from step 1B (Option 3). Omit on Pocket ID 3.x to use User-Scoped OAuth (Option 1) or Client Credentials (Option 2) | `pid_xxxx...` |
| `OIDC_CLIENT_ID` | **Required** | Client ID from step 1A | `...` |
| `OIDC_CLIENT_SECRET` | **Required** | Client Secret from step 1A | `...` |
| `AUTH_SECRET` | **Required** | Secret for signing session cookies and encrypting OAuth token cookies | `(Run: openssl rand -hex 32)` |
| `PUBLIC_APP_URL` | **Required** | The public URL of this launcher | `https://launcher.example.com` |
| `PUBLIC_LAUNCHER_TITLE` | Optional | Custom title shown in header | `Family Apps` |
| `PUBLIC_LAUNCHER_DESCRIPTION` | Optional | Custom welcome message | `Access our services below` |
| `CUSTOM_LOGO_DARK` | Optional | Logo for dark theme (URL or local path) | `/app/logo-dark.png` |
| `CUSTOM_LOGO_LIGHT` | Optional | Logo for light theme (URL or local path) | `/app/logo-light.png` |
| `UPTIME_KUMA_URL` | Optional | Public URL of your Uptime Kuma instance | `status.example.com` |
| `UPTIME_KUMA_SLUG` | Optional | The 'Slug' from Status Page settings | `default` |
| `DISCORD_WEBHOOK_URL` | Optional | Discord Webhook URL for support tickets | `https://discord.com/api/...` |
| `DISCORD_USER_ID` | Optional | Optional Discord User ID to ping on new tickets | `123456789012345678` |
| `LOG_LEVEL` | Optional | Logging verbosity (debug, info, warn, error) | `info` |
| `LOG_PATH` | Optional | Path for persistent JSON log file | `/app/logs/launcher.log` |


---

## 🐳 Docker Deployment

### Unraid Installation
1. Go to the **Docker** tab in Unraid.
2. Click **Add Container**.
3. **Name:** `pocket-id-launcher`
4. **Repository:** `ghcr.io/kc9wwh/app-launcher:latest`
5. **Network Type:** `Bridge`.
6. **Port 3000:** Map to your desired host port.
7. **Volume Mapping (Optional for persistence):**
    - **Container Path:** `/app/logs/`
    - **Host Path:** `/mnt/user/appdata/app-launcher/`
    - **Access Mode:** Read/Write
8. **Environment Variables:** Add the variables listed above. 

### Docker Compose
```yaml
services:
  app-launcher:
    image: ghcr.io/kc9wwh/app-launcher:latest
    container_name: app-launcher
    ports:
      - "3000:3000"
    environment:
      - POCKET_ID_URL=https://auth.example.com
      - POCKET_ID_API_KEY=pid_xxxx... # Optional on Pocket ID 3.x (deprecated; prefer user-scoped OAuth); required on 2.x
      - OIDC_CLIENT_ID=...
      - OIDC_CLIENT_SECRET=...
      - AUTH_SECRET=...
      - PUBLIC_APP_URL=https://launcher.example.com
      - CUSTOM_LOGO_DARK=/app/logo-dark.png # Optional: Theme specific logos
      - CUSTOM_LOGO_LIGHT=/app/logo-light.png
    volumes:
      - /path/to/logs:/app/logs
      - /path/to/logo-dark.png:/app/logo-dark.png:ro
      - /path/to/logo-light.png:/app/logo-light.png:ro
    restart: unless-stopped
```

### Cloudflare Tunnel
If using a Cloudflare Tunnel:
1. Point your public hostname (e.g., `launcher.example.com`) to the local IP and port of this container (e.g., `http://192.168.1.10:3000`).
2. Ensure your `PUBLIC_APP_URL` matches the Cloudflare hostname exactly.

### 3. Global Health Header (Optional)
To enable the health status pill in the header, integrate it with an Uptime Kuma Status Page.

#### Finding your Slug
1. Log in to your **Uptime Kuma** instance.
2. Navigate to **Status Pages** in the top menu.
3. Select your desired status page and click **Edit**.
4. The **Slug** is found in the 'Slug' field (e.g., `default` or `main`). This corresponds to the URL path: `your-kuma-url.com/status/slug`.

#### Security & Cloudflare Tunnels
If your Uptime Kuma instance is behind a Cloudflare Tunnel, the launcher requires client-side access to the Heartbeat API.
- **CORS Configuration**: You must handle CORS if the launcher and Uptime Kuma are on different domains. In Cloudflare, create a **Response Header Transform Rule** to add `Access-Control-Allow-Origin` for your launcher's domain.
- **WebSocket Enablement**: While the status pill uses the JSON Heartbeat API, ensure WebSockets are enabled in your Cloudflare Tunnel settings if you plan to use other Uptime Kuma features that depend on them.

#### Troubleshooting & Debugging
If the health pill is not appearing or showing 'Status Unknown':

1. **Check Server Logs**: Look at your Docker/container logs. Upon page load, the server logs its configuration status:
   - `kuma_integration_active`: Config is correctly detected and passed to the client.
   - `kuma_integration_inactive`: One or both environment variables are missing.
2. **Check Browser Console**: Open your browser's Developer Tools (`F12`) and check the **Console**:
   - Look for `Starting health status polling: [URL]`. Verify this URL is reachable from your browser.
   - Check for `Status fetch error`. This often indicates a **CORS** issue if the domains differ.
3. **Verify Slug**: Ensure your `UPTIME_KUMA_SLUG` matches the 'Slug' in Uptime Kuma, **not** the page title.

---

## 🛠️ Local Development

```bash
# Install dependencies
npm install

# Run in development mode
npm run dev
```

## 📝 License
MIT
