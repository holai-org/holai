# tuya — dispositivos del ecosistema Tuya

Un plugin preconstruido que conecta **dispositivos del ecosistema
Tuya** (las apps Tuya Smart / Smart Life: luces, enchufes,
interruptores, persianas/cortinas, ventiladores, aire acondicionado,
cerraduras, sirenas, purificadores …) a holai: la **nube Tuya IoT**
es el cerebro, y el plugin habla por los dos canales de Tuya — el
OpenAPI firmado (credenciales del proyecto) y el canal sharing de
vinculación de la app (QR bind vía la app Tuya). Trae un mapeador de
códigos DP, una caché de dispositivos, enlaces de escena (scene
links) y un sondeador de estado.

## Cuenta única de la casa

Esta es una **integración a nivel de casa**:
tras el bind queda vinculada una cuenta de app Tuya, y cada
dispositivo de esa cuenta es visible para quien pase el gate de
rol/scope del tool. No hay capa de identidad por persona — la cuenta
de la app posee el hogar entero.

## Dos formas de entrar

- **Vincular la app por QR** — introduce el **código de usuario** de tu app Tuya Smart / Smart Life
  (en la app: **Yo** → ⚙ → **Cuenta y seguridad** → **"Código de
  usuario"**, abajo del todo), pulsa *Generate QR* y escanea el código
  con la app (**+** → **Escanear**). Detrás está el canal de login
  compartido de Tuya (cliente `HA_3y9q4ak7g4ephrvke`, esquema
  `haauthorize`, sobrescribible mediante las variables de env
  `TUYA_QR_CLIENT_ID` / `TUYA_QR_SCHEMA`): el escaneo devuelve
  uid, endpoint y un conjunto de sharing tokens, y el plugin habla
  entonces el "sharing transport" de Tuya (payloads cifrados con
  AES-GCM y firma de cabeceras HMAC) — no hace falta ningún proyecto
  IoT en iot.tuya.com.
- **Credenciales del proyecto** — el access id + secret de tu propio
  proyecto cloud más el uid de la cuenta de app vinculada (la ruta
  clásica de abajo). Una razón para preferirlo: el acceso bruto
  completo a los DP puede diferir entre los canales, y solo las
  credenciales del proyecto casan con tus propias API keys.

El modo activo aparece en la página del plugin
(`{mode: 'qr' | 'project'}`); un unlink del QR restaura las
credenciales del proyecto como camino de datos. Los dispositivos con
control LAN pueden además pasarse al **control directo por red local**
(ver «Modo LAN local» más abajo), para que sigan funcionando sin
internet.

## Modo LAN local (estilo tinytuya)

Los dispositivos que admiten **control LAN** se pueden gobernar
**directamente por la red local** — el mismo enfoque de tinytuya/
tuya-local: TCP puerto 6668, AES-ECB (protocolo 3.1–3.4) o AES-GCM
(3.5) con la `local_key` del dispositivo, el handshake de clave de
sesión en 3 pasos para 3.4/3.5 e integridad CRC32/HMAC/GCM según la
revisión del protocolo. Lo que necesita cada dispositivo:

- **`local_key`** — viene de la lista de dispositivos de la nube (el
  modo de proyecto la incluye; el canal sharing QR normalmente no, así
  que el modo local es una función de las credenciales de proyecto,
  salvo que la clave se guardara antes).
- **El dispositivo en la misma red que el servidor** y el **control LAN
  activado** en la app de Tuya (ajustes del dispositivo → «Actualización
  del dispositivo» / control LAN). El protocolo 3.5 con su handshake
  está soportado; los sensores Zigbee a batería detrás de un hub, no.
- **Qué dispositivos califican** — el catálogo de
  [make-all/tuya-local `DEVICES.md`](https://github.com/make-all/tuya-local/blob/main/DEVICES.md)
  (~1500 modelos: calefactores, AAs, termostatos, ventiladores,
  purificadores, electrodomésticos, medidores/automáticos, enchufes,
  interruptores de pared, iluminación, persianas, aspiradoras, cerraduras,
  sirenas, timbres, alarmas, válvulas …) es la referencia; holai decide
  **por dispositivo** sondeándolo de verdad (la prueba en seco), así que
  funciona todo lo que responda por LAN, con lista o sin ella.

Flujo por dispositivo en la página del plugin (prueba en seco →
conmutación, totalmente reversible):

1. **Escanear LAN** — broadcasts UDP (6666/6667) más un barrido TCP de
   la /24 local por el puerto 6668; el barrido es lo que funciona desde
   un bridge de Docker (los broadcasts de la LAN nunca llegan allí).
   Los candidatos salen de la lista de dispositivos de la nube; la IP y
   la versión de protocolo halladas se guardan.
2. **Probar (prueba en seco)** — lee el estado del dispositivo por la
   LAN con la `local_key` guardada y construye el **mapa DP** (código DP
   de nube → id numérico dp local) a partir de las especificaciones de
   la nube (`v1.1 …/specifications` trae `dp_id`); cuando no las trae,
   una coincidencia exacta de valores entre el estado de nube y el
   estado local vivo resuelve los códigos no ambiguos (las regletas
   multientorno con valores iguales pueden quedarse solo en nube).
3. **Usar LAN / Volver a la nube** — el conmutador. Activar vuelve a
   sondear el dispositivo primero; luego el dispositivo recibe la
   insignia verde **LAN** y todo su tráfico de control/estado/valores/
   historial va primero por la LAN, con la nube como respaldo automático
   ante cualquier fallo de red. **Olvidar** borra la configuración
   guardada.

Disponibilidad: la caché de dispositivos se conserva si la nube no
responde, así que los dispositivos en modo LAN siguen siendo
controlables y su estado/historial sigue muestreándose **sin internet**;
para el asistente de voz nada cambia (incluidos el conmutador y la
compuerta de consentimiento de la actuación) — `control` simplemente
responde más rápido y funciona offline.

Rutas (admin): `GET /local` (estado por dispositivo + subredes
detectadas), `POST /local/scan` (`{subnet?}` — por defecto la variable
de entorno `LAN_SUBNET`, si no la propia /24), `POST /local/test` (`{id, ip?}` — la prueba en seco),
`PUT /local/:id` (`{enabled}`), `DELETE /local/:id`.

## Cómo funciona

- Credenciales: `accessId`/`accessSecret`/`uid`/`region` (modo
  proyecto) viven en `ctx.sqlStore`, las variables de env
  `TUYA_ACCESS_ID`, `TUYA_ACCESS_SECRET`, `TUYA_USER_ID`,
  `TUYA_REGION` funcionan como valores por defecto (gana el store);
  `TUYA_BASE_URL` y `TUYA_QR_BASE` sobrescriben los endpoints (los usa
  la prueba offline).
- Tokens: `GET /v1.0/token?grant_type=1`, refrescado vía
  `grant_type=3` + refresh token antes de la expiración, y re-pedido
  ante un 401 de la nube. La firma de peticiones sigue las reglas del
  OpenAPI: HMAC-SHA256 sobre `client_id + access_token + t` (+ MD5 del
  cuerpo JSON para POST/PUT).
- Ciclo en segundo plano: cada 60 s refresca el token y la caché de
  dispositivos; todo lo que cambie holai publica `tuya.device` en el
  event bus.
- Datos de dispositivos: en modo proyecto
  `GET /v1.0/users/{uid}/devices`; en modo QR las rutas del SDK
  sharing (`/v1.0/m/life/users/homes` → `/v1.0/m/life/ha/home/devices`,
  las especificaciones `/v1.1/m/life/:id/specifications` por dispositivo
  se traen de forma perezosa para el control). Ambas van a caché
  (estado aplastado a códigos DP); el control publica comandos DP
  mapeados (`/v1.0/devices/:id/commands` / `/v1.1/m/thing/:id/commands`).
- Escenas: `GET /v1.0/homes/{home_id}/scenes` del hogar (la primera
  casa de la cuenta salvo que `homeId` esté configurado en la UI) con
  `POST .../trigger`.

## Configuración

1. **Instala el plugin** (carpeta local `server/plugins/tuya/`;
   reinicia el core para que el loader lo recoja).
2. **Preferente, QR**: en la página del plugin introduce el **código
   de usuario** de la app (ver "Dos formas de entrar") → *Generate
   QR* → escanea con la app → la página pasa al estado vinculado, la
   lista y el control van en directo. El token del escaneo vive ~24 h
   y el plugin lo refresca automáticamente.
3. Alternativa, **credenciales del proyecto**: regístrate en
   [iot.tuya.com](https://iot.tuya.com) (el tier gratuito basta para
   hogares personales), crea un **Cloud project** (nombre cualquiera,
   industria "Smart Home"), anota el **Client ID** y el **Client
   secret**; en el proyecto abre *Devices → Linked Tuya-App Accounts*
   y vincula la cuenta de tu app "Tuya Smart"/"Smart Life" (escanea el
   QR generado con tu app, o copia el valor **Member/uid**); rellena
   el panel de credenciales y pulsa **Test**.
4. Sin ninguna vinculación todo degrada a pistas accionables con el
   paso exacto que falta, en lugar de fallar.

## Página de administración (`#/pui/tuya`)

- **Vincular la app por QR** (el panel principal) — entrada de código
  de usuario, *Generate QR* renderiza el código `tuyaSmart--qrLogin`,
  un sondeo automático pasa a "vinculado como ..." en cuanto la app
  confirma; *Unlink* expira el terminal sharing y vuelve al modo
  proyecto.
- **Credenciales (admin)** — plegadas por defecto para el flujo
  QR-primero (los expertos las despliegan): client id, client secret
  (write-only, guardado enmascarado después), uid, selector de región
  + endpoint propio opcional + hogar preferido; **Test** verifica el
  camino de la firma/token y cuenta los dispositivos alcanzables.
  Una instalación solo en modo proyecto despliega el panel
  automáticamente.
- **Dispositivos** — una cuadrícula de tarjetas (cuadro de filtro por
  habitaciones + un toggle "mostrar offline"): un interruptor real de
  on/off para cada dispositivo conmutable (`switch_led`/
  `switch_1..6`/`power`), deslizadores de brillo y de posición de la
  persiana, botones de abrir/cerrar + bloquear/desbloquear, botones de
  velocidad del ventilador, controles de temperatura ±1°, lecturas de
  sensores en vivo (temperatura, humedad, potencia, voltaje, batería,
  …) como líneas de tarjeta, una vista de detalles de DP crudos por
  dispositivo y un refresco global; auto-refresco cada 15 s.
  Los códigos DP se muestran con etiquetas legibles (interruptor,
  brillo, temperatura de color, medidores de energía, coeficientes
  de calibración, sensores de ambiente …) siguiendo los juegos de
  códigos DP estándar de Tuya; los códigos sin correspondencia
  quedan crudos.
  Un clic
  en el nombre de la tarjeta renombra el dispositivo en línea (✓
  guarda el alias local, ✕/Esc cancela; una entrada vacía restablece
  el nombre propio de la app) — el alias es con lo que coinciden el
  asistente de voz y la búsqueda. El icono de gráfica de la tarjeta
  abre la **gráfica de historial** (ver abajo).
  Los dispositivos con configuración de modo local muestran una insignia
  **LAN** en la tarjeta (verde = modo LAN activo) que abre el modal del
  modo local: prueba en seco (opcionalmente con una IP introducida a
  mano), «Usar LAN» / «Volver a la nube», «Olvidar». Debajo de la
  cuadrícula está el panel **Modo LAN local** (solo admin) con el botón
  «Escanear LAN» y el campo de subred.

## Historial y gráficas

Cada **5 minutos** el plugin muestrea los valores DP numéricos frescos
de cada dispositivo online (en modos proyecto y QR por igual) en la db
central — una fila de store del plugin por dispositivo y día, podada
tras **370 días** (un año de gráficas). También aterrizan ahí los DPs
tipo calibración (`voltage_coe`, `electric_coe`, `power_coe`,
`electricity_coe` — las constantes propias de los medidores, útiles
para interpretar las lecturas brutas de, por ejemplo, un disyuntor
inteligente de 63 A).

El icono de gráfica de cada tarjeta abre un modal para ese
dispositivo:

- **Punto de datos** — cualquier DP numérico que el dispositivo
  reportara (`power`, `add_ele`, coeficientes, …; `power` es la
  elección por defecto).
- **Periodos predefinidos** — 7 días / último mes / 3 meses /
  6 meses / último año, o un rango de fechas **personalizado**.
- **Intervalo** — auto (de 15 min → 1 día según el lapso) o fijo
  5 / 15 / 30 / 60 minutos, 1 día, 1 mes.
- La gráfica dibuja la serie promediada más una **línea acumulativa
  discontinua**: para los DPs de tipo `power` integra los buckets en
  energía (`kWh` mostrado como total del periodo), para medidores
  acumulativos (`add_ele`, …) acota los reinicios del medidor y suma
  las deltas, para sensores simples muestra una suma corriente.
  Min/avg/max del periodo van en la fila de cabecera.

Ruta de historial:
`GET /device/:id/history?from=&to=&bucket=&code=` devuelve
`{code, kind (power|counter|sensor), series, cumulative, total, min,
avg, max, bucketMs, sampleCount, codes}` — `empty: true` con los
`codes` conocidos cuando aún no ha caído nada en la ventana (por
ejemplo justo después de instalar el plugin: el muestreador llena a
partir de ahora).
- **Escenas** — los enlaces de escena del hogar configurado con un
  botón de trigger.

## El tool `tuya`

`POST /api/v1/tools/tuya` (roles `user+`; scopes `devices:tuya:read` /
`devices:tuya:write`; los invitados no pueden usar el tool — como en
los demás scopes de dispositivos de holai, los kid tokens necesitan el
grant de scope del admin):

| action | args | qué hace |
|---|---|---|
| `devices` | `query` opcional | lista de dispositivos con tipo, estado online y estado aplastado (filtrada por nombre cuando se da `query`) |
| `value` | `device`, `reading` opcional (`temperature`/`humidity`/`voltage`/`current`/`power`/`energy`/`illuminance`/`battery`), `dpCode` | leer los valores de sensor de un dispositivo y responder en palabras llanas — preguntas del estilo "¿qué temperatura hace en la cocina?": el asistente empareja el nombre del dispositivo (habitación), las lecturas se dicen en unidades reales (°C/%RH, V/A/W; los enteros escalados de sensor ya están convertidos). `power` responde con el consumo en este momento (W, escalado según la especificación del dispositivo); `energy` responde con el contador acumulado del medidor (bruto — convertirlo a kWh requiere los coeficientes de calibración `_coe` del propio dispositivo); cuando falta una de las dos familias la herramienta responde a partir de la otra con una redacción honesta en lugar de inventar una unidad |
| `control` | `device`, `command`, `value` opcional, `outlet` (regletas multienchufe 1–6) | conmutar un dispositivo por (nombre fuzzy-matcheado): `on`, `off`, `toggle`, `brightness` (0–100), `color_temp` (0–100), `color` (`"h,s,v"`), `position` (0–100, persianas), `speed` (ventilador: `low`/`medium`/`high`), `temp` (°C, aire acondicionado), `mode` (modo aire/ventilador), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | detalle completo del dispositivo incl. la lista bruta de código/valor DP |
| `scenes` | — | enlaces de escena del hogar (nombre + habilitado) |
| `trigger` | `sceneId` | ejecutar un enlace de escena |
| `dp` | `device`, `dpCode`, `dpValue` | escritura bruta de código DP para dispositivos no mapeados (solo admin) |

El flujo típico del agente: `devices {query:"bedroom"}` → `control
{device:"bedroom light", command:"off"}`. Los nombres ambiguos
devuelven los nombres de dispositivo más cercanos en el error, para que
la pregunta de seguimiento de voz funcione.
Para preguntas de sensor el flujo es simplemente `value
{device:"kitchen"}` — el texto de la respuesta es lo que dice el
asistente; el proveedor Ollama responde esto con la misma decisión de
una sola herramienta que los demás proveedores, y el matcher de
palabras clave hace fallback a `value` automáticamente cuando hay un
nombre de dispositivo sin una acción explícita.

Los dispositivos sin un conjunto de DP reconocido siguen listados
(tipo `other`) — `status` muestra sus códigos brutos para el action
`dp`.

## Rutas (backend de la página del plugin)

| Método/Ruta | Rol | Qué |
|---|---|---|
| `GET /api/v1/plugins/tuya/config` | admin | credenciales enmascaradas + endpoint/hogar resueltos |
| `PUT /api/v1/plugins/tuya/config` | admin | guardar `{accessId, accessSecret, uid, region, baseUrl?, homeId?}` — un `accessSecret` vacío mantiene el guardado |
| `DELETE /api/v1/plugins/tuya/config` | admin | eliminar las credenciales guardadas |
| `POST /api/v1/plugins/tuya/qr-link` | admin | `{userCode}` → crear un bind de QR pendiente (token del canal de login) |
| `GET /api/v1/plugins/tuya/qr-svg` | admin | el QR pendiente como SVG (`tuyaSmart--qrLogin?token=…`) |
| `GET /api/v1/plugins/tuya/qr-status` | admin | sondear el bind pendiente; cuando la app lo escanea, guarda la info de sharing tokens e informa `bound` |
| `DELETE /api/v1/plugins/tuya/qr-link` | admin | expira el terminal sharing y desvincula |
| `GET /api/v1/plugins/tuya/test` | admin | auth real + prueba de la lista de dispositivos (cuenta dispositivos, informa de errores) |
| `GET /api/v1/plugins/tuya/devices` | user | lista de dispositivos fresca con estado aplastado |
| `GET /api/v1/plugins/tuya/device/:id` | user | detalle incl. códigos DP brutos |
| `GET /api/v1/plugins/tuya/device/:id/history` | user | serie para la gráfica: `from`/`to`/`bucket`/`code`, agregada + acumulativa + total del periodo |
| `POST /api/v1/plugins/tuya/control` | user | control mapeado `{device, command, value?, outlet?}` (la misma ruta que usan los botones rápidos) |
| `PUT /api/v1/plugins/tuya/device/:id/name` | user | guardar/quitar el alias local de un dispositivo (`{name}`; vacío = volver al nombre propio de la app) |
| `POST /api/v1/plugins/tuya/refresh` | user | tirar la caché y volver a traerla |
| `POST /api/v1/plugins/tuya/device/:id/commands` | admin | comandos DP brutos `[{code,value}]` |
| `GET /api/v1/plugins/tuya/scenes` | user | escenas del hogar |
| `POST /api/v1/plugins/tuya/scene/:id/trigger` | user | ejecutar una escena (publica `tuya.scene`) |
| `GET /api/v1/plugins/tuya/local` | admin | estado del modo local por dispositivo + subredes detectadas |
| `POST /api/v1/plugins/tuya/local/scan` | admin | descubrir dispositivos LAN (`{subnet?}`) — broadcast UDP + barrido TCP de la /24 |
| `POST /api/v1/plugins/tuya/local/test` | admin | prueba en seco `{id, ip?}` — sondea el dispositivo por la LAN y construye el mapa DP |
| `PUT /api/v1/plugins/tuya/local/:id` | admin | conmutador `{enabled}` (vuelve a sondear antes de activar) |
| `DELETE /api/v1/plugins/tuya/local/:id` | admin | olvidar la configuración local guardada |

## Pruebas

`server/tests/tuya.js` corre completamente offline contra un **Tuya
OpenAPI falso** y un **canal sharing falso** (`node tests/tuya.js`):
67 comprobaciones — verifica la firma de peticiones en ambos
transportes (los falsos recalculan cada HMAC/X-sign y el sobre
AES-GCM), los caminos de expiración/refresh del token, la caché de
dispositivos, el mapeo de comandos para luces/enchufes/persianas/
ventiladores, el emparejamiento fuzzy de nombres con pistas del más
cercano, la lista/trigger de escenas, las rutas de config (secret
enmascarado, write-only), el flujo de bind QR de principio a fin y el
role gating. `TUYA_BASE_URL` + `TUYA_QR_BASE` apuntan el plugin a los
falsos.

`server/tests/tuya-local.js` (`node tests/tuya-local.js`) cubre el modo
LAN local contra **dispositivos simulados que hablan el protocolo real
por cable** (3.3, 3.4 con el handshake de clave de sesión, 3.5 con GCM y
el override device22 «data unvalid»): round-trips de códecs,
descifrado de broadcasts de descubrimiento (los tres formatos), el
mapeo DP (spec `dp_id` y el respaldo por coincidencia de valores), la
autodetección de protocolo (`probeVersion` incl. el rechazo de clave
incorrecta) y el flujo del plugin de principio a fin — prueba en seco,
activación, control LAN-first (sin llamada a la nube), lectura de
estado, respaldo en nube cuando el dispositivo desaparece de la LAN,
desactivación y olvido.

## Solución de problemas

- **`token failed (status 100/...)`** — el par access id/secret está
  mal o el proyecto nunca se activó; el código de estado es el propio
  de Tuya.
- **"QR code not scanned yet"** — el QR no se escaneó a tiempo.
  Genera uno nuevo; el escaneo debe ocurrir en cuestión de minutos.
- **`nickname/username empty` tras un escaneo** — la cuenta de la app
  confirmó pero el canal sharing respondió sin el perfil de usuario;
  pulsa Unlink y vincula de nuevo (el conjunto de tokens sigue válido,
  pero a la página le falta el cambio de perfil).
- **El escaneo del QR cae en "device not found"** — el código de
  usuario pertenecía a otra región de app Tuya que el endpoint del
  plugin; no hay nada que corregir del lado del servidor — el QR lleva
  su propio canal.
- **`uid ... has no devices`** — la cuenta de la app no está vinculada
  al proyecto de la nube (paso 3 de la Configuración); vincúlala en la
  plataforma IoT y refresca.
- **`Tuya request failed (status 1106)`** — el uid pertenece a otra
  región de app que el endpoint configurado (un mismatch "server near
  Europe / China mainland").
- **El dispositivo no hace nada** — está online, pero sus códigos DP no
  se reconocen (tipo `other`); abre `status` y usa `dp` con el
  código/valor exacto para juguetes específicos por categoría, o
  comprueba la categoría del dispositivo en la plataforma de Tuya.
- **Dispositivos Hero con DP de countdown/humedad ignoran `control`** —
  solo los códigos core están mapeados; los códigos brutos siempre
  funcionan vía `dp`.
- **Escenas vacías** — la cuenta vinculada no tiene un hogar con
  enlaces de escena, o el `homeId` configurado apunta a otro sitio.
- **El escaneo LAN no encuentra nada** — el contenedor del servidor
  llega a la LAN por NAT: los broadcasts nunca llegan allí, así que el
  escaneo usa el barrido TCP de la subred configurada (por defecto la
  variable de entorno `LAN_SUBNET`, si no la /24 propia del servidor —
  dentro de Docker es la red del bridge; define `LAN_SUBNET=192.168.1.0/24`
  en el entorno del compose o escribe tu subred de casa en el panel).
  Comprueba también que los dispositivos estén en línea y que el control
  LAN esté activado en la app.
- **La prueba local falla para un dispositivo** — `local_key` errónea o
  ausente (reemparejar el dispositivo la invalida: refresca la lista de
  dispositivos), control LAN desactivado en la app, o un protocolo que
  el dispositivo no habla.
- **Un dispositivo en modo LAN dejó de responder** — holai regresa
  automáticamente a la nube para control y estado; la insignia verde LAN
  permanece pero el registro muestra el respaldo. Vuelve a poner el
  dispositivo en el rango Wi-Fi o desactiva su modo LAN.
