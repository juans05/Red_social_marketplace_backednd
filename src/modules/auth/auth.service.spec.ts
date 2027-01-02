import { BadRequestException, ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Reflector } from '@nestjs/core';
import * as bcrypt from 'bcrypt';
import { CodePurpose, UserRole, UserStatus } from '@prisma/client';
import { AuthService, isAdult } from './auth.service';
import { CodesService } from './codes.service';
import { RolesGuard } from './guards/roles.guard';
import { seal, totp } from './totp';

const matches = (row: any, where: any = {}) =>
  Object.entries(where).every(([k, v]: [string, any]) =>
    v && typeof v === 'object' && !(v instanceof Date)
      ? ('gt' in v ? row[k] > v.gt : 'lt' in v ? row[k] < v.lt : true)
      : row[k] === v,
  );

// Stand-in en memoria de las tablas que tocan AuthService y CodesService.
function fakePrisma() {
  const db = { users: [] as any[], sessions: [] as any[], codes: [] as any[] };
  const table = (rows: any[], unique?: string) => ({
    findUnique: async ({ where, include }: any) => {
      const r = rows.find((x) => matches(x, where));
      return r && include?.user ? { ...r, user: db.users.find((u) => u.id === r.userId) } : r ?? null;
    },
    findUniqueOrThrow: async ({ where }: any) => rows.find((r) => matches(r, where)),
    findFirst: async ({ where }: any) => rows.filter((r) => matches(r, where)).at(-1) ?? null,
    count: async ({ where }: any) => rows.filter((r) => matches(r, where)).length,
    findMany: async ({ where, take }: any) => rows.filter((r) => matches(r, where)).reverse().slice(0, take),
    aggregate: async ({ where }: any) => ({ _sum: { attempts: rows.filter((r) => matches(r, where)).reduce((n, r) => n + r.attempts, 0) } }),
    create: async ({ data }: any) => {
      // Igual que el @unique de Postgres: un duplicado es P2002.
      if (unique && rows.some((r) => r[unique] === data[unique])) throw new Error(`P2002 ${unique}`);
      const row = { id: `id${rows.length}`, revokedAt: null, usedAt: null, attempts: 0, createdAt: new Date(), ...data };
      rows.push(row);
      return row;
    },
    update: async ({ where, data }: any) => Object.assign(rows.find((r) => matches(r, where)), data),
    updateMany: async ({ where, data }: any) => {
      const hits = rows.filter((r) => matches(r, where));
      hits.forEach((r) => Object.assign(r, data.attempts?.increment ? { attempts: r.attempts + 1 } : data));
      return { count: hits.length };
    },
  });
  const fake = {
    db,
    pushToken: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    user: table(db.users),
    userSession: table(db.sessions, 'tokenHash'),
    verificationCode: table(db.codes),
    // Arreglo de operaciones o transacción interactiva, como en Prisma.
    $transaction: async (ops: any): Promise<any> => (typeof ops === 'function' ? ops(fake) : Promise.all(ops)),
  };
  return fake;
}

const env: Record<string, string> = { JWT_ACCESS_SECRET: 'a', JWT_REFRESH_SECRET: 'r', JWT_REFRESH_EXPIRY: '2d', MFA_ENCRYPTION_KEY: 'k' };
const config = { get: (k: string) => env[k] } as ConfigService;
const PASS = 'Secreta123';

