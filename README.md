# Realtime Chat Translation (Current Technical State)

This repository currently implements a **2-user real-time voice translation prototype** with:

- Room creation/join via shareable link
- Language selection (`dutch`, `turkish`) before joining
- Browser microphone capture and streaming to backend
- Backend-managed directional OpenAI Realtime translation pipelines:
  - User A → User B (translated into B language)
  - User B → User A (translated into A language)
- Browser playback of translated PCM audio chunks

No external translation HTTP service is used.

---

## Architecture Overview

### Frontend
- Angular app in [ui/](/Users/haldunatar/Desktop/projects/realtime-chat/ui)
- Main logic in [app.ts](/Users/haldunatar/Desktop/projects/realtime-chat/ui/src/app/app.ts)
- UI in [app.html](/Users/haldunatar/Desktop/projects/realtime-chat/ui/src/app/app.html)

### Backend
- NestJS app in [src/](/Users/haldunatar/Desktop/projects/realtime-chat/src)
- Conversation + OpenAI realtime routing currently lives in [main.ts](/Users/haldunatar/Desktop/projects/realtime-chat/src/main.ts)
- Room lifecycle/state in [rooms.service.ts](/Users/haldunatar/Desktop/projects/realtime-chat/src/rooms/rooms.service.ts)
- Room REST + SSE endpoints in [rooms.controller.ts](/Users/haldunatar/Desktop/projects/realtime-chat/src/rooms/rooms.controller.ts)
- Legacy single-session endpoint still available in [realtime.controller.ts](/Users/haldunatar/Desktop/projects/realtime-chat/src/realtime/realtime.controller.ts)

---

## End-to-End Data Flow

1. User A chooses language and creates room (`POST /rooms`).
2. UI receives:
   - `roomId`
   - `participantId`
   - `shareUrl`
3. User B opens link, chooses language, joins (`POST /rooms/:roomId/join`).
4. Both clients connect to backend websocket:
   - `WS /conversation/ws?room=<roomId>&participant=<participantId>`
5. Backend observes room has 2 participants and creates 2 OpenAI realtime pipelines.
6. On Start:
   - UI captures mic
   - downsamples to 24kHz
   - converts to PCM16 base64
   - sends `audio.chunk` over conversation websocket
7. Backend forwards audio chunk into participant’s directional OpenAI pipeline with `input_audio_buffer.append`.
8. OpenAI emits audio deltas; backend forwards to target peer as `translated_audio.chunk`.
9. Receiver UI decodes PCM16 and schedules playback via `AudioContext`.

---

## Backend APIs

### REST
- `POST /rooms`
  - body: `{ "language": "dutch" | "turkish" }`
  - creates room + first participant
- `POST /rooms/:roomId/join`
  - body: `{ "language": "dutch" | "turkish" }`
  - joins second participant (max 2 total)
- `GET /rooms/:roomId`
  - returns room state
- `GET /rooms/:roomId/stream` (SSE)
  - room updates stream (currently secondary; websocket is primary path)

### WebSocket
- Endpoint: `WS /conversation/ws?room=<roomId>&participant=<participantId>`
- Client → Backend events:
  - `conversation.start`
  - `conversation.stop`
  - `audio.chunk` with payload `{ audioBase64 }`
- Backend → Client events:
  - `room.updated`
  - `conversation.state`
  - `translated_audio.chunk` with payload `{ audioBase64 }`
  - `error`

---

## OpenAI Realtime Pipeline Details

Each room gets **two directional websocket pipelines** (created in [main.ts](/Users/haldunatar/Desktop/projects/realtime-chat/src/main.ts)):

- Pipeline 1: source A, target B language
- Pipeline 2: source B, target A language

### Pipeline connection
- URL: `wss://api.openai.com/v1/realtime?model=<OPENAI_REALTIME_MODEL>`
- Auth header: `Authorization: Bearer <OPENAI_API_KEY>`

