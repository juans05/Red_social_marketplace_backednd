// Textos legales de Ventigo. BORRADOR redactado a partir de cómo funciona la app hoy:
// un abogado peruano debe revisarlo antes del lanzamiento (Documento §12.4).
// Al cambiar un texto: actualiza ACTUALIZADO y, si cambia algo de fondo, avisa a los usuarios.

export const BORRADOR = true; // quita el aviso amarillo cuando el abogado apruebe los textos

// Lo que falta se muestra entre corchetes hasta completarlo.
export const EMPRESA = {
  nombre: 'Wuarikes SAC',
  ruc: '20616350227',
  domicilio: '[DOMICILIO LEGAL]',
  correo: 'consulta@wuarikes.com',
  bancoDatos: '[NOMBRE Y CÓDIGO DE INSCRIPCIÓN DEL BANCO DE DATOS «USUARIOS»]',
};
export const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const ACTUALIZADO = '14 de diciembre de 2026';

const quien = `Ventigo es operada por ${EMPRESA.nombre}, con RUC ${EMPRESA.ruc} y domicilio en ${EMPRESA.domicilio}, Perú
(«Ventigo», «nosotros»). Puedes escribirnos a ${EMPRESA.correo}.`;

export type LegalPage = { title: string; summary: string; html: string };

