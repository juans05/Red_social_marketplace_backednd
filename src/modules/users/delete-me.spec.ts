import { BadRequestException, ConflictException } from '@nestjs/common';
import { UserStatus } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { UsersService } from './users.service';

describe('UsersService.deleteMe', () => {
  const setup = async (openOrders = 0, lives = 0) => {
    const updates: any[] = [];
    const prisma: any = {
      user: { findUniqueOrThrow: async () => ({ passwordHash: await bcrypt.hash('Clave123', 4) }), update: (a: any) => (updates.push(a), a) },
      order: { count: async () => openOrders },
      liveSession: { count: async () => lives },
      userSession: { updateMany: (a: any) => a },
      pushToken: { deleteMany: (a: any) => a },
      store: { updateMany: (a: any) => a },
      community: { updateMany: (a: any) => a },
      $transaction: jest.fn(async (ops: any[]) => ops),
    };
    return { svc: new UsersService(prisma, {} as any), prisma, updates };
  };

  it('pide la contraseña correcta', async () => {
    const { svc, prisma } = await setup();
    await expect(svc.deleteMe('u1', 'otra')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('no deja pedidos pagados sin entregar ni un LIVE abierto', async () => {
    await expect((await setup(2)).svc.deleteMe('u1', 'Clave123')).rejects.toBeInstanceOf(ConflictException);
    await expect((await setup(0, 1)).svc.deleteMe('u1', 'Clave123')).rejects.toBeInstanceOf(ConflictException);
  });

  it('anonimiza el perfil y cierra todo en una transacción', async () => {
    const { svc, prisma, updates } = await setup();
    await svc.deleteMe('u1', 'Clave123');
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(updates[0].data).toMatchObject({ status: UserStatus.DELETED, email: expect.stringMatching(/^eliminado-[0-9a-f-]{36}@liveza\.invalid$/), avatarUrl: null, phone: null });
  });
});
