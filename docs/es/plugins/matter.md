# matter — dispositivos Matter a través del controlador Matter Server

Un plugin listo para usar que conecta los **dispositivos Matter**
(luces, enchufes, interruptores de pared, persianas/cortinas,
ventiladores, termostatos, cerraduras, sirenas y cada sensor que
haya en el tejido: tanto dispositivos Matter nativos como todo lo que
los puentes llevan al tejido) a holai. El cerebro de la integración
es el **[Matter
Server](https://github.com/matter-js/python-matter-server)** (el
demonio controlador Matter certificado de la Open Home Foundation):
empareja los dispositivos en su propio tejido y expone una **API
WebSocket** documentada oficialmente en el puerto 5580
(`start_listening` como volcado de nodos, eventos de atributos que
empuja el servidor, escrituras `device_command` / `write_attribute`,
emparejamiento por código `commission_with_code`). A bordo: una
caché de dispositivos del volcado de nodos, estados en vivo por
eventos, un mapeador de comandos con las escalas reales de Matter,
emparejamiento por código, un sondeo de estados y un historial de 5
minutos.

| | |
|---|---|
| Herramienta | `matter` (rol `kid`; scopes `devices:matter:read` / `devices:matter:write`) |
| Dashboard | Rejilla de dispositivos con interruptores/deslizadores/sensores, renombrado, emparejamiento por código, gráficos de historial, tarjetas widget |
| Ajustes | URL WebSocket del controlador Matter Server |
| Estado | filas de db `plugin-matter-*` (`config`, `aliases`, `hist-…`) — sin ficheros en disco |
| Servicios externos | El controlador **Matter Server** (el plugin trae su sidecar de compose) + una red Matter alcanzable (mDNS, IPv6) — degradación con pistas cuando faltan |

## Una casa, un controlador

Es una integración **a nivel de casa**: cada endpoint del tejido del
controlador es visible para quien pase la comprobación de rol/scope.
Los nombres de dispositivo son los que el dispositivo (o su puente)
lleva en `nodeLabel` — el botón renombrar guarda un alias local con
el que coincide el asistente de voz, sin tocar el tejido.

## Cómo funciona

- **Config: `url`** vive en `ctx.sqlStore`; la variable de entorno
  `MATTER_SERVER_URL` sirve como valor por defecto (gana el store).
  URL por defecto `ws://host.docker.internal:5580/ws` — ahí publica
  su WebSocket el sidecar incluido (Docker Desktop resuelve el host
  de serie; en un host Linux añade
  `extra_hosts: ["host.docker.internal:host-gateway"]` al servicio
  core o ejecuta el controlador en la red del proyecto y usa
  `ws://matter-server:5580/ws`).
- **Una conexión WebSocket.** Al conectar, el controlador responde
  con su información (id de tejido, versión de esquema y SDK);
  `start_listening` vuelca una vez todos los nodos emparejados y
  desde ese momento el controlador empuja eventos en vivo:
  `attribute_updated` (`[nodo, "endpoint/cluster/atributo", valor]`),
  `node_added` / `node_updated` / `node_removed`, `endpoint_removed`.
  Las lecturas nunca tocan la red y las respuestas de voz son
  instantáneas.
- **Los endpoints son dispositivos.** Cada endpoint con un tipo de
  dispositivo real (luces 0x0100…, enchufes, interruptores,
  cerradura, persianas, termostato, ventilador, sensores, sensor
  eléctrico …) se convierte en un dispositivo holai con la dirección
  `nodo:endpoint` — un interruptor de dos pulsadores son dos
  dispositivos, sin números de enchufe. Los endpoints raíz /
  agregador / nodo puenteado y los puramente utilitarios se
  saltan. Los nombres vienen de `nodeLabel` (los dispositivos
  puenteados llevan el suyo en BridgedDeviceBasicInformation), con
  respaldo en el nombre de producto y `nodo N endpoint E`.
