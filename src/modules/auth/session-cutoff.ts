import { EventEmitter } from 'events';
import type { Namespace, Socket } from 'socket.io';

// Al cambiar la contraseña dejan de servir los pases y las conexiones de antes.
// ponytail: aviso en memoria de esta instancia; con más de una réplica, publicarlo por Redis.
export const passwordChanged = new EventEmitter();

// `iat` viene en segundos: un pase del mismo segundo del cambio es el del nuevo inicio de sesión.
export const staleToken = (iat: number | undefined, changedAt: Date | null | undefined) =>
  !!changedAt && (iat ?? 0) < Math.floor(changedAt.getTime() / 1000);

export function closeSocketsOnPasswordChange(server: Namespace, userOf: (socket: Socket) => string | undefined) {
  passwordChanged.on('changed', (userId: string) => {
    for (const socket of server.sockets.values()) if (userOf(socket) === userId) socket.disconnect(true);
  });
}
