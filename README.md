# DreamLine AI: web app

React + TypeScript + Vite frontend for the DreamLine AI (Universal AI) backend.

| Screen | What it does | Backend endpoints |
| --- | --- | --- |
| Sign in / Sign up | Account access, client-side validation that mirrors the server rules | `POST /auth/login`, `/auth/register`, `GET /auth/me` |
| Chat | **Lands here after sign-in**: a live chat with the assistant already standing by (greeting, status pill, focused composer). Streaming replies, browser voice dictation, server-side content search, pinned/archived chats, rename/delete/export, persisted message edits/deletes, **+ menu** (images, camera inspection with on-device OCR, files, plans, project audit, create image, read a web page, web research, location), drag-and-drop and paste attachments | `/conversations*` (+ `/stream`), `/activities`, `/projects/audit`, `GET /research/status` |
| Plans | Board of plans by status; active plans become chat context | `/activities*` |
| Research | Server-listed deep research tasks (polled), single-page reader | `/research/tasks*`, `/research/extract` |
| Nearby | Share location once or enable browser foreground / optional native background tracking, inspect recent movement/history, area or opt-in precise address lookup, weather, 24h forecast, nearby hospitals and places | `/location/*` |
| Images | Prompt to image, session gallery | `POST /ai/images/generate` |
| Project audit | Upload a ZIP or file, download patched ZIP and report | `POST /projects/audit` |
| Settings | Tabs: Account, Appearance (theme, accent, text size, message spacing, reduce motion, hide sidebar), Chat (Enter-to-send, suggestions, model name and browser voice preferences), Data (reset, clear research list, undoable archive-all, permanent delete-all), About (API status) | `/health/ready`, `/conversations*` |

## Run it

```bash
npm install
npm run dev          # http://localhost:5173
```

Start the backend first (`npm run dev` in the backend folder, port 5000). The dev server proxies `/api` to
`http://localhost:5000`, so there is no CORS to configure. Use a different backend address with
`VITE_BACKEND_URL` (see `.env.example`).

```bash
npm run typecheck    # TypeScript only
npm run build        # type-checks, then builds to dist/
```

## Deploy

**Production target: Vercel frontend + Railway backend.**

Use Node.js 24 or newer for frontend installs and builds (Capacitor CLI requirement), and Node.js
20.19 or newer for the backend (Mongoose requirement).

1. Deploy the backend repository to Railway. `railway.json` configures `npm ci`, `npm start`,
   readiness checks at `/api/v1/health/ready`, and restart-on-failure. Add these Railway variables:
   `NODE_ENV=production`, `MONGODB_URI`, a generated `JWT_ACCESS_SECRET` (at least 32 random
   characters), `CLIENT_ORIGIN` (the exact Vercel production origin, without a trailing slash), and
   `TRUST_PROXY=1`. Add provider keys only for features you enable. Use Railway's HTTPS domain or
   a custom HTTPS domain. The backend requires a reachable MongoDB; Railway hosting does not
   provide a database or AI-provider credits for free.
2. Create a Vercel project with the frontend repository as its root directory. `vercel.json` builds
   the Vite app to `dist/`, rewrites app routes to `index.html`, serves hashed assets immutably, and
   prevents stale caching of the service worker. Set the Vercel build environment
   variable `VITE_API_BASE_URL` to
   `https://<your-railway-domain>.up.railway.app/api/v1`, then deploy. This value is embedded at
   build time; redeploy after changing it. Never put backend secrets in Vercel frontend variables.
3. After deployment, run `npm run smoke:deployment -- https://<vercel-domain>` from the frontend
   repository. It checks the root, a deep app route, the manifest, and service-worker cache headers.
4. Keep the PWA at the domain root on HTTPS. Its manifest, icons, and service worker are shipped
   from the frontend `public/` directory. The offline fallback is only the app shell; authenticated
   API features still require the Railway backend and a network connection. Browser permissions
   are controlled by the browser/operating system and can be revoked.

For Vercel preview deployments, add each approved preview origin to Railway's `CLIENT_ORIGIN` before
testing authenticated API calls. Do not use a permissive wildcard with credentialed requests.
The backend exposes the audit response headers required by the frontend.

**Optional same-origin/local Express build.** From the backend repository, install frontend
dependencies with `npm --prefix ../Dreamline-AI_Frontend ci`, then run `npm run build:frontend`.
That uses the `backend` Vite mode and writes to `public/react/`; Express serves it ahead of the
legacy interface. The standard frontend `npm run build` does not write into the backend repository.

**Capacitor Android/iOS builds.** Set
`VITE_NATIVE_API_BASE_URL=https://<your-railway-domain>.up.railway.app/api/v1` in the build
environment, then use `npm run native:android` to sync/open Android or `npm run native:ios` to
sync/open iOS. The Android command syncs only Android, so it can be used without the iOS
Swift Package Manager symlink requirements. Run iOS sync/build on macOS with Xcode; syncing both
platforms with `npm run native:sync` may fail on Windows when it cannot create Swift Package
Manager symlinks. Native location access requires separate OS permissions; Android background
tracking also needs notification permission. Background behavior is subject to OS battery policy
and is not guaranteed after force-quit. Native motion sensing is implemented for Android; iOS uses
browser sensor APIs when its WebView supports them.

## Structure