- **El control** envía lo que Matter habla nativamente:
  `device_command` On/Off/Toggle (OnOff), MoveToLevelWithOnOff
  (brillo, nivel 0–254), MoveToHueAndSaturation + una escritura de
  nivel (color desde el HSV hablado; tono/saturación en la escala
  0–254), MoveToColorTemperature (temperatura de color en mireds,
  acotada al rango físico de la lámpara), una escritura
  `write_attribute` de TargetPositionLiftPercent100ths (persianas —
  Matter cuenta 0 = abierto, 10000 = cerrado; el plugin convierte el
  0–100 % "abierto" hablado), UpOrOpen/DownOrClose, una escritura de
  PercentSetting (velocidad del ventilador: las palabras
  low/medium/high o un porcentaje), escrituras de consigna Occupied
  de calefacción/refrigeración (°C × 100, elegidas según el
  SystemMode del termostato), una escritura de SystemMode
  (heat/cool/auto/off …), Lock/Unlock (cerradura). Tras la escritura
  el plugin espera (hasta ~2,5 s) el eco del atributo reportado —
  los dispositivos informan de forma asíncrona, así que la escritura
  queda confirmada antes de responder.
- **Las lecturas llegan en unidades reales.** El plugin convierte las
  escalas de Matter: temperatura y humedad × 100 → °C/%, presión
  (kPa × 10) → hPa, iluminancia (codificación log10) → lx,
  potencia/corriente/voltaje (mW/mA/mV) → W/A/V, energía (mWh) →
  kWh, batería (0–200) → %, posiciones de persiana a «porcentaje
  abierto». La acción hablada `value` clasifica las lecturas por su
  clave semántica, así que los ids numéricos de clusters de Matter
  nunca se asoman.
- **Disponibilidad**: el flag `available` del controlador es el
  estado real en línea del dispositivo; los nodos sin él cuentan
  como en línea (el plugin nunca inventa «offline»).
- **Emparejamiento**: en Matter la dirección es la inversa de la
  ventana de radio — **el código lo muestra el dispositivo**. `pair`
  envía `commission_with_code` con la cadena QR (`MT:…`) o el código
  manual de emparejamiento de un dispositivo en modo emparejamiento;
  el descubrimiento es solo por red (el sidecar no tiene
  Bluetooth). Tras el emparejamiento se actualiza el volcado de
  nodos y los nuevos endpoints aparecen en la rejilla.
- **Bucle de refresco**: cada 60 s el plugin mantiene vivo el
  WebSocket (reconexión automática tras una caída, y de nuevo
  `start_listening` al reconectar); cada 5 minutos las lecturas
  numéricas frescas de todos los dispositivos van al historial;
  poda diaria tras 370 días. Todo lo que cambia holai publica
  `matter.device` en el bus de eventos.

## Instalación

1. **Instala el plugin** (carpeta local `server/plugins/matter/`;
   reinicia el core para que el cargador lo recoja). El plugin trae
   un fichero de sidecar de compose (`docker-compose.yml`) con el
   controlador **Matter Server**; el instalador lo fusiona en la
   pila principal. El controlador necesita acceso real de red para
   mDNS: el servicio incluido corre con `network_mode: host` (la
   recomendación oficial — en Docker Desktop activa antes su
   función de host networking). Arranca:
   `docker compose up -d matter-server`. El tejido (claves de
   emparejamiento) vive en un volumen Docker — inclúyelo en las
   copias de seguridad.
2. **Empareja dispositivos en el tejido del controlador.** Pulsa el
   botón de emparejamiento del dispositivo y lee su código
   (pegatina QR / pantalla «emparejar» de su propia app) o — para
   dispositivos ya emparejados a otro controlador — haz que ese
   controlador abra una ventana de emparejamiento («compartir» el
   dispositivo) y pega el código mostrado. Introduce el código en
   la página del plugin (**Emparejar dispositivo**) — el
   controlador hace el resto.
3. **Da a los dispositivos nombres de habitación** («luz de
   cocina») — el nombre viaja al `nodeLabel`, que es lo que lee el
   plugin (renombrar en la app del dispositivo o en el frontend del
   puente también vale).
4. **Apunta la página del plugin al controlador**:
   `ws://host.docker.internal:5580/ws` ya es correcto para el
   sidecar incluido; pulsa **Probar**.
5. Sin un controlador alcanzable todo degrada a pistas accionables
   con el paso que falta exacto, en vez de fallar.

## Página de admin (`#/pui/matter`)

- **Conexión** — URL del controlador, **Probar** (conecta, vuelca el
  tejido y cuenta los dispositivos), **Eliminar**.
