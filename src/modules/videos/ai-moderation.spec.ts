import { decide, frameTimes, mutedUrl, songAudioUrl } from './ai-moderation.service';

describe('mutedUrl', () => {
  const url = 'https://res.cloudinary.com/c/video/upload/q_auto,vc_auto/v1/tapza/prod/v1.mp4';
  it('drops the audio track', () => expect(mutedUrl(url)).toBe('https://res.cloudinary.com/c/video/upload/ac_none/q_auto,vc_auto/v1/tapza/prod/v1.mp4'));
  it('is idempotent', () => expect(mutedUrl(mutedUrl(url))).toBe(mutedUrl(url)));
});

describe('songAudioUrl', () => {
  it('long videos send only the first 20 s', () =>
    expect(songAudioUrl('c', 'tapza/prod/v1', 45)).toBe('https://res.cloudinary.com/c/video/upload/eo_20/tapza/prod/v1.mp3'));
  it('short videos send everything', () => expect(songAudioUrl('c', 'v1', 12)).toBe('https://res.cloudinary.com/c/video/upload/v1.mp3'));
});

describe('decide', () => {
  it('clean frames publish', () => expect(decide({ sexual: 0.01, violence: 0.4 })).toEqual({ flags: [], doubtful: false }));
  it('sure scores go to human review without asking Claude', () =>
    expect(decide({ sexual: 0.9, 'violence/graphic': 0.5 })).toEqual({ flags: ['IA_SEXUAL'], doubtful: false }));
  it('middle scores ask Claude', () => expect(decide({ sexual: 0.5 })).toEqual({ flags: [], doubtful: true }));
});

describe('frameTimes', () => {
  it('every 3 s for short videos', () => expect(frameTimes(10)).toEqual([0, 3, 6, 9]));
  it('about 60 frames for the 5-minute maximum', () => expect(frameTimes(300)).toHaveLength(60));
  it('at least one frame', () => expect(frameTimes(0)).toEqual([0]));
});
