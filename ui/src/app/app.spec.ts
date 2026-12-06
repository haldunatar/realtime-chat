import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { App, conversationSocketUrl } from './app';

describe('App', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [App],
    }).compileComponents();
  });

  it('restores a saved room and reconnects its websocket after a reload', async () => {
    const originalUrl = window.location.href;
    window.history.replaceState({}, '', '/?room=room1');
    window.localStorage.setItem(
      'realtime-chat.room-session',
      JSON.stringify({
        roomId: 'room1',
        participantId: 'user1',
        language: 'turkish',
        shareUrl: 'https://example.com/?room=room1',
      }),
    );
    const sockets: string[] = [];
    const instances: Array<{ onclose: (() => void) | null }> = [];
    class MockWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readonly readyState = MockWebSocket.OPEN;
      onopen: (() => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;

      constructor(url: string) {
        sockets.push(url);
        instances.push(this);
      }

      send(): void {}
      close(): void {}
    }
    vi.stubGlobal('WebSocket', MockWebSocket);

    const fixture = TestBed.createComponent(App);
    try {
      fixture.detectChanges();

      expect(fixture.nativeElement.querySelector('.actions')).toBeTruthy();
      expect(sockets).toEqual([
        `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/conversation/ws?room=room1&participant=user1`,
      ]);

      vi.useFakeTimers();
      instances[0].onclose?.();
      await vi.advanceTimersByTimeAsync(1000);
      expect(sockets).toHaveLength(2);
    } finally {
      fixture.destroy();
      window.history.replaceState({}, '', originalUrl);
      window.localStorage.clear();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('should render title', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('h1')?.textContent).toContain('Two-User Voice Room');
  });

  it('shows a single Turkish join action for a room link and then voice controls', async () => {
    const originalUrl = window.location.href;
    window.history.replaceState({}, '', '/?room=room1');
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({
        roomId: 'room1',
        participantId: 'user2',
        participants: [
          { participantId: 'user1', language: 'dutch' },
          { participantId: 'user2', language: 'turkish' },
        ],
        capacity: 2,
        availableLanguages: ['dutch', 'turkish'],
        shareUrl: 'https://example.com/?room=room1',
      }),
    });
    class MockWebSocket {
      static readonly OPEN = 1;
      readonly readyState = MockWebSocket.OPEN;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;

      send(): void {}
      close(): void {}
    }
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('WebSocket', MockWebSocket);

    const fixture = TestBed.createComponent(App);
    try {
      fixture.detectChanges();

      const joinButton = fixture.nativeElement.querySelector(
        '.join-action',
      ) as HTMLButtonElement;
      expect(joinButton.textContent?.trim()).toBe('Konusmaya katil');
      expect(fixture.nativeElement.querySelector('#language')).toBeNull();
      expect(fixture.nativeElement.querySelector('h1')).toBeNull();
      expect(fixture.nativeElement.querySelectorAll('button')).toHaveLength(1);

      await fixture.componentInstance.joinConversation('turkish');
      fixture.detectChanges();

      expect(fetchMock).toHaveBeenCalledWith(
        '/rooms/room1/join',
        expect.objectContaining({
          body: JSON.stringify({ language: 'turkish' }),
        }),
      );
      expect(
        Array.from(
          fixture.nativeElement.querySelectorAll('.voice-action'),
          (button: HTMLButtonElement) => button.textContent?.trim(),
        ),
      ).toEqual(['Konus', 'Gonder']);
    } finally {
      fixture.destroy();
      window.history.replaceState({}, '', originalUrl);
      vi.unstubAllGlobals();
    }
  });

  it('shows Turkish voice action labels when Turkish is selected', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({
        roomId: 'room1',
        participantId: 'user1',
        participants: [{ participantId: 'user1', language: 'turkish' }],
        capacity: 2,
        availableLanguages: ['dutch', 'turkish'],
        shareUrl: 'https://example.com/?room=room1',
      }),
    }));
    class MockWebSocket {
      static readonly OPEN = 1;
      readonly readyState = MockWebSocket.OPEN;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;

      send(): void {}
      close(): void {}
    }
    vi.stubGlobal('WebSocket', MockWebSocket);

    const fixture = TestBed.createComponent(App);
    try {
      fixture.detectChanges();
      const languageSelect = fixture.nativeElement.querySelector(
        '#language',
      ) as HTMLSelectElement;
      languageSelect.value = 'turkish';
      languageSelect.dispatchEvent(new Event('change'));
      await fixture.componentInstance.createConversation();
      fixture.detectChanges();

      const buttons = Array.from(
        fixture.nativeElement.querySelectorAll('.voice-action'),
      ) as HTMLButtonElement[];
      expect(buttons.map((button) => button.textContent?.trim())).toEqual([
        'Konus',
        'Gonder',
      ]);
      expect(buttons.every((button) => button.classList.contains('voice-action'))).toBe(true);
    } finally {
      fixture.destroy();
      vi.unstubAllGlobals();
    }
  });

  it('uses a secure websocket for HTTPS and encodes participant details', () => {
    expect(conversationSocketUrl('https://example.ngrok-free.dev', 'room/1', 'user&2')).toBe(
      'wss://example.ngrok-free.dev/conversation/ws?room=room%2F1&participant=user%262',
    );
    expect(conversationSocketUrl('http://localhost:4200', 'room1', 'user1')).toBe(
      'ws://localhost:4200/conversation/ws?room=room1&participant=user1',
    );
  });

  it('creates a room and connects to the websocket on the current origin', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({
        roomId: 'room1',
        participantId: 'user1',
        participants: [{ participantId: 'user1', language: 'dutch' }],
        capacity: 2,
        availableLanguages: ['dutch', 'turkish'],
        shareUrl: 'https://example.ngrok-free.dev/?room=room1',
      }),
    });
    const sockets: string[] = [];
    class MockWebSocket {
      static readonly OPEN = 1;
      readonly readyState = MockWebSocket.OPEN;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;

      constructor(url: string) {
        sockets.push(url);
      }

      send(): void {}
      close(): void {}
    }

    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('WebSocket', MockWebSocket);
    const originalUrl = window.location.href;
    const fixture = TestBed.createComponent(App);
    try {
      await fixture.componentInstance.createConversation();

      expect(fetchMock).toHaveBeenCalledWith('/rooms', expect.objectContaining({ method: 'POST' }));
      const expectedProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      expect(sockets).toEqual([
        `${expectedProtocol}//${window.location.host}/conversation/ws?room=room1&participant=user1`,
      ]);
    } finally {
      fixture.destroy();
      window.history.replaceState({}, '', originalUrl);
      vi.unstubAllGlobals();
    }
  });
});