- **Añadir dispositivos nuevos** — un campo de código de
  emparejamiento + botón: el controlador empareja el dispositivo
  por red; los nuevos endpoints aparecen en la rejilla de abajo
  (renomíbralos ahí).
- **Dispositivos** — una rejilla de tarjetas (campo de filtro +
  «mostrar offline»): un interruptor real on/off para cada
  dispositivo conmutable, un deslizador de brillo en reguladores,
  posición de persiana + abrir/cerrar, cerradura, ±1° de
  termostato, lecturas de sensores en vivo (temperatura, humedad,
  potencia, energía, iluminancia, presión, batería, …) como líneas
  de tarjeta, una vista detallada de propiedades por dispositivo y
  un refresco global; auto-refresco cada 15 s. Un clic en el nombre
  de la tarjeta renombra el dispositivo en línea (✓ guarda el alias
  local, ✕/Esc cancela; vacío restaura el nombre del tejido) — el
  alias es aquello con lo que coinciden el asistente de voz y la
  búsqueda. El icono de gráfico de la tarjeta abre el
  **historial** (abajo).

## Historial y gráficos

Cada **5 minutos**, el plugin muestrea las propiedades numéricas
frescas de cada dispositivo en la base central — una fila por
dispositivo y día, podada tras **370 días** (un año de gráficos). El
icono de gráfico abre una ventana para ese dispositivo: cualquier
propiedad numérica como serie, periodos predefinidos (7 d / 30 d /
3 / 6 / 12 meses) o un rango propio, bucketing automático o fijo.
Para `power` el gráfico integra los buckets en energía (total del
periodo en `kWh`, línea acumulativa punteada); para contadores
(`energy`, ya en kWh) suma los deltas a través de los reinicios;
para sensores simples muestra la serie promediada con min/avg/max.

Ruta de historial: `GET /device/:id/history?from=&to=&bucket=&code=`.

## La herramienta `matter`

`POST /api/v1/tools/matter` (roles `user+`; los invitados no pueden —
como en los otros scopes de dispositivos de holai, los tokens kid
necesitan el grant de scope del admin):

| action | argumentos | efecto |
|---|---|---|
| `devices` | `query` opcional | lista de dispositivos con tipo, estado en línea y último status (filtrada por nombre si se da `query`) |
| `value` | `device`, `reading` opcional (`temperature`/`humidity`/`illuminance`/`pressure`/`voltage`/`current`/`power`/`energy`/`battery`), `dpCode` | lee las lecturas de sensores de un dispositivo y responde en palabras — preguntas como «qué temperatura hace en la cocina?»; las lecturas se dicen en unidades reales (°C/%, lx, hPa, V/A/W/kWh — el plugin convierte las escalas de Matter). La temperatura ambiente de un termostato responde a «temperatura» |
| `control` | `device`, `command`, `value` opcional | conmuta un dispositivo por nombre (con coincidencia difusa): `on`, `off`, `toggle`, `brightness` (0–100), `color` (`"h,s,v"`), `color_temp` (kelvin), `position` (0–100, persianas), `speed` (`low`/`medium`/`high` o un porcentaje), `temp` (°C, termostato), `mode` (heat/cool/auto/off …), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | detalle completo incluida la lista cruda de atributos (`dpCodes` con cluster, atributo, valor y la ruta `endpoint/cluster/atributo`) |
| `pair` | `code` (solo admin) | empareja un dispositivo desde su código de emparejamiento (cadena QR `MT:…` o el código manual); descubrimiento solo por red |
| `dp` | `device`, `dpCode`, `dpValue` (solo admin) | escritura cruda de atributo `"<endpoint>/<cluster>/<atributo>"` para lo que el mapeador no cubre |

El flujo típico del agente: `devices {query:"dormitorio"}` →
`control {device:"luz del dormitorio", command:"off"}`. Los nombres
ambiguos devuelven los nombres de dispositivo más cercanos en el
error para que el reintento de voz funcione. Para preguntas de
sensores basta `value {device:"cocina"}` — el texto de la respuesta
es lo que pronuncia el asistente.

Matter no tiene almacén de escenas del lado del controlador — las
escenas viven en los ecosistemas controladores (las apps del
teléfono), así que la herramienta no tiene acciones scenes/trigger.

