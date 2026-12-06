import { Component, OnDestroy, OnInit, computed, signal } from '@angular/core';

type SupportedLanguage = 'dutch' | 'turkish';
const ROOM_SESSION_STORAGE_KEY = 'realtime-chat.room-session';

interface RoomParticipant {
  participantId: string;
  language: SupportedLanguage;
}

interface RoomJoinResponse {
  roomId: string;
  participantId: string;
  participants: RoomParticipant[];
  capacity: number;
  availableLanguages: readonly SupportedLanguage[];
  shareUrl: string;
}

interface PersistedRoomSession {
  roomId: string;
  participantId: string;
  language: SupportedLanguage;
  shareUrl: string | null;
}

interface RoomViewResponse {
  roomId: string;
  participants: RoomParticipant[];
  capacity: number;
  availableLanguages: readonly SupportedLanguage[];
}

interface RoomUpdatedSocketEvent {
  type: 'room.updated';
  room: RoomViewResponse;
}

interface ConversationStateSocketEvent {
  type: 'conversation.state';
  fromParticipantId: string;
  state: 'started' | 'stopped';
}

interface TranslatedAudioSocketEvent {
  type: 'translated_audio.final';
  fromParticipantId: string;
  payload: {
    audioBase64: string;
    format: 'wav';
    transcript: string | null;
  };
}

interface ErrorSocketEvent {
  type: 'error';
  message: string;
}