describe('AuthService', () => {
  let prisma: ReturnType<typeof fakePrisma>;
  let codes: { issue: jest.Mock; consume: jest.Mock };
  let mail: { sendCode: jest.Mock; send: jest.Mock };
  let auth: AuthService;
  const login = (extra = {}) => auth.login({ email: 'ana@test.pe', password: PASS, ...extra });

  beforeEach(async () => {
    prisma = fakePrisma();
    prisma.db.users.push({
      id: 'u1', email: 'ana@test.pe', username: 'ana', displayName: 'Ana', roles: [UserRole.VIEWER],
      status: UserStatus.ACTIVE, passwordHash: await bcrypt.hash(PASS, 4), mfaEnabledAt: null, emailVerifiedAt: null,
    });
    codes = { issue: jest.fn().mockResolvedValue('123456'), consume: jest.fn() };
    mail = { sendCode: jest.fn().mockResolvedValue(undefined), send: jest.fn().mockResolvedValue(undefined) };
    auth = new AuthService(prisma as any, new JwtService(), config, codes as any, mail as any);
  });

  it('issues distinct refresh tokens for two logins in the same second', async () => {
    const a = await login();
    const b = await login();
    expect(a.refreshToken).not.toBe(b.refreshToken);
    expect(prisma.db.sessions).toHaveLength(2);
  });

  it('stores the session expiry from JWT_REFRESH_EXPIRY', async () => {
    await login();
    const days = (prisma.db.sessions[0].expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(1.99);
    expect(days).toBeLessThanOrEqual(2);
  });

  it('rotates the refresh token and rejects reuse of the old one', async () => {
    const { refreshToken } = await login();
    const next = await auth.refresh({ refreshToken });
    expect(next.refreshToken).not.toBe(refreshToken);
    await expect(auth.refresh({ refreshToken })).rejects.toThrow(UnauthorizedException);
  });

  it('gives the same answer for unknown email, wrong password and a banned account with a wrong password', async () => {
    prisma.db.users[0].status = UserStatus.BANNED;
    await expect(auth.login({ email: 'nadie@test.pe', password: PASS })).rejects.toThrow('Invalid credentials');
    await expect(login({ password: 'Incorrecta1' })).rejects.toThrow('Invalid credentials');
    await expect(login()).rejects.toThrow('Account is banned');
  });

  it('requires a valid TOTP code when MFA is on, and keeps the MFA flag across refresh', async () => {
    const secret = Buffer.from('12345678901234567890');
    Object.assign(prisma.db.users[0], { mfaEnabledAt: new Date(), mfaSecret: seal(secret, 'k') });
    await expect(login()).rejects.toMatchObject({ response: { code: 'MFA_REQUIRED' } });
    await expect(login({ twoFactorCode: '000000' })).rejects.toMatchObject({ response: { code: 'MFA_INVALID' } });
    const { refreshToken } = await login({ twoFactorCode: totp(secret) });
    await auth.refresh({ refreshToken });
    expect(prisma.db.sessions.map((s) => s.mfa)).toEqual([true, true]);
  });

  it('resets the password only with a valid code and closes every open session', async () => {
    await login();
    codes.consume.mockResolvedValueOnce(false);
    await expect(auth.resetPassword({ email: 'ana@test.pe', code: '111111', password: 'Nueva1234' })).rejects.toThrow(BadRequestException);
    expect(mail.send).not.toHaveBeenCalled();
    codes.consume.mockResolvedValueOnce(true);
    // Quien registró el correo ajeno pudo dejar su MFA puesto: la dueña, al recuperar la cuenta, lo quita.
    Object.assign(prisma.db.users[0], { mfaSecret: 'x', mfaEnabledAt: new Date() });
    await auth.resetPassword({ email: 'ana@test.pe', code: '123456', password: 'Nueva1234' });
    expect(prisma.db.sessions.every((s) => s.revokedAt)).toBe(true);
    expect(prisma.db.users[0].mfaEnabledAt).toBeNull();
    expect(prisma.db.users[0].passwordChangedAt).toBeInstanceOf(Date);
    expect(mail.send).toHaveBeenCalledWith('ana@test.pe', expect.stringContaining('contraseña'), expect.any(String), expect.any(String));
    expect(prisma.pushToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1' } });
    await expect(login()).rejects.toThrow('Invalid credentials');
    await expect(login({ password: 'Nueva1234' })).resolves.toHaveProperty('accessToken');
  });

  it('signs out of every device: sessions, old passes and push notifications', async () => {
    await login();
    await login();
    await auth.logoutAll('u1');
    expect(prisma.db.sessions.every((s) => s.revokedAt)).toBe(true);
    expect(prisma.db.users[0].passwordChangedAt).toBeInstanceOf(Date);
    expect(prisma.pushToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1' } });
  });

  it('answers forgot-password identically for unknown emails and sends nothing', async () => {
    const known = await auth.forgotPassword('ana@test.pe');
    const unknown = await auth.forgotPassword('nadie@test.pe');
    expect(unknown).toEqual(known);
    await new Promise((r) => setImmediate(r));
    expect(mail.sendCode).toHaveBeenCalledTimes(1);
    expect(codes.issue).toHaveBeenCalledWith('u1', CodePurpose.PASSWORD_RESET);
  });

  it('MFA setup asks for the current password', async () => {
    await expect(auth.mfaSetup('u1', PASS)).rejects.toThrow('Verifica tu correo'); // sin correo confirmado no se ata MFA
    prisma.db.users[0].emailVerifiedAt = new Date();
    await expect(auth.mfaSetup('u1', 'otra-clave')).rejects.toThrow(BadRequestException);
    expect((await auth.mfaSetup('u1', PASS)).secret).toBeTruthy();
  });
});

describe('CodesService', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] }));
  afterEach(() => jest.useRealTimers());
  // Cada emisión un minuto después de la anterior, para no chocar con la pausa entre correos.
  const later = <T>(issue: () => Promise<T>) => (jest.setSystemTime(Date.now() + 61_000), issue());

  it('consumes a code once and locks it after 5 wrong attempts', async () => {
    const prisma = fakePrisma();
    const codes = new CodesService(prisma as any);
    const good = (await later(() => codes.issue('u1', CodePurpose.EMAIL_VERIFY)))!;
    expect(await codes.consume('u1', CodePurpose.EMAIL_VERIFY, good)).toBe(true);
    expect(await codes.consume('u1', CodePurpose.EMAIL_VERIFY, good)).toBe(false);

    const next = (await later(() => codes.issue('u1', CodePurpose.EMAIL_VERIFY)))!;
    const wrong = next === '000000' ? '000001' : '000000';
    for (let i = 0; i < 5; i++) expect(await codes.consume('u1', CodePurpose.EMAIL_VERIFY, wrong)).toBe(false);
    expect(await codes.consume('u1', CodePurpose.EMAIL_VERIFY, next)).toBe(false);
  });

  it('invalidates the previous code when a new one is issued', async () => {
    const codes = new CodesService(fakePrisma() as any);
    const first = (await later(() => codes.issue('u1', CodePurpose.PASSWORD_RESET)))!;
    await later(() => codes.issue('u1', CodePurpose.PASSWORD_RESET));
    expect(await codes.consume('u1', CodePurpose.PASSWORD_RESET, first)).toBe(false);
  });

  it('re-issuing codes never lifts the 20 attempts per hour budget', async () => {
    const codes = new CodesService(fakePrisma() as any);
    for (let i = 0; i < 4; i++) {
      const c = (await later(() => codes.issue('u1', CodePurpose.EMAIL_VERIFY)))!;
      for (let j = 0; j < 5; j++) await codes.consume('u1', CodePurpose.EMAIL_VERIFY, c === '000000' ? '000001' : '000000');
    }
    const fresh = (await later(() => codes.issue('u1', CodePurpose.EMAIL_VERIFY)))!;
    expect(await codes.consume('u1', CodePurpose.EMAIL_VERIFY, fresh)).toBe(false);
  });

  it('throttles e-mails without ever leaving the owner without a usable code', async () => {
    const codes = new CodesService(fakePrisma() as any);
    expect(await later(() => codes.issue('u1', CodePurpose.EMAIL_VERIFY))).toBeTruthy();
    expect(await codes.issue('u1', CodePurpose.EMAIL_VERIFY)).toBeNull(); // pausa de 60 s
    let sent = 1;
    for (let i = 0; i < 12; i++) if (await later(() => codes.issue('u1', CodePurpose.EMAIL_VERIFY))) sent++;
    expect(sent).toBe(10); // tope por hora mientras el último código siga sirviendo
    jest.setSystemTime(Date.now() + 16 * 60_000); // el último venció: el dueño puede pedir otro
    expect(await codes.issue('u1', CodePurpose.EMAIL_VERIFY)).toBeTruthy();
  });

  it('never accepts more than 5 attempts even when they arrive at once', async () => {
    const codes = new CodesService(fakePrisma() as any);
    const good = (await later(() => codes.issue('u1', CodePurpose.EMAIL_VERIFY)))!;
    const wrong = good === '000000' ? '000001' : '000000';
    await Promise.all(Array.from({ length: 8 }, () => codes.consume('u1', CodePurpose.EMAIL_VERIFY, wrong)));
    expect(await codes.consume('u1', CodePurpose.EMAIL_VERIFY, good)).toBe(false);
  });
});

