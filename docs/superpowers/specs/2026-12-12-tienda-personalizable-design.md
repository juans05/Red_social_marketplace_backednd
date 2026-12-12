# Tienda personalizable: diseño (aprobado el 2026-12-12)

Boceto revisado por el usuario: https://claude.ai/artifact/BaYHUQmsntWazqvfun8jhq (pantallas 1 a 4).

## Por qué
La página de la tienda es lo que el comprador ve antes de separar. Hoy solo muestra el nombre, la foto personal de la dueña y los productos. La vendedora necesita que se vea como **su marca** (portada, logo, color) y que el comprador encuentre sin preguntar **cómo paga, cómo le llega, cuándo atienden y qué pasa si quiere cambiar**. Cada pregunta que se responde sola es una venta que no se enfría en WhatsApp.

Pedido del usuario: **todo debe ser configurable por la vendedora**, y debe pesar poco (mucha gente usa datos prepago).

## Objetivos
- La vendedora cambia apariencia (portada, logo, color, destacados) e información (qué se muestra, horario, cambios, preguntas, pestañas, mensaje de WhatsApp) desde su Panel.
- El comprador ve una tienda clara, igual de fácil de usar en todas las tiendas.
- Abrir una tienda con portada y logo no gasta más que hoy por encima de ~100 KB.

## No objetivos (quedan para después)
- LIVE programado («Próximo LIVE · Avísame»): es el paquete aparte (1 + 3 + 5). Aquí solo se muestra «EN VIVO ahora» si la tienda está transmitiendo.
- El color de la tienda dentro del LIVE (barra de la Yapa, etc.).
- Robot de WhatsApp conectado a Meta.
- Redes sociales, ubicación con mapa, reseñas destacadas en la portada.
- Efectivo o transferencia como forma de pago: el pago de hoy es Yape/Plin con comprobante; mostrar otras formas sería prometer algo que la app no hace.

## Anti-objetivos (sería un fracaso aunque funcione)
- Que una tienda se vuelva ilegible (amarillo sobre blanco) o que «Separar» y la Bolsa cambien de lugar o de color.
- Que el comprador vea la vida personal de la vendedora (amigos, familia) sin que ella lo active.
- Insignias que la vendedora pueda inventar.
- Textos de la tienda que prometan menos que la ley (por ejemplo, «no devolvemos dinero» para un producto fallado).

## Enfoques considerados
- **A. Columnas para lo visual + un JSON `profile` para la información (elegido).** Portada, color y destacados se usan en muchas pantallas y se validan fuerte; el resto (interruptores, horario, preguntas, pestañas, plantilla) es configuración que crece sin migraciones. Es el mismo patrón que `LiveSession.settings`, que ya funciona.
- B. Todo en columnas: una migración por cada interruptor nuevo.
- C. Todo en un JSON: pierde validación fuerte del color y de los destacados, que tocan productos.

## Datos (migración que solo agrega columnas)
`Store`:
- `coverUrl String?` portada (URL de Cloudinary ya transformada).
- `themeColor String? @db.VarChar(7)` color de la tienda, `#RRGGBB`, ya ajustado para leerse con letra blanca. `null` = fucsia Ventigo (`#D6006A`).
- `featuredProductIds String[] @default([])` hasta 3, en orden.
- `profile Json?` la información (forma abajo). `null` = valores por defecto.
- `logoUrl` ya existe (hoy sin uso en la app).

`Product`:
- `collection String? @db.VarChar(30)` la pestaña donde va el producto («Casacas»). La escribe la vendedora; la app le sugiere las que ya usó.

### `profile` (validado por DTO, mezclado con los valores por defecto al leer)
```
show:   { badges, live, featured, faq, hours, followers, owner }  booleanos; por defecto todos true salvo owner=false
hours:  { days: [0..6] (0 = lunes), open: "HH:MM", close: "HH:MM" } | null   (null = no muestra horario)
returns: texto ≤ 200 | null
faqOff: ["delivery" | "payment" | "returns" | "hours"]   preguntas automáticas apagadas
faqs:   [{ q ≤ 60, a ≤ 200 }]                            propias de la vendedora
tabs:   { order: [nombre de colección], hidden: [nombre de colección] }
waTemplate: texto ≤ 160 | null  ("[producto]" y "[precio]" se reemplazan)
```
Tope: preguntas automáticas encendidas + propias ≤ 6.