### On pipeline open
Backend sends `session.update` with GA shape:
- `session.type = "realtime"`
- `session.instructions = translation instruction for target language`
- `session.audio.input.format = { type: "audio/pcm", rate: 24000 }`
- `session.audio.output.format = { type: "audio/pcm", rate: 24000 }`
- `session.audio.input.turn_detection = { type: "server_vad", create_response: true }`
- `session.output_modalities = ["audio"]`

### Audio ingest and output
- Ingest event: `input_audio_buffer.append`
- Output event handled:
  - `response.audio.delta`
  - `response.output_audio.delta`
- On stop:
  - `input_audio_buffer.clear`
  - `response.cancel`

---

## Frontend Audio Processing Details

Implemented in [app.ts](/Users/haldunatar/Desktop/projects/realtime-chat/ui/src/app/app.ts):

- Captures mic using `getUserMedia`
- Uses `ScriptProcessorNode` for frame access
- Converts:
  - Float32 input → downsample to 24kHz
  - Float32 → Int16 PCM
  - Int16 bytes → base64
- Sends chunks as `audio.chunk`
- Playback path:
  - base64 → Int16
  - Int16 → Float32
  - enqueue buffer on `AudioContext` timeline (`playbackCursor`)

---

## Room Rules and Validation

In [rooms.service.ts](/Users/haldunatar/Desktop/projects/realtime-chat/src/rooms/rooms.service.ts):

- max participants = 2
- allowed languages = `dutch`, `turkish`
- in-memory room store (no DB yet)
- share URL generated from `UI_ORIGIN`
- room listeners for push updates

---

## Environment Variables

Required:
- `OPENAI_API_KEY`

Optional:
- `OPENAI_REALTIME_MODEL` (default: `gpt-realtime`)
- `OPENAI_REALTIME_VOICE` (currently retained but not actively used in session.update)
- `UI_ORIGIN` (default: `http://localhost:4200`)
- `SERVE_UI` (set to `true` to serve the built Angular UI from the backend)
- `PORT` (default: `3000`)

---

## Run

Install:
```bash
npm install
npm --prefix ui install
```

Backend:
```bash
npm run start:dev
```

Frontend:
```bash
npm --prefix ui start
```

Open:
- UI: `http://localhost:4200`

The Angular development server proxies room and conversation websocket requests
to the backend on port 3000.

### Test with a phone through ngrok

The tunnel must forward to the backend port, for example
`ngrok http 3000`. The backend serves the UI as well as the API and websocket,
so both devices can use the same HTTPS origin. Start these commands from the
repository root in separate terminals:

1. Build the UI and keep it updated while editing:
   ```bash
   npm --prefix ui run watch
   ```
   Wait for the initial build to finish.
2. Start the backend with your OpenAI key and the **current** ngrok URL:
   ```bash
   OPENAI_API_KEY="your-key" \
   UI_ORIGIN="https://your-ngrok-host.ngrok-free.dev" \
   SERVE_UI=true npm run start:dev
   ```
3. Open the ngrok HTTPS URL on the laptop, create a room, and send the
   displayed share link to the phone. Join on the phone and allow microphone
   access on both devices. Each participant needs to press **Start voice**.

Alternatively, open `http://localhost:4200` on the laptop using the regular
Angular dev server; with `UI_ORIGIN` set as above, the share link still points
to ngrok. The phone must use the HTTPS link, not `localhost`, for microphone
access. If ngrok shows a browser warning, continue through it. If the ngrok
hostname changes, update `UI_ORIGIN` and restart the backend. The backend
serves the last UI build; rerun the watch command or `npm --prefix ui run build`
after UI changes.

The tunnel exposes this unauthenticated prototype publicly while it is running.
Only share room links with intended participants and stop ngrok when finished.

---

## Known Limitations / Next Steps

1. Conversation orchestration is in [main.ts](/Users/haldunatar/Desktop/projects/realtime-chat/src/main.ts) and should be extracted into dedicated services/gateways.
2. In-memory room storage; no persistence.
3. No auth/authorization (intentionally omitted for prototype).
4. No reconnect/resume logic for dropped sockets.
5. Audio jitter buffering/quality tuning can be improved for unstable networks.
6. Cross-device acoustic isolation not handled (same-machine tab testing may produce bleed/feedback effects).
