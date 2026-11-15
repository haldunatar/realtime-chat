import { Component, OnDestroy, computed, signal } from '@angular/core';

type SupportedLanguage = 'dutch' | 'turkish';

interface RealtimeSessionResponse {
  clientSecret: string;
  model: string;
  voice: string;
  expiresAt: number | null;
}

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

interface ErrorSocketEvent {
  type: 'error';
  message: string;
}

@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App implements OnDestroy {
  protected readonly supportedLanguages: readonly SupportedLanguage[] = ['dutch', 'turkish'];
  protected readonly setupLanguage = signal<SupportedLanguage>('dutch');
  protected readonly roomId = signal<string | null>(this.getRoomIdFromUrl());
  protected readonly participantId = signal<string | null>(null);
  protected readonly shareUrl = signal<string | null>(null);
  protected readonly roomParticipants = signal<RoomParticipant[]>([]);
  protected readonly roomCapacity = signal<number>(2);
  protected readonly setupError = signal<string | null>(null);

  protected readonly status = signal<'idle' | 'connecting' | 'connected' | 'error'>('idle');
  protected readonly realtimeErrorMessage = signal<string | null>(null);
  protected readonly canStart = computed(() => this.isInRoom() && this.status() !== 'connected');
  protected readonly canStop = computed(
    () => this.status() === 'connecting' || this.status() === 'connected',
  );
  protected readonly isReadyToCall = computed(
    () => Boolean(this.roomId() && this.participantId()) && !this.isRoomFullError(),
  );
  protected readonly isJoinFlow = computed(() => Boolean(this.roomId()) && !this.participantId());
  protected readonly isCreator = computed(() => Boolean(this.shareUrl()));
  protected readonly connectedCount = computed(() => this.roomParticipants().length);

  private readonly backendBaseUrl = 'http://localhost:3000';
  private peerConnection: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  private dataChannel: RTCDataChannel | null = null;
  private remoteAudio: HTMLAudioElement | null = null;
  private roomSocket: WebSocket | null = null;

  async createConversation(): Promise<void> {
    this.setupError.set(null);
    try {
      const response = await fetch(`${this.backendBaseUrl}/rooms`, {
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
      this.updateUrlWithRoom(data.roomId);
      this.connectRoomSocket(data.roomId);
    } catch (error) {
      this.setupError.set(error instanceof Error ? error.message : 'Unable to create room');
    }
  }

  async joinConversation(): Promise<void> {
    const roomId = this.roomId();
    if (!roomId) {
      this.setupError.set('Missing room id');
      return;
    }

    this.setupError.set(null);
    try {
      const response = await fetch(`${this.backendBaseUrl}/rooms/${encodeURIComponent(roomId)}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language: this.setupLanguage(),
        }),
      });
      const data = await this.parseApiResponse<RoomJoinResponse>(response);

      this.participantId.set(data.participantId);
      this.roomParticipants.set(data.participants);
      this.roomCapacity.set(data.capacity);
      this.shareUrl.set(null);
      this.connectRoomSocket(data.roomId);
    } catch (error) {
      this.setupError.set(error instanceof Error ? error.message : 'Unable to join room');
    }
  }

  async refreshRoom(): Promise<void> {
    const roomId = this.roomId();
    if (!roomId) {
      return;
    }

    this.setupError.set(null);
    try {
      const response = await fetch(`${this.backendBaseUrl}/rooms/${encodeURIComponent(roomId)}`);
      const data = await this.parseApiResponse<Omit<RoomJoinResponse, 'participantId' | 'shareUrl'>>(
        response,
      );
      this.roomParticipants.set(data.participants);
      this.roomCapacity.set(data.capacity);
    } catch (error) {
      this.setupError.set(error instanceof Error ? error.message : 'Unable to refresh room');
    }
  }

  async startConversation(): Promise<void> {
    if (!this.canStart()) {
      return;
    }

    this.realtimeErrorMessage.set(null);
    this.status.set('connecting');

    try {
      const session = await this.fetchRealtimeSession(this.setupLanguage());
      await this.connectRealtime(session);
      this.status.set('connected');
    } catch (error) {
      this.stopConversation();
      this.status.set('error');
      this.realtimeErrorMessage.set(
        error instanceof Error ? error.message : 'Unable to start realtime conversation',
      );
    }
  }

  stopConversation(): void {
    this.dataChannel?.close();
    this.dataChannel = null;

    this.peerConnection?.close();
    this.peerConnection = null;

    this.localStream?.getTracks().forEach((track) => track.stop());
    this.localStream = null;

    if (this.remoteAudio) {
      this.remoteAudio.pause();
      this.remoteAudio.srcObject = null;
      this.remoteAudio = null;
    }

    if (this.status() !== 'error') {
      this.status.set('idle');
    }
  }

  ngOnDestroy(): void {
    this.disconnectRoomSocket();
    this.stopConversation();
  }

  protected getParticipantLabel(participant: RoomParticipant, index: number): string {
    return `User ${index + 1}: ${participant.language}`;
  }

  protected languageChanged(rawValue: string): void {
    if (rawValue === 'dutch' || rawValue === 'turkish') {
      this.setupLanguage.set(rawValue);
    }
  }

  protected isInRoom(): boolean {
    return Boolean(this.roomId() && this.participantId());
  }

  protected isRoomFullError(): boolean {
    return this.setupError()?.toLowerCase().includes('room is full') ?? false;
  }

  private async fetchRealtimeSession(language: SupportedLanguage): Promise<RealtimeSessionResponse> {
    const response = await fetch(`${this.backendBaseUrl}/realtime/session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        language,
      }),
    });

    return this.parseApiResponse<RealtimeSessionResponse>(response);
  }

  private async connectRealtime(session: RealtimeSessionResponse): Promise<void> {
    const localStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    this.localStream = localStream;

    const remoteAudio = new Audio();
    remoteAudio.autoplay = true;
    remoteAudio.setAttribute('playsinline', 'true');
    this.remoteAudio = remoteAudio;

    const peerConnection = new RTCPeerConnection();
    this.peerConnection = peerConnection;

    peerConnection.ontrack = (event) => {
      remoteAudio.srcObject = event.streams[0];
      void remoteAudio.play().catch(() => undefined);
    };

    localStream.getTracks().forEach((track) => {
      peerConnection.addTrack(track, localStream);
    });

    this.dataChannel = peerConnection.createDataChannel('oai-events');
    this.dataChannel.onopen = () => {
      this.dataChannel?.send(
        JSON.stringify({
          type: 'session.update',
          session: {
            instructions: `You are a voice assistant. Always respond in ${this.setupLanguage()}.`,
          },
        }),
      );
    };

    const offer = await peerConnection.createOffer();
    await peerConnection.setLocalDescription(offer);

    const sdpResponse = await fetch('https://api.openai.com/v1/realtime/calls', {
      method: 'POST',
      body: offer.sdp,
      headers: {
        Authorization: `Bearer ${session.clientSecret}`,
        'Content-Type': 'application/sdp',
      },
    });

    if (!sdpResponse.ok) {
      const errorBody = await sdpResponse.text();
      throw new Error(`OpenAI Realtime SDP exchange failed (${sdpResponse.status}): ${errorBody}`);
    }

    const answerSdp = await sdpResponse.text();
    await peerConnection.setRemoteDescription({
      type: 'answer',
      sdp: answerSdp,
    });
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

  private connectRoomSocket(roomId: string): void {
    this.disconnectRoomSocket();

    const wsUrl = new URL(this.backendBaseUrl);
    const protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(`${protocol}//${wsUrl.host}/rooms/ws?room=${encodeURIComponent(roomId)}`);
    this.roomSocket = socket;

    socket.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data as string) as RoomUpdatedSocketEvent | ErrorSocketEvent;
        if (parsed.type === 'error') {
          this.setupError.set(parsed.message);
          return;
        }

        if (parsed.type !== 'room.updated') {
          return;
        }

        this.roomParticipants.set(parsed.room.participants);
        this.roomCapacity.set(parsed.room.capacity);
      } catch {
        this.setupError.set('Received invalid room update event');
      }
    };

    socket.onerror = () => {
      this.setupError.set('Room websocket connection failed');
    };

    socket.onclose = () => {
      if (this.roomSocket === socket) {
        this.roomSocket = null;
      }
    };
  }

  private disconnectRoomSocket(): void {
    if (!this.roomSocket) {
      return;
    }

    this.roomSocket.close();
    this.roomSocket = null;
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
}