export function conversationSocketUrl(origin: string, roomId: string, participantId: string): string {
  const url = new URL('/conversation/ws', origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('room', roomId);
  url.searchParams.set('participant', participantId);
  return url.toString();
}

@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App implements OnInit, OnDestroy {
  private storageReadError: string | null = null;
  private readonly restoredSession = this.getPersistedRoomSession();
  protected readonly supportedLanguages: readonly SupportedLanguage[] = ['dutch', 'turkish'];
  protected readonly setupLanguage = signal<SupportedLanguage>(
    this.restoredSession?.language ?? 'dutch',
  );
  protected readonly roomId = signal<string | null>(this.getRoomIdFromUrl());
  protected readonly participantId = signal<string | null>(
    this.restoredSession?.roomId === this.roomId()
      ? this.restoredSession.participantId
      : null,
  );
  protected readonly shareUrl = signal<string | null>(
    this.restoredSession?.roomId === this.roomId()
      ? this.restoredSession.shareUrl
      : null,
  );
  protected readonly roomParticipants = signal<RoomParticipant[]>([]);
  protected readonly roomCapacity = signal<number>(2);
  protected readonly setupError = signal<string | null>(null);
  protected readonly status = signal<'idle' | 'connecting' | 'connected' | 'error'>('idle');
  protected readonly realtimeErrorMessage = signal<string | null>(null);

  protected readonly canStart = computed(() => this.isInRoom() && this.status() !== 'connected');
  protected readonly canStop = computed(
    () => this.status() === 'connecting' || this.status() === 'connected',
  );
  protected readonly isJoinFlow = computed(() => Boolean(this.roomId()) && !this.participantId());
  protected readonly isCreator = computed(() => Boolean(this.shareUrl()));
  protected readonly connectedCount = computed(() => this.roomParticipants().length);

  private readonly targetSampleRate = 24000;
  private roomSocket: WebSocket | null = null;
  private audioContext: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private micSourceNode: MediaStreamAudioSourceNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private silentGainNode: GainNode | null = null;
  private playbackCursor = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;

  ngOnInit(): void {
    window.addEventListener('online', this.handleConnectionAvailable);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    if (this.storageReadError) {
      this.realtimeErrorMessage.set(this.storageReadError);
    }

    const roomId = this.roomId();
    const participantId = this.participantId();
    if (roomId && participantId) {
      this.connectConversationSocket(roomId, participantId);
    }
  }

  async createConversation(): Promise<void> {
    this.setupError.set(null);
    try {
      const response = await fetch('/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language: this.setupLanguage(),
        }),
      });
      const data = await this.parseApiResponse<RoomJoinResponse>(response);

      this.roomId.set(data.roomId);
      this.participantId.set(data.participantId);
      this.shareUrl.set(data.shareUrl);
      this.roomParticipants.set(data.participants);
      this.roomCapacity.set(data.capacity);
      this.persistRoomSession(data, data.shareUrl);
      this.updateUrlWithRoom(data.roomId);
      this.connectConversationSocket(data.roomId, data.participantId);
    } catch (error) {
      this.setupError.set(error instanceof Error ? error.message : 'Unable to create room');
    }
  }

  async joinConversation(language: SupportedLanguage = this.setupLanguage()): Promise<void> {
    const roomId = this.roomId();
    if (!roomId) {
      this.setupError.set('Missing room id');
      return;
    }

    this.setupLanguage.set(language);
    this.setupError.set(null);
    try {
      const response = await fetch(`/rooms/${encodeURIComponent(roomId)}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language,
        }),
      });
      const data = await this.parseApiResponse<RoomJoinResponse>(response);

      this.participantId.set(data.participantId);
      this.roomParticipants.set(data.participants);
      this.roomCapacity.set(data.capacity);
      this.shareUrl.set(null);
      this.persistRoomSession(data, null);
      this.connectConversationSocket(data.roomId, data.participantId);
    } catch (error) {
      this.setupError.set(error instanceof Error ? error.message : 'Unable to join room');
    }
  }

  async startConversation(): Promise<void> {
    if (!this.canStart()) {
      return;
    }

    if (!this.roomSocket || this.roomSocket.readyState !== WebSocket.OPEN) {
      this.status.set('error');
      this.realtimeErrorMessage.set('Conversation websocket is not connected');
      return;
    }

    this.realtimeErrorMessage.set(null);
    this.status.set('connecting');

    try {
      await this.startMicrophoneStreaming();
      this.sendSocketMessage({ type: 'conversation.start' });
      this.status.set('connected');
    } catch (error) {
      this.stopConversation();
      this.status.set('error');
      this.realtimeErrorMessage.set(error instanceof Error ? error.message : 'Unable to start conversation');
    }
  }

  stopConversation(): void {
    this.sendSocketMessage({ type: 'conversation.stop' });
    this.stopMicrophoneStreaming();

    if (this.status() !== 'error') {
      this.status.set('idle');
    }
  }

  ngOnDestroy(): void {
    window.removeEventListener('online', this.handleConnectionAvailable);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.stopConversation();
    this.disconnectConversationSocket();
    this.closeAudioContext();
  }

  protected getParticipantLabel(participant: RoomParticipant, index: number): string {
    return `User ${index + 1}: ${participant.language}`;
  }

  protected startSpeaking(): Promise<void> {
    return this.startConversation();
  }

  protected stopSpeaking(): void {
    this.stopConversation();
  }

  protected languageChanged(rawValue: string): void {
    if (rawValue === 'dutch' || rawValue === 'turkish') {
      this.setupLanguage.set(rawValue);
    }
  }

  protected isInRoom(): boolean {
    return Boolean(this.roomId() && this.participantId());
  }

  private readonly handleConnectionAvailable = (): void => {
    this.reconnectIfNeeded();
  };

  private readonly handleVisibilityChange = (): void => {
    if (document.visibilityState === 'visible') {
      this.reconnectIfNeeded();
    }
  };

  private connectConversationSocket(roomId: string, participantId: string): void {
    this.disconnectConversationSocket();
    this.setupError.set(null);

    const socket = new WebSocket(conversationSocketUrl(window.location.origin, roomId, participantId));
    this.roomSocket = socket;

    socket.onopen = () => {
      if (this.roomSocket !== socket) {
        return;
      }

      this.reconnectAttempts = 0;
      this.realtimeErrorMessage.set(null);
    };

    socket.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data as string) as
          | RoomUpdatedSocketEvent
          | ConversationStateSocketEvent
          | TranslatedAudioSocketEvent
          | ErrorSocketEvent;

        if (parsed.type === 'error') {
          if (parsed.message === 'Invalid room or participant') {
            this.clearPersistedRoomSession();
            this.participantId.set(null);
            this.shareUrl.set(null);
            this.setupError.set('This room is no longer available. Create or join another room.');
            return;
          }

          this.realtimeErrorMessage.set(parsed.message);
          return;
        }

        if (parsed.type === 'room.updated') {
          this.roomParticipants.set(parsed.room.participants);
          this.roomCapacity.set(parsed.room.capacity);
          return;
        }

        if (parsed.type === 'translated_audio.final') {
          void this.enqueueAudioForPlayback(parsed.payload.audioBase64);
        }
      } catch {
        this.setupError.set('Received invalid conversation event');
      }
    };

    socket.onerror = () => {
      this.realtimeErrorMessage.set('Connection interrupted. Reconnecting...');
    };

    socket.onclose = () => {
      if (this.roomSocket === socket) {
        this.roomSocket = null;
        this.stopMicrophoneStreaming();
        if (this.status() !== 'error') {
          this.status.set('idle');
        }
        this.realtimeErrorMessage.set('Connection interrupted. Reconnecting...');
        this.scheduleReconnect(roomId, participantId);
      }
    };
  }

  private disconnectConversationSocket(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (!this.roomSocket) {
      return;
    }

    this.roomSocket.close();
    this.roomSocket = null;
  }

  private scheduleReconnect(roomId: string, participantId: string): void {
    if (this.reconnectTimer || !this.isInRoom()) {
      return;
    }

    const delay = Math.min(1000 * 2 ** this.reconnectAttempts, 30000);
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectConversationSocket(roomId, participantId);
    }, delay);
  }

  private reconnectIfNeeded(): void {
    const roomId = this.roomId();
    const participantId = this.participantId();
    const socket = this.roomSocket;
    if (!roomId || !participantId) {
      return;
    }

    if (!socket) {
      this.connectConversationSocket(roomId, participantId);
      return;
    }

    if (
      socket.readyState === WebSocket.CLOSING ||
      socket.readyState === WebSocket.CLOSED
    ) {
      this.roomSocket = null;
      socket.close();
      this.connectConversationSocket(roomId, participantId);
    }
  }

  private getPersistedRoomSession(): PersistedRoomSession | null {
    let saved: string | null;
    try {
      saved = window.localStorage.getItem(ROOM_SESSION_STORAGE_KEY);
    } catch {
      this.storageReadError = 'Unable to read the saved room session from this browser.';
      return null;
    }

    if (!saved) {
      return null;
    }

    let session: Partial<PersistedRoomSession> | null;
    try {
      session = JSON.parse(saved) as Partial<PersistedRoomSession>;
    } catch {
      try {
        window.localStorage.removeItem(ROOM_SESSION_STORAGE_KEY);
      } catch {
        this.storageReadError = 'Unable to clear the invalid saved room session.';
      }
      return null;
    }

    if (
      session &&
      typeof session.roomId === 'string' &&
      session.roomId === this.getRoomIdFromUrl() &&
      typeof session.participantId === 'string' &&
      (session.language === 'dutch' || session.language === 'turkish') &&
      (typeof session.shareUrl === 'string' || session.shareUrl === null)
    ) {
      return session as PersistedRoomSession;
    }

    return null;
  }

  private persistRoomSession(data: RoomJoinResponse, shareUrl: string | null): void {
    try {
      window.localStorage.setItem(
        ROOM_SESSION_STORAGE_KEY,
        JSON.stringify({
          roomId: data.roomId,
          participantId: data.participantId,
          language:
            data.participants.find(
              (participant) => participant.participantId === data.participantId,
            )?.language ?? this.setupLanguage(),
          shareUrl,
        } satisfies PersistedRoomSession),
      );
    } catch {
      this.realtimeErrorMessage.set(
        'Room joined, but this browser could not save the session for refresh recovery.',
      );
    }
  }

  private clearPersistedRoomSession(): void {
    try {
      window.localStorage.removeItem(ROOM_SESSION_STORAGE_KEY);
    } catch {
      this.realtimeErrorMessage.set('Unable to clear the saved room session from this browser.');
    }
  }

  private async startMicrophoneStreaming(): Promise<void> {
    if (!this.audioContext) {
      this.audioContext = new AudioContext();
    }

    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume();
    }

    this.micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    this.micSourceNode = this.audioContext.createMediaStreamSource(this.micStream);
    this.processorNode = this.audioContext.createScriptProcessor(4096, 1, 1);
    this.silentGainNode = this.audioContext.createGain();
    this.silentGainNode.gain.value = 0;

    this.processorNode.onaudioprocess = (event) => {
      if (!this.roomSocket || this.roomSocket.readyState !== WebSocket.OPEN) {
        return;
      }

      if (this.status() !== 'connected') {
        return;
      }

      const inputData = event.inputBuffer.getChannelData(0);
      const downsampled = this.downsampleBuffer(inputData, this.audioContext!.sampleRate, this.targetSampleRate);
      const int16Data = this.float32ToInt16(downsampled);
      const audioBase64 = this.int16ToBase64(int16Data);

      this.sendSocketMessage({
        type: 'audio.chunk',
        payload: {
          audioBase64,
        },
      });
    };

    this.micSourceNode.connect(this.processorNode);
    this.processorNode.connect(this.silentGainNode);
    this.silentGainNode.connect(this.audioContext.destination);
  }

  private stopMicrophoneStreaming(): void {
    this.processorNode?.disconnect();
    this.processorNode = null;

    this.micSourceNode?.disconnect();
    this.micSourceNode = null;

    this.silentGainNode?.disconnect();
    this.silentGainNode = null;

    this.micStream?.getTracks().forEach((track) => track.stop());
    this.micStream = null;
  }

  private closeAudioContext(): void {
    if (!this.audioContext) {
      return;
    }

    void this.audioContext.close();
    this.audioContext = null;
    this.playbackCursor = 0;
  }

  private async enqueueAudioForPlayback(audioBase64: string): Promise<void> {
    if (!this.audioContext) {
      this.audioContext = new AudioContext();
    }

    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume();
    }

    const audioBytes = this.base64ToUint8Array(audioBase64);
    if (audioBytes.length === 0) {
      return;
    }
    const audioBufferInput = new ArrayBuffer(audioBytes.byteLength);
    new Uint8Array(audioBufferInput).set(audioBytes);

    let audioBuffer: AudioBuffer;
    try {
      audioBuffer = await this.audioContext.decodeAudioData(audioBufferInput);
    } catch {
      this.realtimeErrorMessage.set('Unable to decode translated audio');
      return;
    }

    const sourceNode = this.audioContext.createBufferSource();
    sourceNode.buffer = audioBuffer;
    sourceNode.connect(this.audioContext.destination);

    const now = this.audioContext.currentTime;
    this.playbackCursor = Math.max(this.playbackCursor, now);
    sourceNode.start(this.playbackCursor);
    this.playbackCursor += audioBuffer.duration;
  }

  private sendSocketMessage(message: ConversationSocketMessage): void {
    if (!this.roomSocket || this.roomSocket.readyState !== WebSocket.OPEN) {
      return;
    }

    this.roomSocket.send(JSON.stringify(message));
  }

  private getRoomIdFromUrl(): string | null {
    const params = new URLSearchParams(window.location.search);
    const room = params.get('room');
    return room && room.trim().length > 0 ? room.trim() : null;
  }

  private updateUrlWithRoom(roomId: string): void {
    const url = new URL(window.location.href);
    url.searchParams.set('room', roomId);
    window.history.replaceState({}, '', url.toString());
  }

  private async parseApiResponse<T>(response: Response): Promise<T> {
    const text = await response.text();
    if (!response.ok) {
      throw new Error(this.extractMessageFromPayload(text) ?? `Request failed (${response.status})`);
    }

    if (!text) {
      throw new Error('Empty response body');
    }

    return JSON.parse(text) as T;
  }

  private extractMessageFromPayload(payload: string): string | null {
    if (!payload) {
      return null;
    }

    try {
      const parsed = JSON.parse(payload) as { message?: string };
      return parsed.message ?? null;
    } catch {
      return payload;
    }
  }

  private downsampleBuffer(
    buffer: Float32Array,
    inputSampleRate: number,
    outputSampleRate: number,
  ): Float32Array {
    if (outputSampleRate >= inputSampleRate) {
      return buffer;
    }

    const sampleRateRatio = inputSampleRate / outputSampleRate;
    const newLength = Math.round(buffer.length / sampleRateRatio);
    const result = new Float32Array(newLength);
    let offsetResult = 0;
    let offsetBuffer = 0;

    while (offsetResult < result.length) {
      const nextOffsetBuffer = Math.round((offsetResult + 1) * sampleRateRatio);
      let accum = 0;
      let count = 0;

      for (let i = offsetBuffer; i < nextOffsetBuffer && i < buffer.length; i += 1) {
        accum += buffer[i];
        count += 1;
      }

      result[offsetResult] = count > 0 ? accum / count : 0;
      offsetResult += 1;
      offsetBuffer = nextOffsetBuffer;
    }

    return result;
  }

  private float32ToInt16(buffer: Float32Array): Int16Array {
    const result = new Int16Array(buffer.length);
    for (let i = 0; i < buffer.length; i += 1) {
      const sample = Math.max(-1, Math.min(1, buffer[i]));
      result[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    }
    return result;
  }

  private int16ToBase64(buffer: Int16Array): string {
    const bytes = new Uint8Array(buffer.buffer);
    let binary = '';
    bytes.forEach((byte) => {
      binary += String.fromCharCode(byte);
    });
    return btoa(binary);
  }

  private base64ToUint8Array(base64: string): Uint8Array {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
}

interface ConversationSocketMessage {
  type: 'conversation.start' | 'conversation.stop' | 'audio.chunk';
  payload?: {
    audioBase64: string;
  };
}