export const PAGES: Record<string, LegalPage> = {
  terminos: {
    title: 'Términos y Condiciones',
    summary: 'Las reglas para usar Ventigo: cuenta, contenido, LIVE, tiendas, comunidades y sanciones.',
    html: `
<p>${quien}</p>
<p>Estos Términos regulan el uso de la aplicación y los servicios de Ventigo. Al crear una cuenta o usar Ventigo aceptas estos
Términos, la <a href="/legal/privacidad">Política de privacidad</a>, las <a href="/legal/normas">Normas de la comunidad</a> y, si usas
monedas, las <a href="/legal/monedas">Reglas de monedas y regalos</a>.</p>

<h2>1. Qué es Ventigo</h2>
<p>Ventigo es una red social para ver y publicar videos cortos («shorts»), transmitir y ver transmisiones en vivo («LIVE»),
participar en comunidades y comprar a tiendas de otros usuarios. Puedes mirar contenido público sin cuenta; para publicar,
comentar, seguir, comprar o vender necesitas una cuenta.</p>

<h2>2. Edad mínima</h2>
<ul>
<li>Ventigo es <b>solo para mayores de 18 años</b>. Para crear una cuenta debes tener 18 años cumplidos e indicar tu fecha
de nacimiento real; al mirar sin cuenta confirmas que eres mayor de edad.</li>
<li>Para retirar ganancias o cobrar como tienda podemos pedirte tu DNI para confirmar tu edad e identidad.</li>
</ul>
<p>Si detectamos una cuenta de un menor de edad o con una fecha de nacimiento falsa, la suspenderemos o eliminaremos.</p>

<h2>3. Tu cuenta</h2>
<ul>
<li>Los datos que nos das deben ser verdaderos. Tu cuenta es personal: no la vendas, prestes ni compartas.</li>
<li>Cuida tu contraseña. Eres responsable de lo que se haga desde tu cuenta.</li>
<li>Puedes eliminar tu cuenta cuando quieras desde la app (ver <a href="/legal/eliminar-cuenta">Eliminar cuenta</a>).</li>
</ul>

<h2>4. Tu contenido</h2>
<ul>
<li>Lo que publicas (videos, LIVE, comentarios, mensajes, publicaciones y cursos de comunidades) sigue siendo tuyo.</li>
<li>Nos das una licencia gratuita, no exclusiva y mundial para alojarlo, mostrarlo, adaptarlo al formato de la app y
difundirlo dentro de Ventigo y en enlaces que compartas. La licencia termina cuando borras el contenido o tu cuenta, salvo
copias que debamos conservar por ley o por una denuncia en curso.</li>
<li>Solo publica lo que tienes derecho a publicar: música, videos e imágenes de terceros requieren permiso.</li>
<li><b>Página de tu tienda:</b> el nombre, el logo y la portada deben ser tuyos o contar con permiso de su titular. No puedes
usar la marca o el logo de otra empresa ni hacerte pasar por otra tienda. Podemos quitar la portada, el logo o el nombre que
incumplan esto (ver la sección 11).</li>
<li><b>Música:</b> Ventigo no tiene licencias de música. En tus shorts y LIVE usa solo música tuya, música con permiso
escrito de sus titulares o música libre de derechos que permita uso comercial. Esto incluye la música que suena de fondo.
Si no, podemos silenciar o retirar el contenido o cortar el LIVE, y se suma una falta (ver la sección 11).</li>
<li>Nuestra revisión automática mira cada short en segundos antes de mostrarlo. Algunos (por ejemplo, de cuentas nuevas,
con enlaces externos o que la revisión marca como dudosos) quedan en revisión de una persona antes de mostrarse.</li>
</ul>

<h2>5. LIVE</h2>
<ul>
<li>Puedes elegir quién ve tu LIVE: toda la comunidad, solo tus amigos (personas que se siguen mutuamente) o tu lista de
súper amigos. Está prohibido grabar o difundir fuera de Ventigo un LIVE que no era público sin permiso de quien transmite.</li>
<li>El <b>LIVE de venta</b> solo está disponible para tiendas verificadas por Ventigo y consume minutos asignados a la tienda.</li>
<li>Podemos cortar un LIVE que infrinja estas reglas.</li>
</ul>

<h2>6. Tiendas y compras</h2>
<ul>
<li>Cuando compras a una tienda, el contrato de compraventa es <b>entre tú y la tienda</b>. Ventigo es una plataforma de
intermediación que da a las tiendas herramientas tecnológicas para vender (catálogo, LIVE, separar y pedidos): no vende,
no es dueña de los productos, no fija sus precios, no recibe el pago del pedido (lo pagas directo a la tienda) y no cobra
comisión por las ventas.</li>
<li>La tienda es responsable del producto, su descripción, precio, stock, entrega, garantía legal, cambios y devoluciones
y la emisión de comprobantes de pago, según el Código de Protección y Defensa del Consumidor (Ley N.º 29571).</li>
<li>Ventigo responde por su propio servicio de intermediación: que la app funcione, que la información que mostramos sea
correcta y que atendamos tu reclamo. Si tienes un problema con una compra, puedes registrarlo en nuestro
<a href="/legal/reclamaciones">Libro de Reclamaciones</a>: lo atendemos y, si corresponde a la tienda, se lo trasladamos.</li>
<li><b>Separar:</b> al separar un producto se reserva por 30 minutos, o por el tiempo que la tienda indique en su LIVE (de 10 minutos
a 24 horas; la app te lo muestra al separar). Si no completas el pedido en ese tiempo, la reserva se libera sola.</li>
<li><b>Pago:</b> pagas directamente a la tienda por Yape o Plin y subes la captura del pago en la app dentro de los 60 minutos.
La tienda confirma o rechaza el comprobante (si lo rechaza debe indicar el motivo). Nunca pagues fuera de lo que la app
indica.</li>
<li><b>Envío:</b> cada tienda define si ofrece recojo, delivery o envío a provincia y su costo, que se muestra antes de
confirmar el pedido.</li>
<li><b>Cupones de trivia del LIVE:</b> son ofrecidos y asumidos por la tienda, no se suman a un precio de oferta, son
personales y vencen 30 minutos después de terminado el LIVE. Se ganan por responder bien, no por azar.</li>
<li>Puedes dejar una reseña (1 a 5) de un producto que te fue entregado. Las reseñas deben ser honestas y sobre tu experiencia.</li>
<li>Para abrir una tienda debes tener 18 años y dar datos reales. Ventigo puede verificar tu tienda, pedirte información y
suspenderla si vende productos prohibidos o incumple con sus compradores.</li>
<li>Si vendes, recibes datos de tus compradores (nombre, teléfono, dirección de entrega). Solo puedes usarlos para
entregar ese pedido y atender su reclamo, nunca para publicidad ni para compartirlos, conforme a la Ley N.º 29733.</li>
<li>Las ofertas, cuentas regresivas y stock que muestres deben ser reales. Está prohibido presionar o engañar al
comprador con información falsa.</li>
<li><b>La página de tu tienda es tu oferta.</b> Lo que publicas en ella (precios, formas de pago, entrega y su costo,
horario, política de cambios, preguntas rápidas y sus respuestas) lo ofreces tú y debes cumplirlo y mantenerlo al día.
Las respuestas automáticas se arman con los datos que tú cargas y valen como respuestas de tu tienda.</li>
<li><b>Tu política de cambios no reemplaza la ley.</b> Si un producto llega fallado o no es lo que se ofreció, el comprador
conserva sus derechos de la Ley N.º 29571 (cambio, reparación o devolución del dinero) y el Libro de Reclamaciones. Si
lo que escribes contradice la ley, vale la ley.</li>
<li><b>Insignias.</b> Ventigo las calcula con datos de la app; la tienda no puede editarlas, solo ocultarlas.
«Verificada» significa que confirmamos la identidad de quien vende, no que garanticemos la calidad de sus productos.
«Confirma pagos rápido» y la cantidad de ventas se calculan con sus pedidos recientes.</li>
<li><b>WhatsApp</b> es un servicio de otra empresa: lo que se conversa allí queda fuera de Ventigo. Para tener la protección
de la app, separa y paga dentro de Ventigo y sube ahí tu comprobante.</li>
<li>Podemos ajustar cómo se ve la página de una tienda (por ejemplo, oscurecer su color para que se lea bien) sin cambiar
lo que dice. Los textos de la página no pueden tener enlaces ni números de teléfono.</li>
<li><b>Varias tiendas.</b> Una cuenta puede abrir hasta 5 tiendas. Cada tienda es de la cuenta que la abrió (su
<b>titular</b>), que responde por ella ante los compradores y ante Ventigo.</li>
<li><b>Equipo de tu tienda.</b> El titular puede invitar a otras cuentas como <b>administrador</b> o como
<b>presentador</b> (quien hace los LIVE) y elegir qué puede hacer cada uno: productos, descuentos, pedidos, cobros,
retirar o devolver dinero, configurar a los presentadores y hacer LIVE, con topes de descuento y premio. Solo el titular
nombra administradores; un administrador con permiso puede configurar a los presentadores, y nadie puede dar un permiso
o un tope mayor al que tiene. Cada invitación debe ser aceptada, y el titular puede quitar a alguien cuando quiera.</li>
<li><b>El titular responde por su equipo.</b> Todo lo que haga alguien del equipo en nombre de la tienda (precios,
ofertas, pedidos, cobros y LIVE de venta) se considera hecho por la tienda. Quien es parte de un equipo debe usar sus
permisos solo para la tienda, seguir estas reglas y tratar los datos de los compradores igual que el titular.</li>
<li><b>Minutos y faltas de los LIVE de venta.</b> Los minutos de un LIVE de venta se descuentan de la cuenta del titular,
aunque transmita alguien de su equipo. Si cortamos un LIVE de venta por incumplir estas reglas, la falta se suma a la
cuenta del titular, no a la de quien presentaba (a quien solo avisamos). Mientras esa falta esté vigente (90 días), nadie
del equipo puede hacer LIVE de venta por esa tienda, y con 3 faltas en 90 días se suspende la cuenta del titular. Si a
alguien le quitan el permiso o lo sacan del equipo, su LIVE de venta en curso se corta.</li>
</ul>

<h2>7. Comunidades</h2>
<ul>
<li>Cada persona puede crear hasta 3 comunidades. El dueño es responsable de lo que ofrece y de moderar su comunidad.</li>
<li>Las comunidades pueden ser gratuitas o de pago mensual. Cada pago da 30 días de acceso; si renuevas antes, los días se
suman. Quienes ya eran miembros antes de que la comunidad empezara a cobrar no pagan.</li>
<li>El pago se hace directo al dueño por Yape o Plin (con comprobante que él aprueba) o con tarjeta mediante Culqi en la cuenta
del propio dueño. En los pagos con Culqi, Ventigo cobra una comisión del 5% al dueño.</li>
<li>Los reembolsos los decide y realiza el dueño de la comunidad, salvo que la ley disponga otra cosa.</li>
</ul>

<h2>8. Monedas y regalos</h2>
<p>Las monedas, los regalos y el retiro de ganancias se rigen por las <a href="/legal/monedas">Reglas de monedas y regalos</a>.</p>

<h2>9. Lo que no está permitido</h2>
<p>Además de lo que dicen las <a href="/legal/normas">Normas de la comunidad</a>, no puedes: usar Ventigo para actividades ilegales o
fraudes; crear cuentas falsas o automatizadas; intentar acceder a cuentas o sistemas ajenos; copiar o extraer datos de
forma masiva; ni interferir con el funcionamiento de la app.</p>

<h2>10. Moderación y sanciones</h2>
<ul>
<li>Cualquier persona puede denunciar contenido, cuentas, tiendas o LIVE desde la app.</li>
<li>Podemos quitar contenido, cortar un LIVE, suspender una tienda o suspender o cerrar una cuenta que incumpla estas reglas.
Una cuenta que acumule 3 faltas graves en 90 días se suspende.</li>
<li>Las faltas de un LIVE de venta de una tienda son de su titular, aunque lo haya hecho alguien de su equipo (ver la
sección 6).</li>
<li>Si crees que nos equivocamos, escríbenos a ${EMPRESA.correo} y revisaremos el caso.</li>
</ul>

<h2>11. Derechos de autor y marcas</h2>
<p><b>Si eres titular de derechos.</b> Si alguien publicó en Ventigo tu obra (canción, video, imagen, texto) o vende productos
falsificados de tu marca, denúncialo desde la app (botón Denunciar del short, del LIVE o del producto) o escríbenos a
${EMPRESA.correo} con: tu nombre o el de quien representas, un correo de contacto, la obra o marca afectada, el enlace o
nombre del contenido y una declaración de que eres titular o estás autorizado y de que la información es exacta.
Un short denunciado por su titular deja de mostrarse mientras lo revisamos.</p>
<p><b>Si cualquiera ve algo.</b> Cualquier usuario puede avisarnos de un LIVE o producto que use música o contenido ajeno
o venda réplicas. Esas denuncias no ocultan nada por sí solas: las revisa una persona.</p>
<p><b>Si denuncian tu contenido.</b> Te avisamos en la app con el motivo. Si tenías permiso (por ejemplo, la música es tuya o
tienes una licencia), escríbenos a ${EMPRESA.correo} dentro de los 30 días con la prueba. Si la denuncia era equivocada,
restauramos el short y quitamos la falta. Podemos compartir tu respuesta con quien denunció para que lo resuelvan entre
ustedes o ante el INDECOPI.</p>
<p><b>Faltas.</b> Cada contenido retirado, LIVE cortado o producto retirado por derechos de autor o réplicas suma una falta.
Con una falta no puedes hacer LIVE durante 90 días. Con 3 faltas en 90 días se suspende la cuenta. Las faltas de un LIVE
de venta son de la cuenta del titular de la tienda, aunque lo haya hecho alguien de su equipo (ver la sección 6). Transmitir o subir
obras completas ajenas (partidos, películas, series, conciertos) puede cerrar la cuenta de inmediato.</p>
<p><b>Denuncias falsas.</b> Denunciar a sabiendas algo que no infringe derechos, por ejemplo para perjudicar a la
competencia, es una falta y puede generar responsabilidad legal.</p>

<h2>12. Disponibilidad y responsabilidad</h2>
<ul>
<li>Trabajamos para que Ventigo funcione bien, pero puede tener interrupciones, errores o cambios. Podemos modificar o retirar
funciones.</li>
<li>Ventigo no responde por la idoneidad de los productos que venden las tiendas, por lo que dicen o hacen otros usuarios ni
por servicios de terceros (Yape, Plin, bancos), sin perjuicio de su responsabilidad como plataforma y de los derechos
que la ley te reconoce como consumidor.</li>
</ul>

<h2>13. Cambios a estos Términos</h2>
<p>Si hacemos cambios importantes te avisaremos en la app al menos 30 días antes de que entren en vigencia, salvo que un
cambio lo exija la ley antes. Si sigues usando Ventigo después, se entiende que aceptas los nuevos Términos; si no estás de
acuerdo, puedes eliminar tu cuenta.</p>

<h2>14. Reclamos</h2>
<p>Ventigo cuenta con un <a href="/legal/reclamaciones">Libro de Reclamaciones</a> virtual. Respondemos en un plazo máximo de
15 días hábiles. Presentar un reclamo no te impide acudir al INDECOPI.</p>

<h2>15. Ley aplicable</h2>
<p>Estos Términos se rigen por las leyes de la República del Perú. Esto no limita tu derecho a acudir al INDECOPI o a las
autoridades competentes.</p>

<h2>16. Publicidad</h2>
<p><strong>Quién anuncia.</strong> Una tienda deposita saldo por transferencia; Ventigo lo confirma antes de usarlo. El saldo
libre (lo que no está separado en campañas ni promociones) se puede pedir de vuelta y se transfiere a la cuenta que indiques.</p>
<p><strong>Trato con el creador.</strong> La tienda ofrece un precio; el creador acepta, rechaza o pide otro una sola vez, en
24 horas. Puede tener como máximo 3 campañas a la vez y retirarse con 24 horas o más de anticipación.</p>
<p><strong>Reparto.</strong> El creador recibe el 90 % y Ventigo el 10 %, en puntos que se retiran según las reglas de
<a href="/legal/monedas">Monedas y puntos</a>, con 14 días de espera.</p>
<p><strong>Por LIVE o por short.</strong> Precio acordado. El short por vistas paga S/ 30 por cada 1.000 vistas, hasta el
tope, y se cierra a los 30 días. El short debe quedar publicado al menos 30 días.</p>
<p><strong>Por interacción.</strong> Cada anuncio en el LIVE paga S/ 5, más S/ 0,30 por cada cuenta verificada que mira, más
S/ 1 por cada persona que separa el producto en los 5 minutos siguientes, hasta el tope que fija la tienda. Máximo 4 por hora.</p>
<p><strong>Promocionar.</strong> S/ 15 por cada 1.000 vistas de cuentas verificadas, una por persona y día, hasta el tope.
Los anuncios automáticos en un LIVE duran 30 segundos cada 15 minutos; quien transmite recibe la mitad y puede apagarlos.</p>
<p><strong>Revisión y reclamos.</strong> La tienda tiene 48 horas para revisar; si no responde, se aprueba. Los reclamos los
decide Ventigo. Si el creador no cumple 72 horas después de la fecha, el dinero vuelve al saldo.</p>
<p><strong>Etiqueta.</strong> Toda publicidad se muestra como «Publicidad» o «Promocionado». No se admite publicidad de
productos que no se pueden vender en Ventigo ni afirmaciones falsas sobre ellos.</p>
`,
  },

  privacidad: {
    title: 'Política de privacidad',
    summary: 'Qué datos guardamos, para qué, con quién los compartimos y cómo ejercer tus derechos.',
    html: `
<p>${quien}</p>
<p>Tratamos tus datos personales según la Ley N.º 29733, Ley de Protección de Datos Personales, y su Reglamento
(Decreto Supremo N.º 016-2024-JUS). ${EMPRESA.nombre} es el titular del banco de datos donde se guardan:
${EMPRESA.bancoDatos}, inscrito en el Registro Nacional de Protección de Datos Personales.</p>

<h2>1. Qué datos guardamos</h2>
<ul>
<li><b>Cuenta:</b> correo, nombre de usuario, nombre, contraseña (guardada cifrada, nunca en texto plano), teléfono si lo das,
fecha de nacimiento (para confirmar que eres mayor de edad), fecha de aceptación de los Términos.</li>
<li><b>Perfil:</b> foto, biografía, enlace, a quién sigues y quién te sigue, tu lista de súper amigos, bloqueos.</li>
<li><b>Contenido:</b> shorts, LIVE, comentarios, mensajes de chat, publicaciones y cursos de comunidades, reseñas y denuncias.</li>
<li><b>Compras y ventas:</b> productos separados, pedidos, dirección y teléfono de entrega, capturas de pago de Yape o Plin,
datos de tu tienda y números de cobro.</li>
<li><b>Pagos con tarjeta:</b> los datos de la tarjeta los recibe Culqi directamente; Ventigo no los ve ni los guarda. Guardamos
el resultado del cobro.</li>
<li><b>Monedas y retiros:</b> movimientos de monedas y puntos; para retirar, tu DNI y la cuenta donde recibirás el dinero.</li>
<li><b>Verificación de tienda:</b> para vender en LIVE, una selfie sosteniendo tu DNI, de 1 a 3 fotos de tu negocio y tu RUC
si lo tienes. Se guardan de forma privada: solo los ve el equipo de Ventigo que verifica tiendas, cada vista queda
registrada y nunca se muestran a otros usuarios.</li>
<li><b>Lista de espera:</b> si te inscribes en ventigo.live antes del lanzamiento, tu correo, el perfil que elegiste (comprar, vender o hacer retos) y la
fecha en que aceptaste que te escribamos.</li>
<li><b>Datos técnicos:</b> dirección IP, tipo de dispositivo y app, token para enviarte notificaciones y registros de seguridad.</li>
</ul>
<p><b>Obligatorios y opcionales:</b> para crear la cuenta son obligatorios el correo, el nombre de usuario, el nombre, la
contraseña y la fecha de nacimiento; sin ellos no podemos darte una cuenta. Para comprar son obligatorios los datos de
entrega del pedido; para retirar ganancias, el DNI y la cuenta bancaria. El teléfono, la foto, la biografía y el enlace son
opcionales: si no los das puedes usar Ventigo igual.</p>
<p>No usamos tu ubicación GPS ni tus contactos. La cámara y el micrófono solo se usan cuando transmites un LIVE; los videos
los eliges tú de tu galería.</p>
<p><b>Si miras sin cuenta:</b> no guardamos qué ves ni datos que te identifiquen. Solo quedan los registros técnicos del
servidor (como la dirección IP), por seguridad.</p>

<h2>2. Para qué los usamos</h2>
<ul>
<li>Darte el servicio: tu cuenta, mostrar tu contenido a quien elegiste, el chat, los pedidos y las membresías.</li>
<li>Seguridad: verificar tu correo, proteger tu cuenta, prevenir fraudes y abusos, moderar contenido y atender denuncias.</li>
<li>Avisos: notificaciones de la app y correos sobre tu cuenta (puedes desactivar las notificaciones en tu teléfono).</li>
<li>Lista de espera: avisarte del lanzamiento de Ventigo, con un máximo de tres correos. Cada correo trae un enlace para
darte de baja. Guardamos tu correo en la lista hasta que te des de baja o hasta seis meses después del lanzamiento.</li>
<li>Cumplir la ley: obligaciones tributarias, contables y requerimientos de autoridades.</li>
</ul>
<p>No vendemos tus datos ni los usamos para publicidad de terceros. Si algún día queremos enviarte publicidad o
promociones, te pediremos un permiso aparte, que podrás negar o retirar cuando quieras sin perder tu cuenta.</p>
<p><b>Decisiones automáticas:</b> el orden de los videos en el inicio y en Explorar se calcula con reglas automáticas simples
(lo reciente, lo que sigues y lo que más se ve). Cada short pasa por una revisión automática con inteligencia artificial que
mira imágenes del video para detectar desnudos, violencia o autolesiones; si encuentra algo, el short no se publica hasta que
lo revise una persona. Los comentarios con ciertas palabras prohibidas no se publican. Ninguna sanción a tu cuenta se decide
solo de forma automática: siempre la revisa una persona.</p>

<h2>3. Qué ven los demás</h2>
<p>Tu nombre de usuario, nombre, foto, biografía, enlace y el contenido que publicas en abierto son públicos, incluso para
quien no tiene cuenta. El contenido para amigos o súper amigos solo lo ven ellos. Cuando compras, la tienda ve tu nombre, los
datos de entrega y la captura del pago que subiste.</p>
<p><b>Si tienes una tienda:</b> su página es pública (nombre, logo, portada, descripción, horario, formas de pago, entrega,
política de cambios y preguntas rápidas). La dirección exacta de recojo solo la ve quien te compra. Tu perfil personal
(nombre de usuario y foto) aparece en la tienda solo si activas «Atendida por»; tus amigos y mejores amigos nunca se
muestran en ella. Contamos cuántas veces se tocan las preguntas rápidas y el botón de WhatsApp de tu tienda, sin guardar
quién lo hizo, para mostrarte esas cifras.</p>
<p>Quien ve tu contenido, tu LIVE o tus mensajes puede hacerles captura de pantalla o grabarlos con otro equipo. Nuestras
reglas lo prohíben si el contenido no es público, pero no podemos impedirlo técnicamente: comparte pensando en eso.</p>

<h2>4. Con quién los compartimos</h2>
<p>Usamos proveedores que tratan datos por encargo nuestro, solo para prestar el servicio:</p>
<ul>
<li>Cloudinary: almacenamiento de fotos y videos.</li>
<li>LiveKit: transmisión de los LIVE.</li>
<li>Resend: envío de correos.</li>
<li>Google Firebase: notificaciones en el teléfono.</li>
<li>Railway: servidores y base de datos.</li>
<li>Culqi: pagos con tarjeta de membresías.</li>
<li>OpenAI y Anthropic: revisión automática de los shorts. Reciben imágenes sacadas del video (no tu nombre, correo ni
otros datos de tu cuenta) solo para revisarlas.</li>
</ul>
<p><b>Transferencia internacional:</b> varios de estos proveedores guardan los datos en servidores fuera del Perú (por
ejemplo, en Estados Unidos o la Unión Europea). Esa transferencia es necesaria para darte el servicio, se hace con
garantías contractuales de protección y está comunicada a la Autoridad Nacional de Protección de Datos Personales.</p>
<p>También podemos entregar datos a autoridades cuando la ley lo exija, o cuando sea necesario para proteger la vida o
la salud de una persona en una emergencia (por ejemplo, una amenaza o un riesgo de autolesión en un LIVE). Cuando compras, la tienda recibe tus datos de
entrega solo para atender tu pedido; los ven su titular y las personas de su equipo a quienes dio permiso de pedidos.</p>

<h2>5. Cuánto tiempo los guardamos</h2>
<ul>
<li>Datos de tu cuenta y tu contenido: mientras tengas tu cuenta.</li>
<li>Al eliminar tu cuenta, al instante borramos o anonimizamos tus datos de perfil y dejamos de mostrar tu contenido.
Las copias de seguridad de la base de datos se reemplazan solas; tus datos desaparecen de ellas en un máximo de
[PLAZO DE LAS COPIAS DE SEGURIDAD] días.</li>
<li>Cuentas cerradas por faltas: conservamos el correo y el registro de las faltas para impedir que se abra otra cuenta
con el mismo correo y para atender reclamos o denuncias.</li>
<li>Pedidos, pagos, monedas y retiros: mientras no prescriban las obligaciones tributarias y contables (en general, hasta
5 años).</li>
<li>Hojas del Libro de Reclamaciones: al menos 2 años.</li>
<li>Selfie con DNI y fotos de verificación de tienda: mientras tengas tu cuenta. Si envías nuevas, borramos las anteriores;
al eliminar tu cuenta, las borramos.</li>
<li>Shorts retirados por una denuncia de derechos de autor: se conservan sin mostrarse hasta 1 año, por si demuestras que
tenías permiso o lo pide una autoridad.</li>
<li>Registros de seguridad (accesos, IP): hasta 1 año, salvo que se necesiten para una investigación o denuncia en curso.</li>
</ul>

<h2>6. Tus derechos</h2>
<p>Puedes ejercer gratis tus derechos de información, acceso (incluida una copia de tus datos), rectificación,
cancelación u oposición, y revocar tu consentimiento cuando quieras:</p>
<ul>
<li>En la app: edita tu perfil o elimina tu cuenta desde <b>Configuración y actividad</b>.</li>
<li>Por correo: escribe a ${EMPRESA.correo} desde el correo de tu cuenta, indicando qué derecho ejerces. Si escribes desde
otro correo, te pediremos acreditar tu identidad.</li>
</ul>
<p>Plazos de respuesta: 8 días para el derecho de información, 20 días para el acceso y 10 días para rectificación,
cancelación u oposición. Salvo en el de información, podemos ampliar el plazo una sola vez y por el mismo tiempo si lo
justificamos.</p>
<p>Si no estás conforme con nuestra respuesta, puedes acudir a la Autoridad Nacional de Protección de Datos Personales del
Ministerio de Justicia y Derechos Humanos.</p>

<h2>7. Menores de edad</h2>
<p>Ventigo es solo para mayores de 18 años y no recopila a sabiendas datos de menores de edad. Si eres madre, padre o tutor
y crees que un menor creó una cuenta, escríbenos y la eliminaremos junto con sus datos.</p>

<h2>8. Seguridad</h2>
<p>Usamos conexiones cifradas, contraseñas cifradas, sesiones que se pueden revocar, verificación en dos pasos para el
personal de moderación y acceso restringido a los datos. Ningún sistema es infalible: si detectamos un incidente que te
afecte tus derechos, te avisaremos dentro de las 48 horas de conocerlo y lo comunicaremos a la Autoridad Nacional de
Protección de Datos Personales.</p>

<h2>9. Cambios</h2>
<p>Si cambiamos esta política de forma importante, te avisaremos en la app antes de que el cambio entre en vigencia.</p>
`,
  },

  normas: {
    title: 'Normas de la comunidad',
    summary: 'Qué se puede y qué no se puede publicar o vender en Ventigo.',
    html: `
<p>Ventigo es para compartir, aprender, vender y pasarla bien. Estas normas aplican a shorts, LIVE, comentarios, chat,
comunidades, tiendas y perfiles.</p>

<h2>No está permitido</h2>
<ul>
<li><b>Menores en riesgo:</b> cualquier contenido sexual o de explotación que involucre a menores. Lo reportamos a las
autoridades.</li>
<li><b>Desnudos y contenido sexual</b> explícito.</li>
<li><b>Violencia:</b> amenazas, apología de la violencia, contenido gráfico o crueldad animal.</li>
<li><b>Odio y acoso:</b> ataques por raza, origen, religión, género, orientación sexual, discapacidad u otra condición;
insultos, humillaciones o acoso a otra persona.</li>
<li><b>Autolesiones:</b> contenido que las promueva. Si alguien está en peligro, llama a la Línea 113 opción 5 o al 105.</li>
<li><b>Estafas y fraudes:</b> pedir pagos fuera de la app, cadenas, esquemas piramidales, cuentas falsas o suplantar a otra
persona o marca.</li>
<li><b>Datos de otros:</b> publicar DNI, teléfono, dirección u otra información privada de alguien sin su permiso.</li>
<li><b>Contenido ajeno:</b> subir videos, música o imágenes de otros sin permiso, incluida la música de fondo de tus LIVE
y shorts (usa solo música tuya o libre de derechos) y las fotos de productos copiadas de otra tienda o marca.</li>
<li><b>Spam:</b> publicar lo mismo una y otra vez, comentarios masivos o enlaces engañosos.</li>
</ul>

<h2>Productos que no se pueden vender</h2>
<ul>
<li>Armas, municiones y explosivos.</li>
<li>Drogas, medicamentos que requieren receta y productos sanitarios sin registro.</li>
<li>Alcohol y tabaco a menores; vapeadores donde la ley lo prohíba.</li>
<li>Productos falsificados, piratas o robados, incluidas las «réplicas», «AAA», «1.1» o «inspiradas en» que usen el nombre o
el logo de una marca sin su permiso.</li>
<li>Animales silvestres o especies protegidas.</li>
<li>Documentos, cuentas, datos personales o servicios ilegales.</li>
<li>Cualquier otro producto prohibido por la ley peruana.</li>
</ul>

<h2>En el LIVE</h2>
<ul>
<li>Quien transmite es responsable de lo que pasa en su LIVE y puede silenciar o expulsar a quien no respete.</li>
<li>Si presentas el LIVE de venta de otra tienda, cumples estas mismas normas: una falta en ese LIVE es de la cuenta del
titular de la tienda, que puede quitarte del equipo.</li>
<li>No transmitas a otras personas sin su permiso.</li>
<li>En un LIVE de venta, muestra el producto real y su precio real.</li>
<li>No pongas música de otros, ni siquiera de fondo: canciones de artistas, radio o playlists. Usa música tuya, libre de
derechos o ninguna. Tampoco transmitas partidos, películas, series ni otro LIVE.</li>
</ul>

<h2>Qué pasa si no se cumplen</h2>
<p>Podemos quitar el contenido, cortar el LIVE, suspender la tienda o suspender la cuenta. 3 faltas graves en 90 días
suspenden la cuenta; las faltas muy graves (por ejemplo, contenido sexual con menores) cierran la cuenta de inmediato.
Si ves algo que no cumple estas normas, denúncialo desde la app.</p>
`,
  },

  monedas: {
    title: 'Reglas de monedas y regalos',
    summary: 'Cómo se compran las monedas, cómo funcionan los regalos y los retos, y cómo se retiran las ganancias.',
    html: `
<p>${quien}</p>

<h2>1. Qué son las monedas</h2>
<ul>
<li>Las monedas son una licencia de uso dentro de Ventigo para enviar regalos y poner retos en los LIVE. <b>No son dinero</b>, no generan
intereses y no se pueden cambiar por dinero, transferir a otra cuenta ni vender.</li>
<li>Las monedas se compran <b>solo en la web de Ventigo</b>, en paquetes. Para comprar debes tener 18 años.</li>
<li>Precio: 10 monedas = S/ 1, IGV incluido. Paquetes: 70 monedas por S/ 7; 350 por S/ 33; 1.400 por S/ 125; 7.000 por
S/ 600. Recibirás el comprobante de pago electrónico correspondiente.</li>
<li>Las monedas no vencen mientras tu cuenta esté activa.</li>
</ul>

<h2>2. Devoluciones</h2>
<p>Una vez acreditadas, las monedas no se reembolsan, salvo error de cobro, cobro duplicado, o cuando la ley lo exija.
Puedes reclamar en nuestro <a href="/legal/reclamaciones">Libro de Reclamaciones</a>.
Si desconoces un cobro con tu banco (contracargo), podemos descontar las monedas o puntos relacionados y suspender la
cuenta mientras se revisa.</p>

<h2>3. Regalos</h2>
<ul>
<li>Durante un LIVE puedes enviar regalos a quien transmite usando tus monedas. Enviar un regalo es definitivo: no se
puede deshacer.</li>
<li>Un regalo es una muestra de apoyo y no obliga a quien lo recibe a darte nada a cambio.</li>
<li><b>Los regalos no son un medio de pago</b> ni una donación o colecta. Está prohibido pagar o cobrar productos, servicios o
deudas con regalos; los productos se pagan solo por el pedido de la app. Podemos anular los puntos y sancionar la cuenta
si se usan así.</li>
<li>Cuando envías un regalo, tu nombre de usuario y el regalo se ven en el chat del LIVE. Los regalos grandes (100 monedas o
más) se muestran además en pantalla para todos los que ven el LIVE.</li>
</ul>

<h2>4. Retos</h2>
<ul>
<li>Si quien transmite lo permite, puedes ponerle un reto con 50 monedas o más. Otras personas pueden sumar al pozo desde 10 monedas.
Las monedas salen de tu saldo en ese momento y quedan guardadas hasta que el reto termine.</li>
<li>Quien transmite decide si acepta. Si no acepta en 2 minutos, se rinde o el LIVE termina antes de cumplirlo, <b>todas las monedas
vuelven</b> a quienes las pusieron. Si lo cumple, recibe el pozo en puntos y las monedas ya no se devuelven.</li>
<li><b>Un reto no es una apuesta:</b> nadie gana monedas por acertar si se cumple o no.</li>
<li>Están prohibidos los retos peligrosos, sexuales, humillantes, ilegales, que involucren a menores, que pidan beber alcohol o
hacer daño a personas o animales, y los que se usen para pagar productos. Nadie está obligado a aceptar un reto.</li>
<li>Si crees que alguien marcó como cumplido un reto que no cumplió, denúncialo. Durante 14 días podemos anularlo: se quitan los
puntos y vuelven las monedas.</li>
<li>Los pozos de más de 500 monedas piden que quien transmite tenga cierto número de seguidores y de retos cumplidos.</li>
<li><b>Retos de Ventigo:</b> publicamos retos con un premio según cuántas personas los miren. Solo cuentan cuentas con correo verificado
que miren al menos 60 segundos. No cuentan las cuentas falsas ni las que entran a cambio de dinero.</li>
</ul>

<h2>5. Puntos y retiros (para quien transmite)</h2>
<ul>
<li>Quien recibe un regalo o cumple un reto recibe puntos equivalentes al 50% de las monedas gastadas. 1 punto = S/ 0,05.</li>
<li>Puedes retirar tus puntos en soles desde S/ 380 (7.600 puntos, unos US$ 100), sin comisión. Debes tener 18 años, verificar tu identidad
con DNI y retirar a una cuenta a tu nombre. El dinero llega en 2 a 3 días hábiles después de aprobado el retiro. Por seguridad, registrar o cambiar la cuenta pide tu contraseña, te avisamos por correo y puedes retirar 48 horas después.</li>
<li>Los puntos se pueden retirar 14 días después de recibirlos. Ese plazo sirve para detectar compras de monedas con
tarjetas robadas o desconocidas por su titular.</li>
<li>Revisamos cada retiro. Podemos retener o anular puntos que provengan de fraude, contracargos, cuentas falsas o de un
incumplimiento de las Normas de la comunidad.</li>
<li><b>Actividad inválida.</b> No cuentan los regalos que te envías con otras cuentas tuyas o creadas para eso, los que pagas o
pides a otros que te envíen a cambio de dinero o favores fuera de Ventigo, los intercambios de regalos acordados («yo te regalo,
tú me regalas») ni los hechos con programas automáticos. Sus puntos se anulan y la cuenta puede ser sancionada.</li>
<li>Si te pagamos de más por error, o después de pagarte descubrimos que los puntos venían de actividad inválida o de un
contracargo, podemos descontarlo de tus puntos actuales o futuros, y pedirte que lo devuelvas.</li>
<li>Cuida tu contraseña. Un retiro pedido con tu contraseña a la cuenta que registraste es válido, salvo que nos avises antes de
que lo paguemos (por eso te avisamos por correo y esperamos 48 horas cuando cambias la cuenta).</li>
<li>Lo que retiras es un ingreso tuyo. Eres responsable de declararlo y pagar los impuestos que correspondan. Podemos pedirte los
datos o comprobantes que exija la ley para pagarte y retener lo que la ley nos obligue a retener.</li>
</ul>

<h2>6. Si tu cuenta se cierra</h2>
<p>Si eliminas tu cuenta, pierdes las monedas que no hayas usado. Si registraste tu cuenta para cobrar, al eliminarla te
pagamos todos tus puntos, aunque no lleguen al mínimo de S/ 380; los que estén en espera se pagan cuando terminen sus 14 días. Si suspendemos o cerramos tu cuenta por una falta que no sea fraude,
igual puedes retirar los puntos que ganaste. Si es por fraude, podemos anular las monedas y los puntos relacionados.</p>

<h2>7. Cambios</h2>
<p>Podemos cambiar los precios de los paquetes o el valor del punto, o dejar de ofrecer monedas y regalos. Te avisaremos en
la app al menos 30 días antes. Los cambios no afectan las monedas que ya compraste ni los puntos que ya ganaste: si dejamos de
ofrecer regalos, podrás usar tus monedas hasta esa fecha y retirar todos tus puntos.</p>
`,
  },

  'eliminar-cuenta': {
    title: 'Eliminar tu cuenta de Ventigo',
    summary: 'Cómo eliminar tu cuenta y qué pasa con tus datos.',
    html: `
<h2>Desde la app</h2>
<ol>
<li>Abre Ventigo e ingresa a tu cuenta.</li>
<li>Ve a <b>Perfil → Configuración y actividad → Eliminar cuenta</b>.</li>
<li>Confirma con tu contraseña.</li>
</ol>
<p>Si tienes una tienda con pedidos pagados que aún no entregas, primero debes completarlos o cancelarlos.</p>

<h2>Sin la app</h2>
<p>Escribe a ${EMPRESA.correo} desde el correo de tu cuenta con el asunto «Eliminar mi cuenta». La eliminaremos y te
confirmaremos por correo.</p>

<h2>Qué se borra</h2>
<ul>
<li>Tu perfil (nombre, usuario, foto, biografía, enlace, teléfono) y tu acceso. Tus sesiones se cierran en todos tus
dispositivos.</li>
<li>Tus shorts, LIVE, comentarios y publicaciones dejan de mostrarse. Tu tienda y tus comunidades se cierran.</li>
<li>La selfie con DNI y las fotos de verificación de tu tienda.</li>
<li>Las monedas que no hayas usado se pierden. Antes de eliminar tu cuenta, retira tus puntos: puedes hacerlo aunque no
lleguen al mínimo.</li>
</ul>
<h2>Qué se conserva</h2>
<p>Los registros de pedidos, pagos y monedas, sin tus datos de perfil, el tiempo que exige la normativa tributaria y
contable, y lo necesario para atender denuncias o procesos en curso. Las copias de seguridad se borran solas en un
máximo de [PLAZO DE LAS COPIAS DE SEGURIDAD] días. Ver la <a href="/legal/privacidad">Política de privacidad</a>.</p>
`,
  },
};

