import { ConfigService } from '@nestjs/config';
import { closeSocketsOnPasswordChange, passwordChanged } from './session-cutoff';
import { JwtStrategy } from './strategies/jwt.strategy';

const CHANGED = new Date('2027-01-01T21:00:00.500Z');
const at = (iso: string) => Math.floor(Date.parse(iso) / 1000); // `iat` del token, en segundos

function strategy(passwordChangedAt: Date | null) {
  const prisma = { user: { findUnique: async () => ({ id: 'u1', status: 'ACTIVE', passwordChangedAt }) } };
  return new JwtStrategy({ get: () => 'secreto' } as unknown as ConfigService, prisma as never);
}

describe('pases de antes del cambio de contraseña', () => {
  it('rejects an access token issued before the password changed', async () => {
    await expect(strategy(CHANGED).validate({ sub: 'u1', iat: at('2027-01-01T20:59:00Z') })).rejects.toThrow('Session expired');
  });

  it('accepts a token issued right after the change (same second) and hides the date', async () => {
    const user = await strategy(CHANGED).validate({ sub: 'u1', iat: at('2027-01-01T21:00:00Z') });
    expect(user).not.toHaveProperty('passwordChangedAt');
  });

  it('accepts any token when the password was never changed', async () => {
    await expect(strategy(null).validate({ sub: 'u1', iat: 1 })).resolves.toHaveProperty('id', 'u1');
  });
});

describe('conexiones abiertas al cambiar la contraseña', () => {
  it('closes only the sockets of that account', () => {
    const socket = (userId: string) => ({ data: { userId }, disconnect: jest.fn() });
    const mine = socket('u1');
    const other = socket('u2');
    closeSocketsOnPasswordChange({ sockets: new Map([['a', mine], ['b', other]]) } as never, (s) => s.data.userId);
    passwordChanged.emit('changed', 'u1');
    expect(mine.disconnect).toHaveBeenCalledWith(true);
    expect(other.disconnect).not.toHaveBeenCalled();
    passwordChanged.removeAllListeners();
  });
});
