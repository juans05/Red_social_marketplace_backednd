# Retos en vivo — diseño

Fecha: 2026-12-10 · Estado: para revisión del dueño del producto

## Para qué

Ventigo tiene tres perfiles: **observador** (mira, regala, lanza retos, compra), **retador** (cumple retos en vivo y gana dinero) y **vendedor**. Los retos son lo que hace volver a la gente: el observador se divierte poniendo a prueba a alguien, el retador gana plata y sube de nivel, y Ventigo crece porque cada reto atrae gente a un LIVE.

Éxito para el lanzamiento (2 de febrero de 2027): en la primera semana hay retos todos los días, aunque todavía haya pocos observadores. Por eso Ventigo también lanza retos.

## Metas y lo que NO es

- **Meta:** dos tipos de reto que funcionen de punta a punta con plata real: retos de observadores (pozo de monedas) y retos de Ventigo (premio por alcance).
- **No es:** una apuesta. Nadie gana nada si el retador falla; solo se le devuelven sus monedas. Nadie puede poner monedas a que el retador «no cumpla».
- **No es (por ahora):** retar a alguien que no está en vivo, con bandeja de entrada y vencimientos. Se agrega después si la gente lo pide.
- **Sería un fracaso aunque funcione:** retos peligrosos al aire, gente que cobra premios con cuentas falsas, o que Ventigo pierda plata en cada reto.

## Decisiones del dueño (no cambiar sin preguntar)

1. Cualquier observador puede lanzar un reto. Ventigo también lanza retos.
2. El retador siempre acepta o rechaza.
3. El retador marca «cumplido» él mismo; nadie lo revisa antes. Quien crea que hizo trampa, lo reporta.
4. Si el retador se rinde, las monedas vuelven a quien las puso.
5. El retador se lleva el **100% del pozo, después del IGV y la comisión de la pasarela** (≈ S/ 0,08 por moneda). Ventigo no gana con los pozos.
6. **No hay pago por observadores.** Los observadores solo aportan pagando: monedas al pozo o regalos (los regalos siguen como hoy: 50%).
7. Para retos intermedios y avanzados hay que tener cierta cantidad de seguidores.
8. Los retos de Ventigo pagan según cuánta gente mira (la meta de vistas la pone Ventigo).

## Enfoques considerados

| | Qué es | Por qué sí / no |
|---|---|---|
| **A. Retos de observadores solo dentro del LIVE** (elegido) | El observador que está mirando al retador lanza el reto ahí mismo; se acepta y se cumple en ese LIVE | Reusa el tiempo real que ya hay (juegos, regalos, chat). Todo pasa frente a todos: fácil de moderar. Llega al 2 de febrero |
| B. Bandeja de retos para cualquier momento | Retas a alguien aunque no esté en vivo; lo cumple en su próximo LIVE | Casi duplica el trabajo (bandeja, avisos, vencimientos, devoluciones). Para después |
| **Retos de Ventigo en una lista** (elegido, aparte de A) | Ventigo publica retos en «Retos de Ventigo»; el retador acepta y lo cumple en su LIVE | Ventigo no está mirando ningún LIVE, así que sus retos necesitan una lista |

## Cómo funciona

### Reto de observador (dentro de un LIVE)

1. El retador sale en vivo con **«Acepto retos»** prendido (opción del LIVE, como «Separar comentando»). Solo así aparece el botón «Retar» a quien mira.
2. El observador toca **Retar**, escribe el reto (5 a 100 letras) y pone monedas (mínimo 50). Las monedas se descuentan al instante y quedan **guardadas** (no son de nadie todavía).
3. Al retador le aparece la tarjeta. Tiene **2 minutos** para aceptar; si no, se rechaza solo.
   ```
   ┌──────────────────────────────┐
   │ ANA TE RETA · 50 sentadillas │
   │ Pozo: 300 monedas            │
   │ [Aceptar]        [Ahora no]  │
   └──────────────────────────────┘
   ```
4. Si acepta, todos ven la tarjeta del reto sobre el video con el pozo, y cualquier observador puede **sumar** monedas (mínimo 10).
5. El retador lo hace en vivo y toca **«Cumplido»** o **«Me rindo»**.
   - Cumplido → el pozo pasa al retador como puntos (en espera 14 días, igual que los regalos).
   - Me rindo, rechazado, no respondió, o el LIVE terminó sin resolverlo → cada quien recupera sus monedas.
6. Un reto a la vez por LIVE: mientras haya uno pendiente o aceptado, no se puede lanzar otro.

### Reto de Ventigo (lista + premio por alcance)

1. El equipo crea el reto desde la app (sección de administración, como los retiros): título, descripción, nivel, **escalones de premio** (p. ej. 100 observadores → S/ 5; 500 → S/ 20; 1.000 → S/ 50), **cupos** (p. ej. 30 retadores) y **fecha límite**.
2. Aparece en **«Retos de Ventigo»** para los retadores que cumplen el nivel. El retador lo acepta (ocupa un cupo).
3. En su LIVE (con «Acepto retos» prendido) toca **«Empezar reto de Ventigo»**. Desde ahí se cuentan observadores; tiene hasta **30 minutos**.
4. Toca «Cumplido» o «Me rindo». Si cumple, cobra el escalón más alto alcanzado (en puntos, 14 días en espera). Si no llegó al primer escalón, no cobra pero el reto queda cumplido para su nivel.
5. Si no lo hace antes de la fecha límite, el cupo se libera.