## Rutas (backend de la página del plugin)

| Método/Ruta | Rol | Efecto |
|---|---|---|
| `GET /api/v1/plugins/matter/config` | admin | config + estado de conexión + info del controlador/tejido |
| `PUT /api/v1/plugins/matter/config` | admin | guarda `{url}` — reconecta |
| `DELETE /api/v1/plugins/matter/config` | admin | borra la config guardada |
| `GET /api/v1/plugins/matter/test` | admin | sonda de conexión: número de dispositivos + tejido + versión del SDK |
| `GET /api/v1/plugins/matter/devices` | user | lista de dispositivos con el último status |
| `GET /api/v1/plugins/matter/device/:id` | user | detalles incl. la lista cruda de atributos |
| `GET /api/v1/plugins/matter/device/:id/history` | user | series de gráficos |
| `POST /api/v1/plugins/matter/control` | user | comando mapeado `{device, command, value?}` |
| `PUT /api/v1/plugins/matter/device/:id/name` | user | guarda/elimina el alias local |
| `POST /api/v1/plugins/matter/refresh` | user | reconecta el cliente y vuelve a volcar el tejido |
| `POST /api/v1/plugins/matter/pair` | admin | `{code}` empareja un dispositivo |
| `POST /api/v1/plugins/matter/device/:id/commands` | admin | escritura cruda de atributo `{path: "cluster/atributo", value}` en el endpoint del dispositivo |

## Tests

`server/tests/matter.js` corre completamente offline contra un
**cliente WebSocket falso** que interpreta al controlador (responde
a cada comando de la API y puede empujar eventos de atributo):
`node tests/matter.js`. Verifica el flujo de conexión (info del
servidor, volcado `start_listening`), el modelo endpoint→dispositivo
(puentes, nodos individuales, endpoints utilitarios saltados,
nombres), las claves de estado semánticas con todas las
conversiones de unidades, las actualizaciones en vivo por eventos
(atributo/nodo/endpoint), el mapeo de comandos para reguladores/
interruptores/enchufes/persianas/ventiladores/termostatos/
cerraduras (incl. HSV, kelvin, la escala invertida de persiana y el
escalado de consignas), la coincidencia difusa de nombres con
sugerencias, las frases de `value` (listas de palabras
multilingües, en/ru), el emparejamiento (solo admin, código de red),
las rutas de config, muestreo + agregación de historial + la ruta
de gráfico y el control de roles.

## Resolución de problemas

- **`controller unreachable`** — URL errónea o el sidecar no está
  arrancado: `docker compose up -d matter-server`. Dentro de Docker
  Desktop `ws://host.docker.internal:5580/ws` ya es correcto; en un
  host Linux añade al servicio core la asignación host-gateway para
  `host.docker.internal` (o corre el controlador en la red del
  proyecto y usa `ws://matter-server:5580/ws`).
- **El emparejamiento falla** — el dispositivo no está en modo de
  emparejamiento (pulsa de nuevo su botón), el código está mal
  escrito o el camino de red al dispositivo está roto: Matter
  necesita mDNS + IPv6 en la LAN; los logs del controlador dicen de
  qué lado está el fallo.
- **Test OK pero ningún dispositivo** — el tejido aún no tiene
  dispositivos emparejados: emparéjalos (ver Instalación) y pulsa
  **Refrescar**.
- **Un dispositivo responde «command not available»** — sus clusters
  no ofrecen una escritura coincidente (p. ej. un sensor puro): la
  acción `dp` escribe cualquier atributo crudo que el dispositivo
  acepte (la vista de propiedades enumera las rutas).
- **Un dispositivo está offline justo tras el emparejamiento** — los
  dispositivos a pila duermen; el controlador los marca disponibles
  cuando vuelven a informar. Sin señal de disponibilidad el plugin
  cuenta los dispositivos como en línea.
- **El código de emparejamiento ya está usado** — un dispositivo
  sostiene un número limitado de tejidos; libera uno en la app del
  dispositivo (o en la lista de tejidos del controlador) e
  inténtalo de nuevo.
- **Los dispositivos nuevos no aparecen** — pulsa **Refrescar**
  (revuelca el tejido) o espera al siguiente tick de warmup.