## Servidor
### Subidas
- Logo: propósito `avatar` (ya existe), se guarda como `c_fill,w_400,h_400`.
- Portada: propósito `cover` (ya existe), se guarda como `c_fill,w_1200,h_675`.
- `imageUrl()` ya agrega `f_auto,q_auto`. La app pide la portada al ancho de la pantalla, así llega en ~60–90 KB.
- Al reemplazar o quitar una imagen, la anterior se borra de Cloudinary (como ya se hace con los documentos).

### `PUT /stores/me/appearance` (con sesión, tienda propia)
Cuerpo: `logoPublicId?: string | null`, `coverPublicId?: string | null`, `themeColor?: string | null`, `featuredProductIds?: string[]`.
- `null` quita la imagen o el color. Ausente = no cambia.
- `themeColor`: `#RRGGBB`. El servidor lo **oscurece** hasta que el contraste con blanco sea ≥ 4.5:1 (multiplicar RGB por 0.95 en pasos, como en el boceto) y guarda el resultado. Responde con el color guardado para que la app avise si cambió.
- `featuredProductIds`: ≤ 3, sin repetidos, todos de esta tienda; si uno no existe o no es suyo → 400 «Ese producto no es de tu tienda».

### `PUT /stores/me/profile`
Cuerpo: el `profile` completo (la app manda todo). Validaciones:
- Textos (`returns`, `faqs`, `waTemplate`) pasan por el filtro de palabras existente (`blockedComment`) y por un filtro de **enlaces y teléfonos** (para que no saquen la venta de la app con «yapéame al 9…»): se rechaza con un mensaje claro.
- `hours.open < hours.close`, días sin repetir, al menos un día.
- Tope de 6 preguntas.

### `GET /stores/:slug` (ahora con sesión opcional)
Agrega:
- `coverUrl`, `themeColor`, `logoUrl`.
- `profile` ya mezclado con los valores por defecto. Lo apagado no se manda (si `show.hours` es false, no va `hours`).
- `featured`: los productos destacados activos, en orden (se quitan solos los que se borraron u ocultaron).
- `collections`: pestañas `[{name, count}]` de los productos activos, en el orden de `tabs.order` y sin las de `tabs.hidden`; las nuevas, al final por cantidad.
- `badges` (solo si `show.badges`):
  - `verified`: tienda verificada.
  - `sales`: pedidos pagados (PAID, PROCESSING, SHIPPED, FULFILLED). Se muestra desde 5.
  - `fastPay`: verdadero si la mediana de minutos entre «subió el comprobante» y «la tienda lo revisó», en sus últimos 20 pagos revisados, es ≤ 30, con al menos 5 pagos. Texto: «Confirma pagos rápido».
  - `since`: mes y año de apertura.
- `faq`: las preguntas ya armadas (las automáticas con datos reales de la tienda + las propias).
- `followers` (si `show.followers`), `following` (si hay sesión) y `live` (id del LIVE de venta al aire, si `show.live`).
- `owner`: solo `id` siempre (lo necesita «Seguir»). `username`, `displayName` y `avatarUrl` solo si `show.owner`.
- `waTemplate`.

### Contador (aprobado por el usuario)
Para saber más adelante si un robot de WhatsApp hace falta.
- **Modelo nuevo:** `StoreTap { storeId, kind VarChar(24), day Date, count Int }`, con llave `(storeId, kind, day)`. Se suma con un upsert `count + 1`.
- **`kind`:**
  - `whatsapp`: tocó el botón de WhatsApp en la tienda o en una pregunta;
  - `faq:<id>`: tocó una pregunta. El `<id>` es `delivery`, `payment`, `returns` o `hours`, o `c0` a `c5` para las propias.
- **`POST /stores/:slug/tap {kind}`:** público, frenado a 30 por minuto por IP, responde 204. Un `kind` fuera de la lista → 400. Son números informativos: no mueven dinero.
- **`GET /stores/me` agrega `taps7d`:** `{ whatsapp, faq, byKind: {kind: n} }`, con la suma de los últimos 7 días.
- **Información** lo muestra arriba: «Últimos 7 días: 42 vieron tus preguntas · 9 te escribieron por WhatsApp».

### Seguir
«Seguir» en la tienda sigue la cuenta de la vendedora (`POST /users/:id/follow`, ya existe). Así los avisos de «empezó el LIVE» funcionan sin nada nuevo. Seguir no da acceso a nada privado: los mejores amigos son una lista aparte que arma ella.