describe('RolesGuard', () => {
  const ctx = (user: any) =>
    ({ getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => ({ user }) }) }) as unknown as ExecutionContext;
  const guard = new RolesGuard({ getAllAndOverride: () => [UserRole.ADMIN] } as unknown as Reflector);

  afterEach(() => delete process.env.ADMIN_MFA);

  it('sin ADMIN_MFA=required, ADMIN entra sin MFA pero un VIEWER no', () => {
    expect(guard.canActivate(ctx({ roles: [UserRole.VIEWER] }))).toBe(false);
    expect(guard.canActivate(ctx({ roles: [UserRole.ADMIN], mfa: false }))).toBe(true);
  });

  it('lets ADMIN through only on an MFA session', () => {
    process.env.ADMIN_MFA = 'required';
    expect(guard.canActivate(ctx({ roles: [UserRole.VIEWER] }))).toBe(false);
    expect(() => guard.canActivate(ctx({ roles: [UserRole.ADMIN], mfa: false }))).toThrow(ForbiddenException);
    expect(guard.canActivate(ctx({ roles: [UserRole.ADMIN], mfa: true }))).toBe(true);
  });

  it('requires MFA from moderators too', () => {
    process.env.ADMIN_MFA = 'required';
    const mod = new RolesGuard({ getAllAndOverride: () => [UserRole.MODERATOR, UserRole.ADMIN] } as unknown as Reflector);
    expect(() => mod.canActivate(ctx({ roles: [UserRole.MODERATOR], mfa: false }))).toThrow(ForbiddenException);
    expect(mod.canActivate(ctx({ roles: [UserRole.MODERATOR], mfa: true }))).toBe(true);
  });
});

describe('isAdult (solo mayores de 18)', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  it('cumple 18 hoy: entra', () => expect(isAdult('2008-12-08', now)).toBe(true));
  it('cumple 18 mañana: no entra', () => expect(isAdult('2008-12-09', now)).toBe(false));
  it('adulto y menor claros', () => {
    expect(isAdult('1990-05-01', now)).toBe(true);
    expect(isAdult('2015-01-01', now)).toBe(false);
  });
});
