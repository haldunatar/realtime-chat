# Realtime Chat (Phase 1)

Phase 1 implements a **single-user voice loop** using **OpenAI Realtime API over WebRTC**:

- Start conversation
- Speak in English
- Hear English audio response in browser
- Stop conversation immediately

No translation HTTP API is used.

## Project structure

- `src/` NestJS backend
- `ui/` Angular frontend

## Prerequisites

- Node.js 20+
- An OpenAI API key

## Environment variables (backend)

Set these before running NestJS:

- `OPENAI_API_KEY` (required)
- `OPENAI_REALTIME_MODEL` (optional, default: `gpt-realtime`)
- `OPENAI_REALTIME_VOICE` (optional, default: `alloy`)
- `UI_ORIGIN` (optional, default: `http://localhost:4200`)
- `PORT` (optional, default: `3000`)

## Install dependencies

```bash
npm install
npm --prefix ui install
```

## Run backend

```bash
npm run start:dev
```

Backend endpoint used by UI:

- `POST /realtime/session` — creates an ephemeral OpenAI Realtime session token for WebRTC

## Run frontend

```bash
npm --prefix ui start
```

Open the app at `http://localhost:4200`.

## Current scope

Implemented:

- WebRTC connection from browser to OpenAI Realtime
- Browser microphone input
- Browser audio playback
- UI Start/Stop controls
- Fixed assistant voice and English-only instructions

Not yet implemented (next phases):

- Multi-user rooms/sessions
- Socket signaling/session orchestration between users
- Per-user language preferences and cross-language real-time relay
