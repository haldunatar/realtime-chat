import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from '@nestjs/common';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { AppModule } from './app.module';
import {
  RoomsService,
  type RoomParticipant,
  type RoomView,
} from './rooms/rooms.service';
import { TranslationService } from './translation/translation.service';

interface AudioChunkPayload {
  audioBase64: string;
}

interface ConversationSocketMessage {
  type: 'conversation.start' | 'conversation.stop' | 'audio.chunk';
  payload?: AudioChunkPayload;
}

interface ParticipantAudioBuffer {
  chunks: Buffer[];
  totalBytes: number;
}

const MAX_BUFFER_BYTES = 3_000_000;
const logger = new Logger('Conversation');

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.enableCors({
    origin: process.env.UI_ORIGIN ?? 'http://localhost:4200',
  });
  app.useStaticAssets(join(__dirname, 'public', 'browser'));

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);

  const roomsService = app.get(RoomsService);
  const translationService = app.get(TranslationService);

  const wss = new WebSocketServer({
    server: app.getHttpServer(),
    path: '/conversation/ws',
  });
  const heartbeatState = new WeakMap<WebSocket, boolean>();
  const heartbeatInterval = setInterval(() => {
    wss.clients.forEach((socket) => {
      if (socket.readyState !== WebSocket.OPEN) {
        return;
      }

      if (heartbeatState.get(socket) === false) {
        socket.terminate();
        return;
      }

      heartbeatState.set(socket, false);
      socket.ping();
    });
  }, 30_000);
  heartbeatInterval.unref();
  wss.on('close', () => clearInterval(heartbeatInterval));

  const roomSockets = new Map<string, Map<string, WebSocket>>();
  const roomAudioBuffers = new Map<
    string,
    Map<string, ParticipantAudioBuffer>
  >();

  const sendToParticipant = (
    roomId: string,
    participantId: string,
    payload: unknown,
  ): void => {
    const room = roomSockets.get(roomId);
    const targetSocket = room?.get(participantId);
    if (!targetSocket || targetSocket.readyState !== WebSocket.OPEN) {
      return;
    }

    targetSocket.send(JSON.stringify(payload));
  };

  const clearParticipantAudioBuffer = (
    roomId: string,
    participantId: string,
  ): void => {
    const roomBuffers = roomAudioBuffers.get(roomId);
    if (!roomBuffers) {
      return;
    }

    roomBuffers.delete(participantId);
    if (roomBuffers.size === 0) {
      roomAudioBuffers.delete(roomId);
    }
  };

  const appendAudioChunk = (
    roomId: string,
    participantId: string,
    audioBase64: string,
  ): void => {
    let chunkBuffer: Buffer;
    try {
      chunkBuffer = Buffer.from(audioBase64, 'base64');
    } catch {
      throw new Error('Invalid audio chunk encoding');
    }

    if (chunkBuffer.length === 0) {
      throw new Error('Audio chunk cannot be empty');
    }

    const roomBuffers =
      roomAudioBuffers.get(roomId) ??
      new Map<string, ParticipantAudioBuffer>();
    const participantBuffer = roomBuffers.get(participantId) ?? {
      chunks: [],
      totalBytes: 0,
    };

    participantBuffer.chunks.push(chunkBuffer);
    participantBuffer.totalBytes += chunkBuffer.length;

    while (participantBuffer.totalBytes > MAX_BUFFER_BYTES) {
      const droppedChunk = participantBuffer.chunks.shift();
      if (!droppedChunk) {
        break;
      }
      participantBuffer.totalBytes -= droppedChunk.length;
    }

    roomBuffers.set(participantId, participantBuffer);
    roomAudioBuffers.set(roomId, roomBuffers);
  };

  const getRoomParticipantsBySource = (
    room: RoomView,
    sourceParticipantId: string,
  ): { source: RoomParticipant; target: RoomParticipant } | null => {
    if (room.participants.length !== 2) {
      return null;
    }

    const source = room.participants.find(
      (participant) => participant.participantId === sourceParticipantId,
    );
    if (!source) {
      return null;
    }

    const target = room.participants.find(
      (participant) => participant.participantId !== sourceParticipantId,
    );
    if (!target) {
      return null;
    }

    return { source, target };
  };

  const publishConversationState = (
    roomId: string,
    participantId: string,
    state: 'started' | 'stopped',
  ): void => {
    const participants = roomSockets.get(roomId);
    if (!participants) {
      return;
    }

    participants.forEach((peerSocket, peerParticipantId) => {
      if (
        peerParticipantId === participantId ||
        peerSocket.readyState !== WebSocket.OPEN
      ) {
        return;
      }

      peerSocket.send(
        JSON.stringify({
          type: 'conversation.state',
          fromParticipantId: participantId,
          state,
        }),
      );
    });
  };

  const translateBufferedAudio = async (
    roomId: string,
    participantId: string,
  ): Promise<void> => {
    let room: RoomView;
    try {
      room = roomsService.getRoom(roomId);
    } catch {
      clearParticipantAudioBuffer(roomId, participantId);
      return;
    }

    const participants = getRoomParticipantsBySource(room, participantId);
    if (!participants) {
      clearParticipantAudioBuffer(roomId, participantId);
      sendToParticipant(roomId, participantId, {
        type: 'error',
        message:
          'Translation requires both users in the room. Ask the second user to join first.',
      });
      return;
    }

    const participantBuffer = roomAudioBuffers
      .get(roomId)
      ?.get(participantId);
    if (!participantBuffer || participantBuffer.totalBytes === 0) {
      sendToParticipant(roomId, participantId, {
        type: 'error',
        message:
          'No captured speech to translate. Press Speak, talk, then press Stop speaking.',
      });
      return;
    }

    const audioToTranslate = Buffer.concat(participantBuffer.chunks);
    clearParticipantAudioBuffer(roomId, participantId);
    logger.log(
      JSON.stringify({
        event: 'translation.input',
        roomId,
        participantId,
        sourceLanguage: participants.source.language,
        targetLanguage: participants.target.language,
        audioBytes: audioToTranslate.length,
        audioDurationSeconds: Number(
          (audioToTranslate.length / (24_000 * 2)).toFixed(2),
        ),
      }),
    );

    try {
      const translatedResult = await translationService.translateSpeech({
        roomId,
        participantId,
        sourceLanguage: participants.source.language,
        targetLanguage: participants.target.language,
        pcm16AudioBuffer: audioToTranslate,
      });

      sendToParticipant(roomId, participants.target.participantId, {
        type: 'translated_audio.final',
        fromParticipantId: participantId,
        payload: {
          audioBase64: translatedResult.audioBase64,
          format: translatedResult.format,
          transcript: translatedResult.transcript,
        },
      });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to translate buffered audio';
      logger.error(
        JSON.stringify({
          event: 'translation.failed',
          roomId,
          participantId,
          sourceLanguage: participants.source.language,
          targetLanguage: participants.target.language,
          error: message,
        }),
      );
      sendToParticipant(roomId, participantId, {
        type: 'error',
        message,
      });
    }
  };

  wss.on('connection', (socket, request) => {
    heartbeatState.set(socket, true);
    socket.on('pong', () => heartbeatState.set(socket, true));

    const requestUrl = new URL(request.url ?? '', `http://localhost:${port}`);
    const roomId = requestUrl.searchParams.get('room')?.trim() ?? '';
    const participantId =
      requestUrl.searchParams.get('participant')?.trim() ?? '';

    if (
      !roomId ||
      !participantId ||
      !roomsService.isParticipantInRoom(roomId, participantId)
    ) {
      socket.send(
        JSON.stringify({
          type: 'error',
          message: 'Invalid room or participant',
        }),
      );
      socket.close();
      return;
    }

    const byParticipant =
      roomSockets.get(roomId) ?? new Map<string, WebSocket>();
    const previousSocket = byParticipant.get(participantId);
    byParticipant.set(participantId, socket);
    roomSockets.set(roomId, byParticipant);
    previousSocket?.close();

    const unsubscribe = roomsService.subscribeRoom(roomId, (room) => {
      socket.send(JSON.stringify({ type: 'room.updated', room }));
    });

    socket.on('message', (rawMessage) => {
      let message: ConversationSocketMessage;
      try {
        message = JSON.parse(
          rawMessage.toString(),
        ) as ConversationSocketMessage;
      } catch {
        socket.send(
          JSON.stringify({
            type: 'error',
            message: 'Invalid websocket message payload',
          }),
        );
        return;
      }

      if (message.type === 'audio.chunk') {
        if (!message.payload?.audioBase64) {
          socket.send(
            JSON.stringify({
              type: 'error',
              message: 'audioBase64 is required',
            }),
          );
          return;
        }

        try {
          appendAudioChunk(roomId, participantId, message.payload.audioBase64);
        } catch (error) {
          const messageText =
            error instanceof Error
              ? error.message
              : 'Invalid audio chunk payload';
          socket.send(
            JSON.stringify({
              type: 'error',
              message: messageText,
            }),
          );
        }
        return;
      }

      if (message.type === 'conversation.start') {
        clearParticipantAudioBuffer(roomId, participantId);
        publishConversationState(roomId, participantId, 'started');
        return;
      }

      if (message.type === 'conversation.stop') {
        publishConversationState(roomId, participantId, 'stopped');
        void translateBufferedAudio(roomId, participantId);
      }
    });

    socket.on('close', () => {
      unsubscribe();

      const participants = roomSockets.get(roomId);
      if (!participants || participants.get(participantId) !== socket) {
        return;
      }

      clearParticipantAudioBuffer(roomId, participantId);
      participants.delete(participantId);
      if (participants.size === 0) {
        roomSockets.delete(roomId);
        roomAudioBuffers.delete(roomId);
      }
    });
  });
}
bootstrap();