```
src/
  lib/        api.ts (fetch + envelope + errors), sse.ts (stream reader), types.ts, format.ts
  context/    Auth, Toast, Theme, Preferences (local UI settings), Chats (shared conversation list + dialogs), Location
  components/ AppShell (sidebar), Composer (+ menu), MessageView, Markdown (safe, copyable code blocks), PlanForm, AuditFlow, ui (Modal, Menu, Switch, ...)
  pages/      Login, Chat, Plans, Research, Nearby, Images, Audit, Settings
  styles/     global.css (design tokens, light/dark)
```

## Behaviour worth knowing

- **Sessions last 15 minutes.** The backend has no refresh tokens yet, so an expired token returns you to sign-in.
  The token is kept in `sessionStorage` (cleared when the tab closes).
- **Nothing is sent to DreamLine's backend without an explicit action.** Research and location can be enabled for one message or kept on until disabled. Persistent location stores only the per-account on/off preference in browser storage (never coordinates); browser tracking runs only while the tab is visible, while native background tracking depends on OS permissions and policy. A fresh fix is sent with each message while location sharing is enabled, or when a question explicitly needs location or movement context. Persistent web research searches each sent message, is limited to 20 requests per hour, and may consume the configured provider's quota or credits. Attachments / images / audits ask for confirmation first.
- **Voice dictation is opt-in.** Browser speech recognition may process audio remotely; DreamLine receives only the transcript. On-device recognition is available only in browsers that expose `processLocally` and report the selected language pack ready. It never silently falls back to browser/remote recognition. Review transcripts before sending unless automatic sending is explicitly enabled.
- **Voice conversations use the existing authenticated chat and tools.** Continuous turn-taking requires a supported, installed on-device speech pack, automatic sending, and spoken replies. The separate voice-wave control opens a call-style full-screen session with mute and end-chat controls; the mic control remains one-shot dictation. The call listens again after each reply until ended, and browser-service recognition may process audio remotely. Web research/location requests still use existing consent and permission flows. Voice commands come from a fixed action registry, and starting location tracking requires confirmation.
- **Reply playback uses browser speech synthesis**, with local language, voice, rate, pitch, volume, and optional automatic playback settings. Barge-in is an optional local Web Audio volume detector active only while speaking; it is best-effort, not a trained VAD model, and the selected recognition mode applies after an interruption is detected. No DreamLine audio upload is used. Wake-word detection, Whisper/faster-whisper, Piper/Kokoro, raw-audio upload, and native iOS/Android audio are not implemented or device-tested.
- **Camera inspection is opt-in.** Preview and English OCR run on the device; first use loads several megabytes of app-hosted OCR runtime/model assets. The OCR library caches language data locally; other assets follow browser caching policies. The captured image and derived OCR text are sent only with the user's normal attachment confirmation; OCR can be incomplete or incorrect.
- **Location history stays in memory.** Browser tracking is opt-in, pauses while the tab is hidden, and resumes when visible until stopped. The Capacitor app uses the native location plugin when OS permissions allow it; background updates can be restricted or stopped by the OS. History is bounded to the open app session and can be deleted. Coordinates are not written to browser storage or conversation history.
- **Motion sensing and AI telemetry are optional.** Starting continuous location tracking also attempts to start motion sensors where available; users can decline sensor permission and keep GPS tracking. Browser and iOS-WebView sensors pause while hidden and resume when visible; native accelerometer access is Android-only. Activity labels are rough estimates, not reliable walking/running/vehicle classification. GPS movement/speed evidence is attached only to messages that share a fresh location, while accelerometer-derived activity and compass data require the separate “Allow … to be sent” setting. Neither is streamed continuously to the AI. Raw acceleration is never sent; coordinates are not included in motion telemetry.
- **Native hardware support is limited to the integrations present in the Capacitor project.** On Android, the Capacitor geolocation plugin includes Google Play Services location support; iOS uses the platform location service. The operating system may combine GPS/GNSS, Wi-Fi, cellular, and other permitted signals, but the app cannot choose or verify which source produced a fix. Raw Wi-Fi scanning, BLE discovery, and platform activity-recognition APIs are not implemented. Background location is subject to Android/iOS permissions, notification requirements, battery policy, and force-quit behavior.
- **Research tasks are persisted by the server.** The browser caches task IDs for quick restoration, and the Research
  screen can also list tasks from the API across browsers.
- **Model output is untrusted.** Markdown is rendered without raw HTML, and images in replies or web pages are shown as links.
- **No usage dashboard.** The backend records AI usage but exposes no endpoint to read it, so none is shown.
- Chat history keeps attachment names only (backend behaviour), and generated images are not saved by the server.
- **Messages can be edited and deleted.** Editing changes the saved user message; it does not regenerate the assistant's later response. Deleting a saved message permanently removes it. Failed or stopped replies can be dismissed from the current view. Conversations can be renamed, pinned, archived/restored, exported (Markdown), or deleted. Archive-all can be undone immediately from Settings; permanent delete-all remains available separately.
- **The opening greeting is local.** It is shown at the top of a new chat but is never saved to the conversation.
- **UI preferences live in this browser** (`localStorage`, key `dreamline.prefs`): accent, text size, Enter-to-send, show model, reduce motion, sidebar state, and voice options.
- **Unsent chat drafts and the archive undo list are saved locally** per account/conversation in browser storage; Settings can clear these together with the cached research task list.
- "Don't ask again" on the file-send dialog lasts for the current tab only (`sessionStorage`).
- Shortcuts: `Ctrl/Cmd+K` search chats, `Enter` send (or `Ctrl/Cmd+Enter` if you turn Enter-to-send off), `Shift+Enter` new line, paste or drop images and files straight into the chat.