const CSS = `body{margin:0;font:16px/1.6 system-ui,sans-serif;color:#17121C;background:#FFF9F5}
main{max-width:720px;margin:0 auto;padding:32px 20px 64px}h1{font-size:28px;line-height:1.2;margin:8px 0}
h2{font-size:19px;margin:32px 0 8px}a{color:#D6006A}.m{color:#6A6170;font-size:14px}
.d{background:#FFF1B8;border-radius:12px;padding:12px 16px;font-size:14px}li{margin:4px 0}
footer{margin-top:48px;padding-top:16px;border-top:1px solid #EADFE3;font-size:14px}
label{display:block;margin:12px 0;font-weight:600}label.r{font-weight:400;margin:6px 0}
input:not([type=radio]),textarea{display:block;box-sizing:border-box;width:100%;margin-top:4px;padding:10px 12px;font:inherit;font-weight:400;border:1px solid #D9CDD3;border-radius:10px;background:#fff}
button{margin-top:16px;background:#D6006A;color:#fff;border:0;border-radius:999px;padding:14px 28px;font:inherit;font-weight:700}
.l a{display:block;padding:14px 0;border-bottom:1px solid #EADFE3;text-decoration:none}.l span{display:block;color:#6A6170;font-size:14px}`;

export const shell = (title: string, body: string) => `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Ventigo</title><style>${CSS}</style></head>
<body><main>${BORRADOR ? '<p class="d">Borrador en revisión legal. Puede cambiar antes del lanzamiento.</p>' : ''}${body}
<footer><a href="/legal/reclamaciones">Libro de Reclamaciones</a> · <a href="/legal/privacidad">Privacidad</a> · <a href="/legal/terminos">Términos</a></footer></main></body></html>`;

export const renderPage = (p: LegalPage) =>
  shell(p.title, `<p class="m"><a href="/legal">Ventigo · Legal</a></p><h1>${p.title}</h1>
<p class="m">Última actualización: ${ACTUALIZADO}</p>${p.html}`);

export const renderIndex = () =>
  shell('Legal', `<h1>Ventigo · Legal</h1><div class="l">${Object.entries(PAGES)
    .map(([slug, p]) => `<a href="/legal/${slug}">${p.title}<span>${p.summary}</span></a>`).join('')}
<a href="/legal/reclamaciones">Libro de Reclamaciones<span>Registra un reclamo o una queja.</span></a></div>`);
