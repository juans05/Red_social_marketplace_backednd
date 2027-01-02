import { EventEmitter } from 'events';
import type { Namespace, Socket } from 'socket.io';

// Al cambiar la contraseña o cerrar sesión en todos los dispositivos dejan de servir los pases y las conexiones de antes.
// La hora del corte se guarda en `User.passwordChangedAt`.
// ponytail: aviso en memoria de esta instancia; con más de una réplica, publicarlo por Redis.
export const signedOut = new EventEmitter();

// `iat` viene en segundos: un pase del mismo segundo del cambio es el del nuevo inicio de sesión.
export const staleToken = (iat: number | undefined, changedAt: Date | null | undefined) =>
  !!changedAt && (iat ?? 0) < Math.floor(changedAt.getTime() / 1000);

export function closeSocketsOnSignOut(server: Namespace, userOf: (socket: Socket) => string | undefined) {
  signedOut.on('changed', (userId: string) => {
    for (const socket of server.sockets.values()) if (userOf(socket) === userId) {
      socket.emit('unauthorized'); // la app intenta renovar, no puede y sale de la sesión
      socket.disconnect(true);
    }
  });
}
