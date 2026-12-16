# zwave — dispositivos Z-Wave vía Z-Wave JS UI

Un plugin preconstruido que conecta **dispositivos Z-Wave** (luces,
enchufes, interruptores de pared, persianas/estores, ventiladores,
termostatos, cerraduras, sirenas y cualquier sensor que entreviste el
controlador) a holai. El cerebro de la integración es
**[Z-Wave JS UI](https://zwave-js.github.io/zwave-js-ui/)** (el gateway
Z-Wave estándar): habla con el controlador USB y publica todo en un
**broker MQTT**; el plugin dialoga con ese broker usando la API de
tópicos documentada oficialmente (`<prefix>/<nodo>/…/set` para escritura
de valores, las APIs del gateway `getNodes`/`startInclusion`/escenas,
`<nodo>/status` para disponibilidad, `<nodo>/nodeinfo` para detalles).
Incluye caché de dispositivos desde la respuesta `getNodes`, estado en
vivo por suscripción, un mapeador de comandos, invocación de escenas,
gestión de inclusión, un sondeador de estado y muestreo de historial de
5 minutos.

| | |
|---|---|
| Herramienta | `zwave` (rol `kid`; scopes `devices:zwave:read` / `devices:zwave:write`) |
| Dashboard | Rejilla de dispositivos con interruptores/deslizadores/sensores, renombrar, botón de inclusión, escenas, gráficas de historial, tarjetas widget de runtime |
| Ajustes | URL del broker MQTT, tópico base, nombre del gateway, usuario/contraseña |
| Estado | filas de db `plugin-zwave-*` (`config`, `aliases`, `hist-…`) — sin ficheros en disco |
| Servicios externos | Un **broker MQTT** (el plugin trae un sidecar `mosquitto`) + **Z-Wave JS UI** (sidecar, necesita el controlador USB pasado al contenedor) — ambos degradan con pistas cuando faltan |

## Un hogar, un broker

Esta es una integración **a nivel de casa**: todos los dispositivos de
la red Z-Wave son visibles para quien pase la verificación de
rol/scope. Los nombres de dispositivo son los que les diste en el
gateway (el botón de renombrar guarda un alias local con el que coincide
el asistente de voz, sin tocar el controlador).

## Cómo funciona

- **Config: `url` / `base` / `name` / `username` / `password`** viven en
  `ctx.sqlStore`; las variables de entorno `ZWAVE_MQTT_URL`,
  `ZWAVE_MQTT_BASE`, `ZWAVE_MQTT_NAME`, `ZWAVE_MQTT_USERNAME`,
  `ZWAVE_MQTT_PASSWORD` funcionan como valores por defecto (la store
  gana). URL por defecto `mqtt://mosquitto:1883` (el sidecar incluido),
  tópico base por defecto `zwave`, nombre de gateway por defecto
  `zwave-js-ui` (el campo «name» de los ajustes MQTT del gateway).
- **Una conexión MQTT** se suscribe a `<base>/#`. La lista de
  dispositivos viene de la **llamada a la API `getNodes` del gateway**
  (nombres, ubicaciones, información del producto y cada valueId con sus
  capacidades); los tópicos de valores retained llenan la caché de
  estado en vivo, así que las lecturas nunca tocan la red y las
  respuestas de voz son instantáneas. Los tópicos `…/status` llevan el
  indicador listo/muerto y `…/nodeinfo` fusiona renombres y cambios de
  producto.
- **Modos de tópicos**: el gateway publica los valores bien como
  `<ubicación>/<nombre>/<Clase>/endpoint_N/<Propiedad>` (modo named),
  bien como `<ubicación>/<id>/<cc>/<endpoint>/<property>` (modo
  valueId), además de formas con ubicación-nombre unidas para
  status/nodeinfo. El plugin registra todas las formas por nodo desde la
  respuesta `getNodes` y atribuye cada tópico entrante con exactitud: el
  valor de un contador se registra bajo ambas claves de propiedad, un
  enchufe multicanal bajo sus endpoints.