## App (Flutter)
### Tienda (`StoreScreen`), lo que ve el comprador
Orden fijo de arriba abajo:
1. Portada; si no hay, un fondo claro de su color.
2. Logo con borde de su color; si no hay, sus iniciales sobre su color.
3. Nombre + insignia de verificada.
4. Estrellas · seguidores.
5. Insignias.
6. Descripción.
7. Botones «Seguir» (su color) y «WhatsApp».
8. «EN VIVO ahora · Entrar».
9. Tarjeta Pagos / Entrega / Horario («Abierto ahora» o «Cerrado · abre lun 9 am», en hora de Lima) / Cambios.
10. Preguntas rápidas (un toque muestra la respuesta, y debajo «Escríbele por WhatsApp»).
11. Destacados.
12. Pestañas + productos.

Cada bloque apagado o vacío simplemente no aparece. «Separar» y la Bolsa no cambian. El mensaje de WhatsApp usa `waTemplate` (o el actual) con el producto y el precio llenados.

### Panel de la tienda: dos pantallas nuevas, entrando desde el Panel
- **Apariencia:**
  - adelanto en vivo;
  - portada y logo, con quitar;
  - color: 3 sacados del logo + 8 sugeridos + código hexadecimal y rueda de colores;
  - aviso si se oscureció;
  - destacados (elegir de sus productos, quitar, hasta 3).
  - Los colores del logo se sacan en el teléfono con `material_color_utilities` (ya viene con Flutter; se agrega al pubspec).
- **Información:**
  - interruptores de qué se muestra;
  - horario (días + horas);
  - cambios (frases listas + texto);
  - preguntas (automáticas que se apagan + propias, hasta 6);
  - pestañas (mostrar/ocultar y ordenar);
  - plantilla de WhatsApp.
- Los datos de Pagos y Entrega se siguen editando en «Editar tienda», como hoy. «Información» los muestra y lleva ahí.
- **Producto:** campo nuevo «Pestaña en tu tienda» con sugerencias.
- Las frases listas de cambios no incluyen nada que contradiga la ley. Hay «Sin devolución por cambio de opinión», pero no «No devolvemos dinero».

## Textos legales (siguen en BORRADOR hasta que el abogado los apruebe)
- **Términos, punto 6:**
  - lo publicado por la tienda es su oferta, que debe cumplir y mantener al día;
  - su política de cambios no reemplaza la ley ni el Libro de Reclamaciones; si la contradice, vale la ley;
  - las respuestas automáticas valen como respuestas de la tienda;
  - qué significa cada insignia («Verificada» = identidad confirmada, no garantía de calidad);
  - WhatsApp es externo;
  - Ventigo puede ajustar la presentación (por ejemplo, el color) sin cambiar el contenido.
- **Términos, puntos 4 y 11:** portada, logo y nombre deben ser propios o con permiso; no se puede usar la marca de otro ni hacerse pasar por otra tienda; Ventigo puede quitarlos.
- **Privacidad:** qué de la tienda es público (nombre, logo, portada, referencia de recojo, horario) y qué no (dirección exacta solo a quien compra). El perfil personal solo se enlaza si ella activa «Atendida por».

## Pruebas
- **Servidor (jest):**
  - color oscurecido (`#FFD23F` → contraste ≥ 4.5; `#7C3AED` queda igual);
  - destacados ajenos → 400;
  - `profile` inválido (horas al revés, 7 preguntas, enlace o teléfono en un texto) → 400;
  - `GET` oculta lo apagado y el dueño;
  - insignias con umbrales (4 ventas no se muestra, 5 sí);
  - pestañas en orden y ocultas.
- Contador: `kind` inválido → 400; la suma de 7 días agrupa bien.
- Migración aplicada solo con `prisma migrate deploy`.
- **App:** `flutter analyze` sin avisos, y revisar en el OPPO tienda, Apariencia e Información.

## Lo que queda a criterio de quien construye
Nombres internos, cómo se reparte el código en archivos, textos de ayuda menores.

## Decisiones mías (para revisar)
- Sin «Efectivo» ni «Transferencia» en Pagos (la app no los cobra); el boceto los mostraba.
- «Responde rápido» pasa a ser **«Confirma pagos rápido»**: es lo que de verdad podemos medir.
- «Próximo LIVE» queda como «EN VIVO ahora» hasta que exista el LIVE programado.
- «Seguir» = seguir la cuenta de la vendedora (los avisos de LIVE ya funcionan así).
- Textos de la tienda sin enlaces ni teléfonos (filtro), para que la venta no salga de la app.
- La lista de productos de la tienda sigue cargando todos a la vez (como hoy); se pagina cuando alguna tienda pase de ~100 productos.
