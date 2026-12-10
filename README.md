# DreamLine AI: web app

React + TypeScript + Vite frontend for the DreamLine AI (Universal AI) backend.

| Screen | What it does | Backend endpoints |
| --- | --- | --- |
| Sign in / Sign up | Account access, client-side validation that mirrors the server rules | `POST /auth/login`, `/auth/register`, `GET /auth/me` |
| Chat | **Lands here after sign-in**: a live chat with the assistant already standing by (greeting, status pill, focused composer). Streaming replies, browser voice dictation, server-side content search, pinned/archived chats, rename/delete/export, persisted message edits/deletes, **+ menu** (images, files, plans, project audit, create image, read a web page, web research, location), drag-and-drop and paste attachments | `/conversations*` (+ `/stream`), `/activities`, `/projects/audit`, `GET /research/status` |
| Plans | Board of plans by status; active plans become chat context | `/activities*` |
| Research | Server-listed deep research tasks (polled), single-page reader | `/research/tasks*`, `/research/extract` |
| Nearby | Share location once or enable visible-tab tracking, inspect recent movement/history, area or opt-in precise address lookup, weather, 24h forecast, nearby hospitals and places | `/location/*` |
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

**Same origin as the backend (simplest).** From the backend project, install frontend dependencies
once with `npm --prefix ../Dreamline-AI_Frontend ci`, then run `npm run build:frontend`.
Vite writes the build into the backend's `public/react/` directory, which Express serves at `/`
before the legacy static files. The legacy HTML interface remains as a fallback until the React
build exists. Routing uses hash URLs (`#/chat`), so refreshes work without an Express SPA fallback.

**Separate origin (Netlify, Vercel, etc.).** Set `VITE_API_BASE_URL=https://api.example.com/api/v1` before building,
and add the site's origin to the backend's `CLIENT_ORIGIN`. Also add `exposedHeaders` to the backend's `cors()` call
(`["X-Project-Files-Reviewed", "X-Project-Files-Changed", "X-Project-Findings", "X-Project-Files-Skipped"]`),
otherwise the audit result counters show "n/a" (the ZIP download still works).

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
- **Nothing is sent to DreamLine's backend without an explicit action.** Research and location can be enabled for one message or kept on until disabled. Persistent location stores only the per-account on/off preference in browser storage (never coordinates), tracks only while the app tab is visible, and sends the latest fix with each chat message while enabled. Persistent web research searches each sent message, is limited to 20 requests per hour, and may consume the configured provider's quota or credits. Attachments / images / audits ask for confirmation first.
- **Voice dictation is opt-in.** Browser speech recognition may process audio remotely; DreamLine receives only the transcript. On-device recognition is available only in browsers that expose `processLocally` and report the selected language pack ready. It never silently falls back to browser/remote recognition. Review transcripts before sending unless automatic sending is explicitly enabled.
- **Voice conversations use the existing authenticated chat and tools.** Optional automatic turn-taking requires on-device recognition; web research/location requests still use existing consent and permission flows. Voice commands come from a fixed action registry, and starting location tracking requires confirmation.
- **Reply playback uses browser speech synthesis**, with local language, voice, rate, pitch, volume, and optional automatic playback settings. Barge-in is an optional local Web Audio volume detector active only while speaking; it is best-effort, not a trained VAD model, and the selected recognition mode applies after an interruption is detected. No DreamLine audio upload is used. Wake-word detection, Whisper/faster-whisper, Piper/Kokoro, raw-audio upload, and native iOS/Android audio are not implemented or device-tested.
- **Location history stays in memory.** Tracking is opt-in, pauses when the tab is hidden and resumes on return until stopped, keeps a bounded history only for the open tab, and offers deletion controls. Coordinates are never written to browser storage or retained by the application server.
- **Motion sensing is an optional browser-only hint.** It starts after an explicit user action, pauses when the tab is hidden, and reports only whether meaningful device acceleration was observed. Raw sensor values are not stored or sent, and this is not reliable walking/running/vehicle classification.
- **Native hardware integrations are not present.** This React/Vite website has no Android or iOS application, fused/Core Location adapter, background location service, Wi-Fi scanning, BLE discovery, or native motion/activity APIs. Browser geolocation may use OS location services (including GPS, Wi-Fi, or cellular inputs), but the app cannot inspect or choose those inputs. Web Bluetooth and background hardware access are not implemented; do not treat this website as providing them.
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
