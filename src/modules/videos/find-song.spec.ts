import { AiModerationService } from './ai-moderation.service';

describe('AiModerationService.findSong', () => {
  const make = (token?: string) => new AiModerationService({} as never, { get: (k: string) => (k === 'AUDD_API_TOKEN' ? token : k === 'CLOUDINARY_CLOUD_NAME' ? 'demo' : undefined) } as never);
  const answer = (body: unknown) => jest.spyOn(global, 'fetch').mockResolvedValue({ status: 200, json: async () => body } as Response);
  afterEach(() => jest.restoreAllMocks());

  it('devuelve la canción reconocida', async () => {
    answer({ status: 'success', result: { artist: 'A', title: 'B' } });
    expect(await make('t').findSong('v', 30)).toBe('A – B');
  });

  it('null si no hay canción, si AudD falla o si no hay clave', async () => {
    const fetch = answer({ status: 'success', result: null });
    expect(await make('t').findSong('v', 30)).toBeNull();
    fetch.mockRejectedValue(new Error('caído'));
    expect(await make('t').findSong('v', 30)).toBeNull();
    fetch.mockClear();
    expect(await make().findSong('v', 30)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
