import { decide, frameTimes } from './ai-moderation.service';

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
