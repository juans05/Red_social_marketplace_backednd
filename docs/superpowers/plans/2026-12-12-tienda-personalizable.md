# Tienda personalizable Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** La vendedora configura apariencia e información de su tienda; el comprador ve la tienda nueva; se cuentan los toques de preguntas y de WhatsApp.

**Architecture:** Funciones puras en `commerce/store-page.ts` (color legible, perfil con valores por defecto, filtros, preguntas, pestañas, insignias), probadas con jest. `CommerceService` las usa en tres endpoints nuevos y en `GET /stores/:slug`. En Flutter, `lib/store.dart` nuevo con la tienda (sale de shop.dart) y las pantallas Apariencia e Información.

**Tech Stack:** NestJS + Prisma 5.22 (Postgres compartida), Flutter 3, `material_color_utilities`.

**Spec:** `apps/backend/docs/superpowers/specs/2026-12-12-tienda-personalizable-design.md`

## Global Constraints
- BD compartida: solo `prisma migrate deploy`. Nunca `migrate dev`, `db push` ni reset. La migración se escribe a mano y solo agrega columnas y tablas.
- Color: `#RRGGBB` y contraste con blanco ≥ 4.5:1. Oscurecer multiplicando RGB por 0.95, hasta 40 pasos. `null` = `#D6006A`.
- Destacados ≤ 3, de la tienda. Preguntas encendidas + propias ≤ 6. `returns` ≤ 200, `faqs.q` ≤ 60, `faqs.a` ≤ 200, `waTemplate` ≤ 160, `collection` ≤ 30.
- Textos de la tienda: `blockedComment` + filtro de enlaces y teléfonos.
- Insignias: `sales` desde 5; `fastPay` = mediana ≤ 30 min en los últimos 20 pagos revisados, con mínimo 5.
- `owner` público: solo `id`, salvo `show.owner`.
- Textos de la app en español; «Separar» y la Bolsa no cambian.
- Backend con `forbidNonWhitelisted`: se despliega antes que la app.

## Review Focus
1. Una tienda vieja con `profile` nulo o con JSON raro: `GET` responde con los valores por defecto, sin error. Test en la Tarea 1 (`profileOf`).
2. Un destacado que luego se oculta o se borra: no aparece y no rompe la tienda. Test en la Tarea 3.
3. Un teléfono escrito con espacios («9 8 7 6 5 4 3 2 1») o un «wa.me/…» dentro de un texto: se rechaza. Test en la Tarea 1.
4. Horario que cruza la medianoche, o cierre antes de la apertura: se rechaza (no se soporta cruzar la medianoche). Test en la Tarea 1.
5. Comprador sin sesión: `following` no se manda y `tap` funciona igual. Test en las Tareas 3 y 4.

---

### Task 1: Funciones puras de la tienda
**Files:** Create `apps/backend/src/modules/commerce/store-page.ts`, `store-page.spec.ts`

**Interfaces (Produces):**
- `readableColor(hex: string): string`: lo oscurece hasta 4.5:1 y lo devuelve en mayúsculas.
- `type StoreProfile = { show: {badges, live, featured, faq, hours, followers, owner: boolean}; hours: {days: number[]; open: string; close: string} | null; returns: string | null; faqOff: AutoFaq[]; faqs: {q: string; a: string}[]; tabs: {order: string[]; hidden: string[]}; waTemplate: string | null }`
- `AUTO_FAQS = ['delivery','payment','returns','hours'] as const`, `type AutoFaq`.
- `profileOf(json: unknown): StoreProfile`: mezcla con `DEFAULT_PROFILE` y descarta lo inválido.
- `profileError(p: StoreProfile): string | null`: primer problema en español, o `null`.
- `hasContact(text: string): boolean`: URL, `www.`, `wa.me`, `@usuario` o 9 dígitos o más (ignorando espacios, puntos y guiones).
- `storeFaqs(store: {yapeNumber, plinNumber, pickupAddress, deliveryFee, deliveryArea, shippingFee}, p: StoreProfile): {id: string; q: string; a: string}[]`: las automáticas solo si hay datos.
- `orderCollections(counts: {name: string; count: number}[], tabs): {name, count}[]`
- `median(xs: number[]): number | null`
- `TAP_KINDS: string[]`: `whatsapp`, `faq:delivery|payment|returns|hours`, `faq:c0..c5`.

- [ ] Tests:
  - `readableColor('#FFD23F')` cambia y queda ≥ 4.5; `#7C3AED` queda igual.
  - `profileOf(null).show.owner === false` y `profileOf({show:{owner:true}, faqs:'x'})` → owner true y faqs `[]`.
  - `profileError` con horas `19:00`→`09:00`, con 7 preguntas, con días repetidos y con `returns` «escríbeme al 987 654 321» → mensaje; con un perfil válido → `null`.
  - `hasContact('9 8 7 6 5 4 3 2 1')`, `hasContact('wa.me/51987')` y `hasContact('www.x.com')` → true; `'Cambio 7 días'` → false.
  - `storeFaqs` sin delivery ni envío ni recojo no trae `delivery`; respeta `faqOff`; las propias tienen id `c0…`.
  - `orderCollections` ordena por `tabs.order`, quita las ocultas y pone las nuevas al final por cantidad.
- [ ] Correr `npx jest store-page` → falla. Implementar. Correr otra vez → pasa.

### Task 2: Migración + DTOs
**Files:** `prisma/schema.prisma`, `prisma/migrations/20261212100000_store_page/migration.sql`, `commerce/dto.ts`
- [ ] Schema:
  - `Store`: `coverUrl String?`, `themeColor String? @db.VarChar(7)`, `featuredProductIds String[] @default([])`, `profile Json?`, relación `taps StoreTap[]`.
  - `Product`: `collection String? @db.VarChar(30)`.
  - Modelo `StoreTap { storeId String; store Store @relation(onDelete: Cascade); kind String @db.VarChar(24); day DateTime @db.Date; count Int @default(0); @@id([storeId, kind, day]); @@map("store_taps") }`.
