# Voice Translation Room

This repository implements a **2-user voice translation prototype** with:

- Room creation/join via shareable link
- Short 3-digit room codes for easy sharing
- Language selection (`dutch`, `turkish`) before joining
- Browser microphone capture and chunk streaming to backend
- One OpenAI **HTTP** translation request per utterance (on **Stop voice**)
- Browser playback of translated WAV audio

---

## Architecture Overview

### Frontend
- Angular app in `ui/`
- Main logic in `ui/src/app/app.ts`

### Backend
- NestJS app in `src/`
- Room lifecycle/state in `src/rooms/rooms.service.ts`
- Room REST + SSE endpoints in `src/rooms/rooms.controller.ts`
- Conversation websocket routing in `src/main.ts`
- OpenAI translation HTTP logic in `src/translation/translation.service.ts`

---

## End-to-End Flow

1. User A creates room (`POST /rooms`) with preferred language.
2. User B joins room (`POST /rooms/:roomId/join`) with preferred language.
3. Both clients connect websocket:
   - `WS /conversation/ws?room=<roomId>&participant=<participantId>`
4. On **Speak**, UI captures mic audio, downsamples to 24kHz PCM16, and sends `audio.chunk` events.
5. Backend buffers chunks for the active speaker.
6. On **Stop speaking**, backend sends **one** OpenAI HTTP request:
   - source language = speaker language
   - target language = peer language
   - input audio = buffered PCM converted to WAV
7. Backend forwards translated audio to peer as `translated_audio.final`.
8. Peer UI decodes WAV and plays it.

---

## Backend APIs

### REST
- `POST /rooms`
  - body: `{ "language": "dutch" | "turkish" }`
- `POST /rooms/:roomId/join`
  - body: `{ "language": "dutch" | "turkish" }`
- `GET /rooms/:roomId`
- `GET /rooms/:roomId/stream` (SSE room updates)

### WebSocket
- Endpoint: `WS /conversation/ws?room=<roomId>&participant=<participantId>`
- Client → Backend:
  - `conversation.start`
  - `conversation.stop`
  - `audio.chunk` with `{ audioBase64 }`
- Backend → Client:
  - `room.updated`
  - `conversation.state`
  - `translated_audio.final` with `{ audioBase64, format: "wav", transcript }`
  - `error`

---

## OpenAI Request

Translation/TTS is done through:
- `POST https://api.openai.com/v1/chat/completions`

Backend sends:
- translation instruction (source -> target language)
- input audio (`wav`) as `messages[].content` with `type: "input_audio"`
- output modalities (`audio`, `text`)

Backend forwards output WAV audio to the other participant.

---

## Environment Variables

Required:
- `OPENAI_API_KEY`

Optional:
- `OPENAI_TRANSLATION_MODEL` (default: `gpt-audio-1.5`, fallback `gpt-4o-audio-preview`)
- `OPENAI_TRANSLATION_VOICE` (default: `alloy`)
- `UI_ORIGIN` (CORS origin, default: `http://localhost:4200`)
- `PUBLIC_UI_ORIGIN` (room-share link origin, default: `https://realtime-chat-2erc.onrender.com`)
- `PORT` (default: `3000`)

---

## Run

Install:
```bash
npm install
npm --prefix ui install
```

### Local development

Run the API and UI in separate terminals. The UI development server proxies
room/realtime HTTP and conversation WebSocket requests to the local API, and
the local API creates share links pointing to `http://localhost:4200`.

Terminal 1 — API:
```bash
npm run start:dev:local
```

Terminal 2 — UI:
```bash
npm --prefix ui start
```

Open `http://localhost:4200` in two browser windows to test both participants.
Set `OPENAI_API_KEY` in the API terminal environment before starting the API;
translation requests go from the local API to OpenAI, so translation still
requires internet access and a valid key. The room state and both app servers
run locally. Local debug mode also transcribes each utterance for comparison
and logs the recognized source speech, translated transcript, language pair,
audio duration, and output size in the API terminal. This uses an extra OpenAI
transcription request per utterance. Logs contain spoken text, so treat them as
sensitive; raw audio and API credentials are not logged. Run `npm run
start:dev` instead if you do not want source-transcription debug logging.

For a production-style run that serves the built UI from the API:
```bash
 npm --prefix ui run build
 mkdir -p src/public/browser
 cp -R ui/dist/ui/browser/. src/public/browser/
 npm run build
 npm run start:prod
```

Set `PUBLIC_UI_ORIGIN` to the deployed UI URL when running the API in
production; the local development command overrides it to point at localhost.

---

## Current Limitations

1. In-memory room storage only; sessions cannot be restored after the API process restarts.
2. No auth/authorization.
3. Conversation orchestration currently lives in `src/main.ts`.

The browser saves the current room identity and reconnects its websocket after a
page refresh or temporary network interruption while the API process remains active.
