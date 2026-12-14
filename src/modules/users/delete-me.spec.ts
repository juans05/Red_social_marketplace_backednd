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
      store: { updateMany: (a: any) => a, findMany: async () => [{ selfieDocId: 'kyc/selfie', businessPhotoIds: ['kyc/local'] }] },
      community: { updateMany: (a: any) => a },
      storeMember: { deleteMany: (a: any) => a },
      $executeRaw: () => 'reasignar presentadores',
      $transaction: jest.fn(async (ops: any[]) => ops),
    };
    const cloudinary = { destroy: jest.fn() };
    const payouts = { closeAccount: jest.fn() };
    return { svc: new UsersService(prisma, cloudinary as any, payouts as any), prisma, updates, cloudinary, payouts };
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
    const { svc, prisma, updates, payouts } = await setup();
    await svc.deleteMe('u1', 'Clave123');
    expect(payouts.closeAccount).toHaveBeenCalledWith('u1'); // retiro final antes de borrar
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(updates[0].data).toMatchObject({ status: UserStatus.DELETED, email: expect.stringMatching(/^eliminado-[0-9a-f-]{36}@liveza\.invalid$/), avatarUrl: null, phone: null });
  });

  it('borra la selfie con DNI y las fotos de verificación de la tienda', async () => {
    const { svc, prisma, cloudinary } = await setup();
    await svc.deleteMe('u1', 'Clave123');
    const ops = await prisma.$transaction.mock.results[0].value;
    expect(ops).toContainEqual(expect.objectContaining({ data: expect.objectContaining({ selfieDocId: null, businessPhotoIds: [] }) }));
    expect(cloudinary.destroy.mock.calls).toEqual([['image', 'kyc/selfie', 'authenticated'], ['image', 'kyc/local', 'authenticated']]);
  });
});