**Quién cuenta como observador:** cuenta registrada con correo verificado, que no es el retador, que mira al menos 60 segundos durante el reto. Cada cuenta cuenta una sola vez. Los que miran sin cuenta no cuentan.

### Niveles

**Nivel del reto** (lo da el tamaño del pozo; los de Ventigo lo trae puesto):

| Nivel | Pozo | Para recibirlo |
|---|---|---|
| Básico | hasta 500 monedas | cualquier retador |
| Intermedio | 501 a 5.000 | 100 seguidores y nivel de retador 2 |
| Avanzado | más de 5.000 | 1.000 seguidores y nivel de retador 4 |

Si un pozo pasa el límite del retador (al lanzarlo o al sumar), se rechaza ese aporte con «Este retador todavía no recibe retos de este nivel».

**Nivel del retador** (lo dan los retos cumplidos): 1 = 0; 2 = 3; 3 = 10; 4 = 25; 5 = 50. Se ve como insignia en su perfil y en «En vivo ahora», y abre los retos más grandes.

## Plata

- 10 monedas = S/ 1 con IGV. Neto después del IGV y la pasarela ≈ S/ 0,08 por moneda.
- Un punto vale S/ 0,05 → el pozo se paga a **1,6 puntos por moneda** (redondeado hacia abajo sobre el total del pozo). Constante en código, junto a `POINT_SOLES`.
- Premio de Ventigo: soles ÷ 0,05 = puntos (S/ 5 = 100 puntos). Sale del bolsillo de Ventigo.
- Retiro igual que hoy: desde S/ 380, con DNI.
- Todo movimiento va al libro `WalletEntry` con `idempotencyKey`: guardar monedas, devolverlas y pagar el pozo nunca se duplican, aunque se repita la petición.

## Seguridad y reglas de Google Play

- Reglas de retos publicadas (en «Monedas y regalos» y Normas): prohibido lo peligroso (comer o beber cosas dañinas, autolesiones, alturas, fuego, armas, conducir), lo sexual, lo que humilla a otros y lo ilegal.
- El texto del reto pasa por el mismo filtro de palabras que el chat. El retador puede rechazar cualquier reto sin dar explicación.
- Cualquiera puede **reportar un reto** (al lanzarlo o el «cumplido»). El equipo puede **anular** un reto: si los puntos aún están en espera, se quitan y las monedas vuelven.
- Los 14 días de espera son lo que permite revertir trampas.
- No es apuesta: no hay azar ni se gana con el fracaso de otro.

## Qué se construye

**Backend (NestJS + Prisma, migración aditiva nueva):**
- Tablas: `Challenge` (tipo observador/Ventigo, texto, nivel, estado, LIVE, retador, lanzador, fechas), `ChallengeStake` (quién puso cuántas monedas), `PlatformChallenge` (los de Ventigo: escalones, cupos, fecha límite) y `ChallengeView` (quién miró y cuántos segundos).
- `WalletEntryType` nuevos: `CHALLENGE_STAKE` (−monedas), `CHALLENGE_REFUND` (+monedas), `CHALLENGE_PRIZE` (+puntos).
- Opción del LIVE `acceptsChallenges` (va en `settings`, sin migración).
- Eventos del socket: `challenge` (nuevo, aceptado, sumó, resuelto). El conteo de observadores usa el `join` que ya existe.
- El barrido que ya corre (`sweep`) resuelve retos vencidos (sin respuesta en 2 min, LIVE terminado, 30 min de Ventigo).
- Endpoints de administración: crear y cerrar retos de Ventigo, anular un reto.

**App (Flutter):**
- Botón **Retar** para quien mira; tarjeta del reto sobre el video; botón **Sumar**.
- Para el retador: tarjeta para aceptar/rechazar, botones Cumplido / Me rindo, opción «Acepto retos».
- Pantalla **Retos de Ventigo** y nivel del retador en su perfil.
- Administración: crear retos de Ventigo y anular retos.

**Web y textos legales:**
- Página de lanzamiento: quitar «Te quedas con el 50%» y «Ganas por observadores»; poner el 100% del pozo y los retos de Ventigo.
- «Monedas y regalos» y Normas: sección de retos con las reglas de arriba.

## Decisiones que tomé yo (revisables)

- Mínimo 50 monedas para lanzar y 10 para sumar.
- 2 minutos para aceptar; 30 minutos para un reto de Ventigo.
- Un reto a la vez por LIVE.
- Límites de niveles (500 / 5.000 monedas; 100 / 1.000 seguidores; niveles de retador 3, 10, 25, 50 retos).
- «Seguidores» cuenta a quien te sigue; los amigos ya están dentro porque se siguen entre ustedes.
- Observador válido = cuenta con correo verificado, 60 segundos mirando.
- Pozo pagado como puntos con 14 días de espera, igual que los regalos.
- El retador necesita «Acepto retos» prendido para que lo reten.

## Para quien lo construya

- Valores exactos de la pantalla y textos de la app (siguiendo el estilo actual de `live.dart`).
- Índices de las tablas y nombres de campos.
- Cómo mostrar el nivel en la insignia (puede reusar `LevelAvatar` de comunidades).
