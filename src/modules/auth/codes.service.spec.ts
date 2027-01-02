import { CodePurpose } from '@prisma/client';
import { CodesService } from './codes.service';

function setup() {
  const rows: { createdAt: Date; usedAt: Date | null; expiresAt: Date; attempts: number }[] = [];
  const newest = () => [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const tx = {
    user: { updateMany: async () => ({}) },
    verificationCode: {
      findFirst: async () => newest()[0] ?? null,
      findMany: async ({ take }: { take: number }) => newest().slice(0, take),
      count: async () => 0,
      updateMany: async () => ({}),
      create: async ({ data }: any) => void rows.push({ ...data, createdAt: new Date(), usedAt: null, attempts: 0 }),
    },
  };
  return new CodesService({ $transaction: (f: any) => f(tx) } as never);
}

describe('códigos de recuperación', () => {
  afterEach(() => jest.useRealTimers());

  it('after 3 requests in a row, waits 2 hours from the third one', async () => {
    jest.useFakeTimers({ now: new Date('2027-01-01T10:00:00Z') });
    const codes = setup();
    const ask = (purpose: CodePurpose = CodePurpose.PASSWORD_RESET) => codes.issue('u', purpose);
    const minutes = (n: number) => jest.advanceTimersByTime(n * 60_000);
    for (let i = 0; i < 3; i++) {
      expect(await ask()).toMatch(/^\d{6}$/);
      minutes(2);
    }
    expect(await ask()).toBeNull();
    minutes(115); // casi 2 horas después del tercero
    expect(await ask()).toBeNull();
    minutes(5);
    expect(await ask()).toMatch(/^\d{6}$/);
  });

  it('does not limit the email verification codes the same way', async () => {
    jest.useFakeTimers({ now: new Date('2027-01-01T10:00:00Z') });
    const codes = setup();
    for (let i = 0; i < 4; i++) {
      expect(await codes.issue('u', CodePurpose.EMAIL_VERIFY)).not.toBeNull();
      jest.advanceTimersByTime(120_000);
    }
  });
});