- **Control** publica `{"value": …}` al tópico del valor + `/set`:
  `targetValue` `true/false` (interruptores binarios), niveles `0–99`
  (dimmers: on/off lleva al máximo/mínimo), `targetColor` `"#rrggbb"`
  (convertido del HSV hablado), `setpoint` en °C (termostatos, recortado
  al rango del valor), `mode` por etiqueta de estado, `targetMode`
  `true/false` (cerraduras). Los dispositivos multicanal aceptan un
  número de enchufe que mapea al endpoint. Tras publicar, el plugin
  espera (hasta ~3 s) el eco del valor reportado (`currentValue`) antes
  de responder — los dispositivos Z-Wave reportan de forma asíncrona.
- **Disponibilidad**: los nodos con reporte de estado muestran su estado
  real; sin él cuentan como en línea (el plugin nunca inventa
  "desconectado").
- **Inclusión**: `permit` inicia la inclusión (API `startInclusion`) y la
  detiene sola tras la ventana (10–300 s, por defecto 60); la página de
  administración muestra la cuenta atrás. Los dispositivos seguros (S2)
  confirman su clave en el frontend del gateway; el emparejamiento es el
  botón del dispositivo.
- **Bucle de refresco**: cada 60 s el plugin mantiene viva la conexión
  MQTT (el cliente reconecta solo) y recarga la lista de nodos tras una
  reconexión; cada 5 minutos las lecturas numéricas frescas de todos los
  dispositivos se muestrean en el historial; poda diaria tras 370 días.
  Todo lo que holai cambia publica `zwave.device` en el bus de eventos.

## Puesta en marcha

1. **Instala el plugin** (carpeta local `server/plugins/zwave/`;
   reinicia el core para que el cargador lo recoja). El plugin trae un
   fichero compose de sidecars opcional (`docker-compose.yml`) con
   **mosquitto + zwave-js-ui**; el instalador lo fusiona en la pila
   principal. Z-Wave JS UI necesita el **controlador USB**: ajusta el
   mapeo `devices:` del servicio (la ruta estable `/dev/serial/by-id/…`
   de tu stick, mapeada a `/dev/zwave`) y arranca: `docker compose up -d
   mosquitto zwave-js-ui`.
2. **Configuración inicial en el frontend del gateway** (puerto `8091`
   del contenedor, publicado en `127.0.0.1:8098`): Ajustes → Z-Wave →
   Serial Port `/dev/zwave`; luego Ajustes → MQTT: activa el gateway,
   URL del broker `mqtt://mosquitto:1883`, prefijo de tópicos `zwave` (la
   base por defecto del plugin). Esta configuración única se hace en la
   interfaz propia del gateway — no ofrece configuración por variables
   de entorno.
3. **Incluye dispositivos** (frontend del gateway → "Add node"/inclusión,
   o el botón **Abrir red** de la página del plugin → botón de
   emparejamiento del dispositivo) y ponles **nombres de habitación**
   ("kitchen light").
4. **Configura el plugin** en su página: URL del broker (dentro de la red
   compose `mqtt://mosquitto:1883` ya es correcta), tópico base, nombre
   del gateway (el de los ajustes MQTT del gateway) y credenciales
   opcionales del broker; pulsa **Probar**.
5. Sin un broker accesible todo degrada a pistas accionables con el paso
   que falta exacto, en lugar de fallar.

Ejecutar Z-Wave JS UI en otro sitio (una Raspberry Pi, el add-on Z-Wave
JS de Home Assistant con su propio gateway MQTT, …) es igual de válido —
el plugin solo necesita la URL del broker, el tópico base y el nombre
del gateway.

## Página de administración (`#/pui/zwave`)

- **Conexión** — URL del broker, tópico base, nombre del gateway,
  usuario/contraseña (contraseña write-only), **Probar** (conecta, carga
  la lista de nodos y cuenta dispositivos), **Quitar**.
- **Añadir dispositivos nuevos** — un botón de inclusión con chip de
  cuenta atrás: abre la red durante 60 s (o la duración elegida), se
  detiene solo; los dispositivos seguros confirman su clave en el
  frontend del gateway.