- [ ] SQL: copiar el schema viejo a la carpeta de trabajo y generar el SQL con `npx prisma migrate diff --from-schema-datamodel <viejo> --to-schema-datamodel prisma/schema.prisma --script` (compara dos archivos, no toca la BD). Revisar que solo tenga ADD COLUMN, CREATE TABLE y la FK.
- [ ] DTOs:
  - `AppearanceDto`: `logoPublicId?: string|null`, `coverPublicId?: string|null`, `themeColor?: string|null` (`/^#[0-9A-Fa-f]{6}$/`), `featuredProductIds?: string[]` (≤ 3, únicos).
  - `StoreProfileDto` con clases anidadas validadas (`ValidateNested`): show, hours, faqs, tabs; `faqOff` con `IsIn(AUTO_FAQS)`.
  - `TapDto { kind: IsIn(TAP_KINDS) }`.
  - `ProductDto`/`UpdateProductDto`: `collection?: string|null` (trim, ≤ 30).
- [ ] `npx prisma generate && npx tsc --noEmit` → sin errores.

### Task 3: Servicio + endpoints
**Files:** `commerce/commerce.service.ts`, `commerce/commerce.module.ts`, test en `commerce/store-page.service.spec.ts`
- [ ] `saveAppearance(userId, dto)`:
  - verifica cada subida (logo `avatar` `c_fill,w_400,h_400`; portada `cover` `c_fill,w_1200,h_675`);
  - `readableColor`;
  - valida los destacados contra los productos de la tienda;
  - borra de Cloudinary las imágenes reemplazadas: el public_id sale de la URL, quitando la versión y la extensión;
  - devuelve `myStore`.
- [ ] `saveProfile(userId, dto)`: `profileOf(dto)`, luego `profileError` y `hasContact`/`blockedComment` sobre cada texto (400 con el mensaje), y guarda.
- [ ] `store(slug, viewerId?)`: arma la respuesta del spec. Las insignias se calculan con 3 consultas en paralelo:
  - conteo de pedidos pagados;
  - los últimos 20 `paymentAttempt` revisados de la tienda (`reviewedAt - createdAt`);
  - seguidores del dueño.
- [ ] `tap(slug, kind)`: upsert `count: {increment: 1}` con `day` = fecha de Lima (UTC-5).
- [ ] `myStore` agrega `taps7d` (groupBy de los últimos 7 días), `coverUrl`, `themeColor`, `featuredProductIds` y `profile`.
- [ ] Controlador:
  - `PUT stores/me/appearance` y `PUT stores/me/profile` con `@Auth()`;
  - `POST stores/:slug/tap` con `@HttpCode(204)` y `@Throttle(30/min)`;
  - `GET stores/:slug` con `@OptionalAuth()`.
- [ ] Tests con prisma falso:
  - destacado ajeno → 400;
  - `store()` sin `show.owner` → el dueño trae solo `id`;
  - destacado oculto → no aparece;
  - 4 ventas → sin `sales`, 5 → `sales: 5`;
  - sin sesión → no trae `following`.
- [ ] `npx jest commerce` pasa; `npm run build` (con el chequeo de dependencias) pasa.

### Task 4: Textos legales
**Files:** `legal/legal.texts.ts`
- [ ] Punto 6, punto 4/11 y Privacidad, con lo que dice el spec. Sigue `BORRADOR = true`.
- [ ] Una prueba en `legal` (si existe) o un `grep` que confirme que están «Confirma pagos rápido», «Libro de Reclamaciones» y «Atendida por».

### Task 5: App: la tienda del comprador
**Files:** Create `apps/mobile/lib/store.dart` (mover ahí `StoreScreen` desde shop.dart). Modify `shop.dart` (import, `openWhatsApp` con plantilla) y `pubspec.yaml` (`material_color_utilities`).
- [ ] `Color storeColor(Json s)` (themeColor o `fucsiaDark`).
- [ ] `String fillTemplate(String? t, Json product)`.
- [ ] `({bool open, String label}) openNow(Json hours, DateTime nowLima)`.
- [ ] Bloques en el orden del spec; cada uno sale solo si viene en la respuesta.
- [ ] Toques: `api.request('POST', '/stores/$slug/tap', body: {'kind': …})` sin esperar la respuesta e ignorando errores.
- [ ] `flutter analyze` sin avisos.

### Task 6: App: Apariencia, Información y campo de producto
**Files:** `store.dart`, `shop.dart` (Panel: botones «Apariencia» e «Información»; `ProductForm`: «Pestaña en tu tienda» con sugerencias de las colecciones que ya usa)
- [ ] **Apariencia:**
  - subir con `api.uploadMedia('avatar'|'cover', path)`;
  - colores del logo: `QuantizerCelebi.quantize(pixels, 128)` + `Score.score(…)` sobre la imagen achicada a 64 px, los 3 primeros;
  - 8 sugeridos;
  - campo hexadecimal + `showDialog` con la rueda de tonos (`HSVColor`, sin paquete nuevo);
  - aviso si el color guardado ≠ elegido;
  - destacados elegidos con una hoja de sus productos.
- [ ] **Información:** interruptores, días + `showTimePicker`, cambios con frases listas, preguntas (apagar automáticas, agregar/quitar propias, tope 6), pestañas (`ReorderableListView` + interruptor), plantilla y `taps7d` arriba.
- [ ] `flutter analyze` sin avisos. Compilar el APK y revisar en el OPPO (con aprobación del usuario para desplegar).
