import { RoomsService } from './rooms.service';

describe('RoomsService', () => {
  const originalPublicUiOrigin = process.env.PUBLIC_UI_ORIGIN;

  afterEach(() => {
    if (originalPublicUiOrigin === undefined) {
      delete process.env.PUBLIC_UI_ORIGIN;
    } else {
      process.env.PUBLIC_UI_ORIGIN = originalPublicUiOrigin;
    }
  });

  it('uses the deployed UI origin for share links by default', () => {
    delete process.env.PUBLIC_UI_ORIGIN;

    const result = new RoomsService().createRoom('dutch');

    expect(result.shareUrl).toBe(
      `https://realtime-chat-2erc.onrender.com/?room=${result.roomId}`,
    );
  });

  it('allows the public UI origin to be configured', () => {
    process.env.PUBLIC_UI_ORIGIN = 'https://chat.example.com';

    const result = new RoomsService().createRoom('dutch');

    expect(result.shareUrl).toBe(
      `https://chat.example.com?room=${result.roomId}`,
    );
  });
});
