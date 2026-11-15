import { Component, OnDestroy, computed, signal } from '@angular/core';

@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App implements OnDestroy {
  protected readonly status = signal<'idle' | 'connecting' | 'connected' | 'error'>('idle');
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly canStart = computed(() => this.status() === 'idle' || this.status() === 'error');
  protected readonly canStop = computed(
    () => this.status() === 'connecting' || this.status() === 'connected',
  );

  private readonly backendBaseUrl = 'http://localhost:3000';
  private peerConnection: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  private dataChannel: RTCDataChannel | null = null;
  private remoteAudio: HTMLAudioElement | null = null;

  async startConversation(): Promise<void> {
    if (!this.canStart()) {
      return;
    }

    this.errorMessage.set(null);
    this.status.set('connecting');

    try {
      const session = await this.fetchRealtimeSession();
      await this.connectRealtime(session);
      this.status.set('connected');
    } catch (error) {
      this.stopConversation();
      this.status.set('error');
      this.errorMessage.set(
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
    this.stopConversation();
  }

  private async fetchRealtimeSession(): Promise<RealtimeSessionResponse> {
    const response = await fetch(`${this.backendBaseUrl}/realtime/session`, {
      method: 'POST',
    });

    if (!response.ok) {
      const errorBody = await response.text();
      throw new Error(`Backend session request failed (${response.status}): ${errorBody}`);
    }

    return (await response.json()) as RealtimeSessionResponse;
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
            instructions: 'You are a voice assistant. Always respond in English.',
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
}

interface RealtimeSessionResponse {
  clientSecret: string;
  model: string;
  voice: string;
  expiresAt: number | null;
}
