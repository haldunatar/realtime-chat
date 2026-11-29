import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { join } from 'node:path';
import { AppModule } from './app.module';
import { RoomsService, type RoomView } from './rooms/rooms.service';
import { WebSocket, WebSocketServer } from 'ws';

interface AudioChunkPayload {
  audioBase64: string;
}

interface ConversationSocketMessage {
  type: 'conversation.start' | 'conversation.stop' | 'audio.chunk';
  payload?: AudioChunkPayload;
}

interface RealtimePipeline {
  fromParticipantId: string;
  toParticipantId: string;
  targetLanguage: string;
  socket: WebSocket;
  isOpen: boolean;
  pendingAudio: string[];
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.enableCors({
    origin: process.env.UI_ORIGIN ?? 'http://localhost:4200',
  });
  if (process.env.SERVE_UI === 'true') {
    app.useStaticAssets(join(process.cwd(), 'ui', 'dist', 'ui', 'browser'));
  }

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);

  const roomsService = app.get(RoomsService);
  const openAiApiKey = process.env.OPENAI_API_KEY;
  const realtimeModel = process.env.OPENAI_REALTIME_MODEL ?? 'gpt-realtime';
  const realtimeVoice = process.env.OPENAI_REALTIME_VOICE ?? 'alloy';

  const wss = new WebSocketServer({
    server: app.getHttpServer(),
    path: '/conversation/ws',
  });

  const roomSockets = new Map<string, Map<string, WebSocket>>();
  const roomPipelines = new Map<string, Map<string, RealtimePipeline>>();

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

  const closeRoomPipelines = (roomId: string): void => {
    const pipelines = roomPipelines.get(roomId);
    if (!pipelines) {
      return;
    }

    pipelines.forEach((pipeline) => {
      if (
        pipeline.socket.readyState === WebSocket.OPEN ||
        pipeline.socket.readyState === WebSocket.CONNECTING
      ) {
        pipeline.socket.close();
      }
    });
    roomPipelines.delete(roomId);
  };

  const buildTranslationInstruction = (targetLanguage: string): string =>
    `You are a real-time translator. Translate every utterance to ${targetLanguage}. Respond only with spoken ${targetLanguage}. Do not add explanations.`;

  const appendAudioToPipeline = (
    roomId: string,
    fromParticipantId: string,
    audioBase64: string,
  ): void => {
    const pipeline = roomPipelines.get(roomId)?.get(fromParticipantId);
    if (!pipeline) {
      return;
    }

    if (pipeline.isOpen && pipeline.socket.readyState === WebSocket.OPEN) {
      pipeline.socket.send(
        JSON.stringify({
          type: 'input_audio_buffer.append',
          audio: audioBase64,
        }),
      );
      return;
    }

    pipeline.pendingAudio.push(audioBase64);
    if (pipeline.pendingAudio.length > 64) {
      pipeline.pendingAudio.shift();
    }
  };

  const createPipeline = (
    roomId: string,
    fromParticipantId: string,
    toParticipantId: string,
    targetLanguage: string,
  ): RealtimePipeline => {
    const realtimeSocket = new WebSocket(
      `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(realtimeModel)}`,
      {
        headers: {
          Authorization: `Bearer ${openAiApiKey}`,
        },
      },
    );

    const pipeline: RealtimePipeline = {
      fromParticipantId,
      toParticipantId,
      targetLanguage,
      socket: realtimeSocket,
      isOpen: false,
      pendingAudio: [],
    };

    realtimeSocket.on('open', () => {
      pipeline.isOpen = true;
      realtimeSocket.send(
        JSON.stringify({
          type: 'session.update',
          session: {
            type: 'realtime',
            instructions: buildTranslationInstruction(targetLanguage),
            audio: {
              input: {
                format: {
                  type: 'audio/pcm',
                  rate: 24000,
                },
                turn_detection: {
                  type: 'server_vad',
                  create_response: true,
                },
              },
              output: {
                format: {
                  type: 'audio/pcm',
                  rate: 24000,
                },
              },
            },
            output_modalities: ['audio'],
          },
        }),
      );

      pipeline.pendingAudio.forEach((audioChunk) => {
        realtimeSocket.send(
          JSON.stringify({
            type: 'input_audio_buffer.append',
            audio: audioChunk,
          }),
        );
      });
      pipeline.pendingAudio = [];
    });

    realtimeSocket.on('message', (rawMessage) => {
      let event: Record<string, unknown>;
      try {
        event = JSON.parse(rawMessage.toString()) as Record<string, unknown>;
      } catch {
        sendToParticipant(roomId, fromParticipantId, {
          type: 'error',
          message: 'Invalid OpenAI realtime event payload',
        });
        return;
      }

      if (
        (event.type === 'response.audio.delta' ||
          event.type === 'response.output_audio.delta') &&
        typeof event.delta === 'string'
      ) {
        sendToParticipant(roomId, toParticipantId, {
          type: 'translated_audio.chunk',
          fromParticipantId,
          payload: {
            audioBase64: event.delta,
          },
        });
        return;
      }

      if (event.type === 'error') {
        const eventError = event.error as
          { message?: string; type?: string; code?: string } | undefined;
        const detailedMessage =
          eventError?.message ??
          eventError?.code ??
          eventError?.type ??
          'OpenAI realtime pipeline error';

        sendToParticipant(roomId, fromParticipantId, {
          type: 'error',
          message: detailedMessage,
        });
      }
    });

    realtimeSocket.on('close', (code, reason) => {
      pipeline.isOpen = false;

      if (code !== 1000) {
        const reasonText = reason.toString('utf8');
        sendToParticipant(roomId, fromParticipantId, {
          type: 'error',
          message: `OpenAI realtime connection closed (${code})${reasonText ? `: ${reasonText}` : ''}`,
        });
      }
    });

    realtimeSocket.on('error', () => {
      sendToParticipant(roomId, fromParticipantId, {
        type: 'error',
        message: 'OpenAI realtime websocket connection failed',
      });
    });

    return pipeline;
  };

  const ensureRoomPipelines = (room: RoomView): void => {
    if (roomPipelines.has(room.roomId) || room.participants.length !== 2) {
      return;
    }

    if (!openAiApiKey) {
      room.participants.forEach((participant) => {
        sendToParticipant(room.roomId, participant.participantId, {
          type: 'error',
          message: 'OPENAI_API_KEY is not configured on backend',
        });
      });
      return;
    }

    const [firstParticipant, secondParticipant] = room.participants;
    const directionalPipelines = new Map<string, RealtimePipeline>();

    directionalPipelines.set(
      firstParticipant.participantId,
      createPipeline(
        room.roomId,
        firstParticipant.participantId,
        secondParticipant.participantId,
        secondParticipant.language,
      ),
    );
    directionalPipelines.set(
      secondParticipant.participantId,
      createPipeline(
        room.roomId,
        secondParticipant.participantId,
        firstParticipant.participantId,
        firstParticipant.language,
      ),
    );

    roomPipelines.set(room.roomId, directionalPipelines);
  };

  wss.on('connection', (socket, request) => {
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
    byParticipant.set(participantId, socket);
    roomSockets.set(roomId, byParticipant);

    const unsubscribe = roomsService.subscribeRoom(roomId, (room) => {
      ensureRoomPipelines(room);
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

        appendAudioToPipeline(
          roomId,
          participantId,
          message.payload.audioBase64,
        );
        return;
      }

      const participants = roomSockets.get(roomId);
      if (!participants) {
        return;
      }

      if (message.type === 'conversation.stop') {
        const pipeline = roomPipelines.get(roomId)?.get(participantId);
        if (pipeline && pipeline.socket.readyState === WebSocket.OPEN) {
          pipeline.socket.send(
            JSON.stringify({ type: 'input_audio_buffer.clear' }),
          );
          pipeline.socket.send(JSON.stringify({ type: 'response.cancel' }));
        }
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
            state:
              message.type === 'conversation.start' ? 'started' : 'stopped',
          }),
        );
      });
    });

    socket.on('close', () => {
      unsubscribe();

      const participants = roomSockets.get(roomId);
      if (!participants) {
        return;
      }

      participants.delete(participantId);
      if (participants.size === 0) {
        roomSockets.delete(roomId);
        closeRoomPipelines(roomId);
      }
    });
  });
}
bootstrap();
