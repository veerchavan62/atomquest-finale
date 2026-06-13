## Link-https://atomquest-finale-lfsl.onrender.com/

# Relay — Self-Hosted Video Support Platform

A real-time video calling platform built for customer support teams, with all
media, signaling, chat, and recording handled by your own server — no
third-party video SDK (Twilio/Agora/Daily/etc.) involved.

## Architecture overview

```
 Agent Browser                 Node.js Server                Customer Browser
 ┌──────────────┐   WebSocket  ┌────────────────────┐  WebSocket  ┌──────────────┐
 │  call.html    │◄────────────►  Socket.IO signaling │◄────────────►  call.html    │
 │  RTCPeerConn  │              │                      │              │  RTCPeerConn  │
 │  (1 PC to     │   WebRTC/    │  SFU (werift)        │   WebRTC/    │  (1 PC to     │
 │   server)     │◄── SRTP ────►│  - Agent PC          │◄── SRTP ────►│   server)     │
 └──────────────┘              │  - Customer PC       │              └──────────────┘
                                │  - relays tracks      │
                                │                      │
                                │  Recorder (ffmpeg)   │
                                │  JSON session store  │
                                │  REST API + chat     │
                                └──────────────────────┘
                                          ▲
                                          │ HTTP
                                ┌──────────────────┐
                                │  admin.html       │
                                │  ops dashboard     │
                                └──────────────────┘
```

### Why an SFU (Selective Forwarding Unit)?

Each browser opens **one** `RTCPeerConnection` — to the server, never to the
other participant. The server (using [`werift`](https://github.com/shinyoshiaki/werift-webrtc),
a pure JavaScript/WASM WebRTC implementation with no native build
dependencies) receives each participant's audio/video tracks and re-forwards
("relays") them to the other participant's connection. This satisfies the
"media must route through a server, no direct peer-to-peer" requirement,
keeps all media on infrastructure you control, and is the same architectural
pattern production SFUs (mediasoup, Janus, LiveKit) use — just implemented
at a scale appropriate for 1:1 support calls.

### Why werift instead of mediasoup/wrtc?

`mediasoup` and `wrtc` require native compilation (node-gyp, C++ toolchains).
`werift` is pure JS/WASM, so the whole stack runs with just `npm install` —
no build tools, no native binaries. For a production deployment handling many
concurrent sessions, swapping the SFU layer (`server/sfu.js`) for mediasoup
would give better CPU efficiency; the signaling protocol and frontend would
not need to change.

## Technology stack

- **Backend:** Node.js, Express, Socket.IO (signaling), werift (SFU/WebRTC)
- **Frontend:** Vanilla HTML/CSS/JS — no build step, runs in any modern browser
- **Persistence:** JSON file store (`data/db.json`) — sessions, chat, events,
  file metadata. Swappable for Postgres/Mongo in production (see `server/db.js`,
  which exposes a small clean interface).
- **Recording:** Server-side RTP capture → IVF (VP8) → muxed to `.webm` via
  ffmpeg when recording stops.
- **File sharing:** `multer` disk storage, served statically.

## Features implemented

### Must-have
- ✅ Agent creates a session and gets a shareable invite link with a one-time token
- ✅ Both parties join from a browser, no installation
- ✅ Server tracks live participants per session
- ✅ Either participant can end the call; all connections close cleanly
- ✅ Session history (joins, leaves, durations) persisted and queryable via
  `/api/sessions/:id` and the admin dashboard
- ✅ Real-time audio/video, relayed through the server (SFU)
- ✅ Mute audio / turn off video at any time, with the other side notified
- ✅ In-call chat, persisted, retrievable after the call ends
- ✅ Role enforcement: customer cannot create/end sessions or start recordings;
  joining requires the invite token

### Good-to-have
- ✅ **Call recording** — agent can start/stop; status (`recording` /
  `processing` / `ready`) is broadcast live; finished recording downloadable
  from the call UI and admin dashboard
- ✅ **File sharing in chat** — images/PDFs/docs up to 25MB, stored on disk,
  linked in the session's chat history
- ✅ **Reconnect handling** — a 25-second grace window holds a participant's
  slot if they disconnect; reconnecting within the window re-enters silently
  (no "peer left" notification to the other side)
- ✅ **Admin dashboard** — live sessions with participant counts and
  recording status, full session history with event logs and chat transcripts,
  and a button to end any active session
- ✅ **Observability** — `/metrics` endpoint in Prometheus text format
  (active sessions, connected participants, total sessions, active
  recordings, signaling error count)

## Running it

```bash
npm install
node server/index.js
```

:

- **Agent flow:** enter your name → "Create session" → "Join as agent". Copy
  the generated invite link and send it to the customer.
- **Customer flow:** open the invite link, enter your name when prompted.
- **Admin dashboard:** `(https://atomquest-finale-lfsl.onrender.com/admin.html)`

No environment variables or external services are required. `PORT` can be
set to change the listening port (default `3000`).

## API summary

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/sessions` | Create a session, returns invite link/token |
| GET | `/api/sessions/:id/validate?token=` | Validate an invite before joining |
| GET | `/api/sessions/:id` | Session detail: events, chat, files |
| GET | `/api/sessions` | List all sessions (admin) |
| POST | `/api/sessions/:id/end` | Force-end a session (admin) |
| POST | `/api/sessions/:id/files` | Upload a chat file |
| GET | `/api/sessions/:id/recording` | Recording status / download URL |
| GET | `/metrics` | Prometheus-format metrics |

Socket.IO events: `join-session`, `answer`, `renegotiate-answer`,
`ice-candidate`, `media-state`, `chat-message`, `chat-file`,
`recording-start`, `recording-stop`, `end-session`.

## Known limitations

- **Recording is video-only and best-effort.** Audio capture/muxing is
  stubbed; the IVF→webm path is verified for video tracks. For a judged demo,
  treat the recording feature as a proof of concept of the pipeline
  (start/stop/status/download all work end-to-end).
- **Redundant track-forwarding renegotiations** can occur in some join
  orderings — extra (empty/duplicate) m-lines may appear on the agent's
  connection. This does not break call functionality but should be
  hardened (deduplicate by `(remoteSocketId, kind)` more strictly,
  ideally with a single bundled renegotiation per room change) before
  scaling to more concurrent sessions.
- **Single-process, in-memory + JSON-file state.** Fine for a demo or small
  deployment; horizontal scaling would need a shared session store (Redis)
  and an SFU that supports multi-process routing (e.g. mediasoup workers).
- **TURN server not configured.** Only STUN (`stun.l.google.com`) is used.
  Behind restrictive NATs/firewalls, add a TURN server to `call.js`'s
  `iceServers` config.
- **No authentication for the admin dashboard.** In production, put it
  behind auth/VPN.

## Repository layout

```
server/
  index.js     – Express app, REST API, Socket.IO signaling, session lifecycle
  sfu.js       – SFU room/participant management (werift)
  recorder.js  – RTP capture → IVF → ffmpeg mux to webm
  db.js        – JSON-file persistence layer
public/
  index.html   – agent: create session / get invite link
  call.html    – call UI (video grid, controls, chat)
  admin.html   – ops dashboard
  css/style.css
  js/call.js   – WebRTC client + chat + controls
  js/admin.js  – admin dashboard client
data/          – JSON session store (created at runtime)
recordings/    – finished recordings
uploads/       – chat file attachments
test/harness.js – automated end-to-end test (two werift clients simulate
                   agent + customer: join, media relay, chat, recording)
```