- **Dispositivos** — una rejilla de tarjetas (caja de filtro + "mostrar
  desconectados"): un interruptor on/off real para cada dispositivo
  conmutable (incluidos enchufes de dispositivos multicanal), un
  deslizador de brillo en dimmers, posición de persiana + abrir/cerrar,
  cerradura, ±1° de termostato, lecturas de sensores en vivo
  (temperatura, humedad, potencia, energía, iluminancia, presión,
  batería, …) como líneas de tarjeta, vista de detalle de propiedades
  por dispositivo y un refresco global; auto-refresco cada 15 s. Pulsar
  el nombre de la tarjeta renombra el dispositivo en línea (✓ guarda el
  alias local, ✕/Esc cancela; vacío vuelve al nombre del gateway) — el
  alias es con lo que coinciden el asistente de voz y la búsqueda. El
  icono de gráfica de la tarjeta abre el **historial** (abajo).
- **Escenas** — cada escena guardada en el gateway con un botón de
  ejecución.

## Historial y gráficas

Cada **5 minutos** el plugin muestrea las propiedades numéricas frescas
de cada dispositivo en la base central — una fila por dispositivo y día,
podada tras **370 días** (un año de gráficas). El icono de gráfica abre
un modal para ese dispositivo: cualquier propiedad numérica como serie,
periodos predefinidos (7 d / 30 d / 3 / 6 / 12 meses) o un rango propio,
agrupación automática o fija. Para `power` la gráfica integra los
intervalos en energía (total del periodo en `kWh`, línea acumulada
punteada); para contadores (`energy`, ya en kWh) suma los deltas a
través de los reinicios; para sensores simples muestra la serie promedio
con min/avg/max.

Ruta de historial: `GET /device/:id/history?from=&to=&bucket=&code=`.

## La herramienta `zwave`

`POST /api/v1/tools/zwave` (roles `user+`; los invitados no pueden —
como en los demás scopes de dispositivos de holai, los tokens kid
necesitan el grant de scope del admin):

| action | argumentos | qué hace |
|---|---|---|
| `devices` | `query` opcional | lista de dispositivos con tipo, estado en línea y último estado (filtrada por nombre si se da `query`) |
| `value` | `device`, opcional `reading` (`temperature`/`humidity`/`illuminance`/`pressure`/`voltage`/`current`/`power`/`energy`/`battery`), `dpCode` | lee los valores de sensores de un dispositivo y responde en palabras — preguntas del estilo «¿qué temperatura hace en la cocina?»; las lecturas se pronuncian en unidades reales (°C/%, lx, hPa, V/A/W/kWh — Z-Wave informa unidades reales, sin escalado). Clasificación por unidad: el registro en vatios de un contador es `power`, el de kWh es `energy` |
| `control` | `device`, `command`, opcional `value`, `outlet` | conmuta un dispositivo por nombre (con coincidencia difusa): `on`, `off`, `toggle`, `brightness` (0–100), `color` (`"h,s,v"`), `position` (0–100, persianas), `speed` (`low`/`medium`/`high` o porcentaje), `temp` (°C, termostato), `mode` (por etiqueta de estado: heat/cool/auto/off …), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | detalle completo incluida la lista de valueIds en crudo (`dpCodes` con propiedad, clase de comando, endpoint, unidad, lectura/escritura) |
| `scenes` | — | las escenas guardadas en el gateway |
| `trigger` | `sceneId` | invoca una escena (por id o nombre) |
| `permit` | opcional `value` (segundos, por defecto 60) | abre la red para dispositivos nuevos (solo admin) |
| `dp` | `device`, `dpCode`, `dpValue`, opcional `outlet` | escritura de propiedad en crudo `{"<dpCode>": <dpValue>}` para dispositivos no mapeados (solo admin) |

El flujo típico del agente: `devices {query:"dormitorio"}` → `control
{device:"luz del dormitorio", command:"off"}`. Los nombres ambiguos
devuelven los nombres más cercanos en el error para que el seguimiento
por voz funcione. Para preguntas de sensores basta `value
{device:"cocina"}` — el texto de la respuesta es lo que habla el
asistente.

## Rutas (backend de la página del plugin)

| Método/Ruta | Rol | Qué |
|---|---|---|
| `GET /api/v1/plugins/zwave/config` | admin | config enmascarada + estado de conexión + versión del gateway |
| `PUT /api/v1/plugins/zwave/config` | admin | guarda `{url, base, name, username, password}` — `password` vacío conserva la guardada; reconecta |
| `DELETE /api/v1/plugins/zwave/config` | admin | elimina la config guardada |
| `GET /api/v1/plugins/zwave/test` | admin | sonda de conexión: número de nodos + nombre del cliente del gateway + versión |
| `GET /api/v1/plugins/zwave/devices` | user | lista de dispositivos con el último estado |
| `GET /api/v1/plugins/zwave/device/:id` | user | detalle incluida la lista de valueIds |
| `GET /api/v1/plugins/zwave/device/:id/history` | user | series de gráficas |
| `POST /api/v1/plugins/zwave/control` | user | control mapeado `{device, command, value?, outlet?}` |
| `PUT /api/v1/plugins/zwave/device/:id/name` | user | guarda/elimina el alias local |
| `POST /api/v1/plugins/zwave/refresh` | user | reconecta el cliente MQTT y vuelve a pedir la lista de nodos |
| `POST /api/v1/plugins/zwave/permit` | admin | `{seconds?}` inicia la ventana de inclusión |
| `GET /api/v1/plugins/zwave/scenes` | user | las escenas del gateway |
| `POST /api/v1/plugins/zwave/trigger` | user | `{sceneId}` invoca una escena (publica `zwave.scene`) |
| `POST /api/v1/plugins/zwave/device/:id/commands` | admin | escritura en crudo `{property, value, endpoint?}` |

## Pruebas

`server/tests/zwave.js` se ejecuta completamente offline contra un
**cliente MQTT falso** que representa al gateway (responde cada llamada
`api/<name>/set`): `node tests/zwave.js`. Verifica el enrutado de
tópicos en ambos modos del gateway (named/valueId, con y sin ubicación,
valores de contador por claves de propiedad, node status/nodeinfo,
filtrado de ecos), el mapeo de comandos para dimmers/interruptores/
enchufes/persianas/ventiladores/termostatos/cerraduras (incluida la
conversión HSV→RGB y el recorte de rangos), la coincidencia difusa de
nombres con sugerencias, las formulaciones de `value` (listas de
palabras multilingües, clasificación por unidades, en/ru), la invocación
de escenas por la API del gateway, la inclusión (solo admin, ventana
recortada), las rutas de configuración (contraseña enmascarada,
write-only), el muestreo + agregación de historial y la ruta de
gráficas, y el control de roles.

## Resolución de problemas

- **`MQTT broker unreachable`** — URL errónea o mosquitto sin arrancar:
  `docker compose up -d mosquitto`. Dentro de la red compose el broker
  se alcanza como `mosquitto:1883`, no `localhost`.
- **`the gateway did not answer the getNodes API call`** — el gateway
  MQTT no está activado en Z-Wave JS UI (Ajustes → MQTT) o su prefijo de
  tópicos difiere de la base del plugin. El botón Probar dice exactamente
  qué lado corregir.
- **Prueba OK pero sin dispositivos** — el controlador aún no tiene
  nodos incluidos o la lista está vieja: pulsa **Actualizar**
  (reconecta y repite `getNodes`).
- **Un dispositivo responde "command not available"** — sus valueIds no
  traen coincidencia escribible (p. ej. un sensor puro): la acción `dp`
  escribe cualquier propiedad en crudo que el gateway acepte.
- **Un dispositivo está desconectado justo tras la inclusión** — los
  dispositivos a batería duermen; el reporte de estado sigue al estado
  del nodo en el gateway. Sin tópico de estado el plugin cuenta los
  dispositivos como en línea.
- **La inclusión no encuentra el dispositivo** — la ventana es corta:
  pulsa el botón de emparejamiento mientras el chip de cuenta atrás es
  visible; los dispositivos seguros (S2) confirman su clave en el
  frontend del gateway.
- **Escenas vacías** — aún no hay escenas guardadas en el gateway
  (créalas en su frontend).
- **No aparecen dispositivos nuevos** — la lista de nodos viene de
  `getNodes`: pulsa **Actualizar** o espera el siguiente tic de warmup.
