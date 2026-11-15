# Realtime Chat (Phase 2 - Room setup)

Current implementation provides:

- OpenAI Realtime WebRTC voice loop in browser
- Create/join 2-user conversation room with shareable link
- Language-first room entry (Dutch or Turkish)
- Start/stop voice controls per participant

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

- `POST /rooms` — create a room with preferred language
- `POST /rooms/:roomId/join` — join room with preferred language
- `GET /rooms/:roomId` — fetch room participants/capacity
- `WS /rooms/ws?room=<roomId>` — realtime room presence updates
- `POST /realtime/session` — creates an ephemeral OpenAI Realtime session token for WebRTC for a language

## Run frontend

```bash
npm --prefix ui start
```

Open the app at `http://localhost:4200`.

## Current scope

Implemented:

- Room creation and join via shareable link
- Preferred language selection before create/join (Dutch/Turkish)
- In-memory room management (max 2 participants)
- WebSocket room presence updates (joiner appears without page refresh)
- WebRTC connection from browser to OpenAI Realtime
- Browser microphone input and browser audio playback
- UI Start/Stop controls

Not yet implemented (next phases):

- Peer-to-peer session orchestration between room participants
- Cross-language A↔B translation relay between two users
