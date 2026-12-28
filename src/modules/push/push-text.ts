// Texto de la notificación push. Es el mismo que muestra la app en Avisos (social.dart, NotificationsScreen._text).
type P = Record<string, unknown>;

const ORDER: Record<string, string> = {
  PENDING_PAYMENT: 'Hay un pedido esperando pago',
  PAYMENT_UNDER_REVIEW: 'Recibiste un comprobante para revisar',
  PAID: 'La tienda confirmó tu pago',
  PROCESSING: 'La tienda está preparando tu pedido',
  SHIPPED: 'Tu pedido va en camino o está listo para recoger',
  FULFILLED: 'Tu pedido fue entregado',
  CANCELLED: 'Un pedido fue cancelado',
};

const reason = (p: P) => (p.reason ? `: ${p.reason}` : '');

export function pushText(type: string, p: P): { title: string; body: string } {
  switch (type) {
    case 'NEW_FOLLOWER':
      return { title: 'Nuevo seguidor', body: `@${p.username} empezó a seguirte` };
    case 'COMMENT':
      return p.reply
        ? { title: 'Nueva respuesta', body: `@${p.username} respondió tu comentario` }
        : { title: 'Nuevo comentario', body: `@${p.username} comentó tu video` };
    case 'LIVE_STARTED': {
      const who = p.host ? `@${p.host}` : 'Alguien que sigues';
      const to = p.audience === 'FRIENDS' ? ' para amigos' : p.audience === 'CLOSE_FRIENDS' ? ' para súper amigos' : '';
      return { title: `${who} está en vivo${to}`, body: String(p.title ?? 'Entra a mirar') };
    }
    case 'ORDER_UPDATED':
      return { title: 'Tu pedido', body: ORDER[String(p.status)] ?? 'Tu pedido cambió de estado' };
    case 'MODERATION':
      if (p.decision === 'APPROVED') {
        return { title: 'Tu video', body: p.limited ? 'Tu video se publicó con alcance limitado (solo perfil y seguidores)' : 'Tu video fue aprobado y ya está publicado' };
      }
      return { title: 'Tu video fue retirado', body: `${p.note ?? ''}${p.suspended ? '. Tu cuenta fue suspendida.' : ''}` };
    case 'SYSTEM':
      switch (p.kind) {
        case 'LIVE_SCHEDULED':
          return { title: `@${p.host} programó un LIVE`, body: String(p.title) };
        case 'LIVE_REMINDER':
          return p.mine
            ? { title: 'Tu LIVE empieza en 10 minutos', body: String(p.title) }
            : { title: `@${p.host} empieza pronto`, body: String(p.title) };
        case 'HOLD_EXPIRING':
          return { title: 'Tu bolsa está por vencer', body: 'Te quedan menos de 5 minutos para pagar lo que separaste' };
        case 'PAY_EXPIRING':
          return { title: 'Tu pedido está por vencer', body: 'Te quedan menos de 10 minutos para subir tu comprobante' };
        case 'AD':
          return { title: 'Publicidad', body: String(p.message) };
        case 'COMMUNITY_PAYMENT_PENDING':
          return { title: 'Tu comunidad', body: 'Tienes un pago de membresía por revisar' };
        case 'COMMUNITY_PAYMENT_CULQI':
          return { title: 'Tu comunidad', body: 'Recibiste un pago de membresía con tarjeta o Yape' };
        case 'COMMUNITY_PAYMENT_APPROVED':
          return { title: 'Membresía activa', body: 'Ya tienes acceso a la comunidad por 30 días' };
        case 'COMMUNITY_PAYMENT_REJECTED':
          return { title: 'Membresía', body: `Rechazaron tu pago de membresía${reason(p)}` };
        case 'CHALLENGE_VOID':
          return { title: 'Anulamos un reto', body: `«${p.text}»: quitamos los puntos y devolvimos las monedas${reason(p)}` };
        case 'COINS_PAID':
          return { title: '¡Listo!', body: `Ya tienes ${p.coins} monedas` };
        case 'VIDEO_MUTED':
          return { title: 'Tu video se publicó sin sonido', body: `Tenía música con derechos (${p.song})` };
        case 'STORE_VERIFICATION':
          return p.status === 'APPROVED'
            ? { title: '¡Tu tienda fue aprobada!', body: 'Ya puedes hacer LIVE de venta' }
            : { title: 'Tu tienda', body: `No fue aprobada para vender en vivo${reason(p)}` };
      }
  }
  return { title: 'Ventigo', body: 'Tienes una notificación nueva' };
}
