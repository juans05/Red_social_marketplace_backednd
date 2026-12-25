// Catálogo de regalos (bosquejo «Monedas y regalos»). 10 monedas = S/ 1.
// Cada moneda regalada es 1 punto para quien transmite, y 1 punto = S/ 0,05: el 50 % de lo pagado.
export const GIFTS = [
  { id: 'rosa', name: 'Rosa', emoji: '🌹', coins: 1 },
  { id: 'corazon', name: 'Corazón', emoji: '❤️', coins: 5 },
  { id: 'estrella', name: 'Estrella', emoji: '⭐', coins: 10 },
  { id: 'regalo', name: 'Regalo', emoji: '🎁', coins: 50 },
  { id: 'corona', name: 'Corona', emoji: '👑', coins: 100 },
  { id: 'rayo', name: 'Rayo', emoji: '⚡', coins: 200 },
  { id: 'escudo', name: 'Escudo', emoji: '🛡️', coins: 300 },
  { id: 'trofeo', name: 'Trofeo', emoji: '🏆', coins: 500 },
] as const;
export const GIFT_COUNTS = [1, 5, 10];
export const POINT_SOLES = 0.05;
