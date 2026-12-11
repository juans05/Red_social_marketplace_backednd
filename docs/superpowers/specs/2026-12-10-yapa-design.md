# Yapa del LIVE: diseño corto (aprobado el 2026-12-10)

## Por qué
El usuario decidió juntar los retos con las tiendas: el reto hace que la gente se quede mirando y la tienda hace que compre. La «Yapa» es la forma peruana de hacerlo, y no se parece a las metas de regalos de TikTok porque la meta se llena con **pedidos**, no con monedas.

## Qué es
La vendedora pone una meta y un premio: «Llegando a 30 pedidos, yapa para todos: un scrunchie gratis». Todos en el LIVE ven la barra (21/30), y cada «mío» la empuja. El premio es texto libre: un producto de regalo, un descuento o un reto («canto un vals en el micro»).

## Enfoques considerados
- **A. Meta por pedidos (elegido):** no mueve dinero, así que no hay fraude ni temas con Play. Se arma sobre lo que ya existe.
- B. Retos con monedas a la vendedora: queda para después. El diseño está en `2026-12-10-retos-design.md`.
- C. A y B juntas: el doble de trabajo antes del lanzamiento.

## Diseño
- **Datos:** dos opciones más en `LiveSession.settings` (JSON, sin migración):
  - `yapaGoal`: entero de 0 a 999. 0 = sin yapa.
  - `yapaPrize`: texto de hasta 80 caracteres, que pasa por el filtro de palabras.
  - Se cambian con el mismo `PATCH /lives/:id/settings`. Solo cuentan en un LIVE de tienda (COMMERCE).
- **Qué cuenta:** los separados de este LIVE que no se deshicieron (estado distinto de CANCELLED). Uno que vence sin pagar sigue contando: la barra solo baja con «Deshacer».
- **Tiempo real:**
  - `GET /lives/:id` devuelve `yapaCount`.
  - Después de cada separado o «Deshacer» se emite `yapa {count}` a la sala, solo si hay meta.
- **App, quien mira:** una barra bajo la oferta relámpago con el texto «🎁 YAPA · Llegando a N pedidos: premio» y el avance. Al llegar a la meta cambia a «¡Yapa desbloqueada!».
- **App, quien transmite:** la ve igual que el público. La pone antes de empezar (pantalla de crear) o en pleno LIVE (menú ⋯ → Yapa). Para quitarla, la meta se pone en 0.
- **Entrega del premio:** la hace la vendedora a mano, en sus pedidos. Ventigo no aplica descuentos solos.

## Decisiones mías (para revisar)
- Meta por total del LIVE. Si quiere otra yapa, sube la meta (por ejemplo, de 30 a 60).
- Sin índice nuevo en `holds.liveSessionId`: las cifras de quien transmite ya consultan así. Se agrega si crece.
- La web no cambia todavía. El texto de retos y el 50% se corrige aparte.
