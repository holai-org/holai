# zigbee — dispositivos Zigbee vía Zigbee2MQTT

El plugin `zigbee` conecta a holai **dispositivos Zigbee** (luces,
enchufes, interruptores de pared, persianas, ventiladores, termostatos,
cierres, sirenas y todos los sensores que Zigbee2MQTT reconoce). El
cerebro de la integración es **[Zigbee2MQTT](https://www.zigbee2mqtt.io)**:
habla con el coordinador USB y publica todo en un **broker MQTT**; el
plugin se comunica con ese broker mediante la API de topics oficial
(`zigbee2mqtt/<nombre>/set`, `bridge/devices`, `bridge/info`,
`bridge/request/…`). Incluye: caché de dispositivos desde los anuncios
retained, estado en vivo por suscripción, un mapeador de comandos,
escenas de grupo, gestión de la ventana de emparejamiento e historial de
5 minutos.

| | |
|---|---|
| Tool | `zigbee` (rol kid; scopes `devices:zigbee:read` / `devices:zigbee:write`) |
| Dashboard | Rejilla de dispositivos con interruptores/deslizadores/sensores, renombrar, botón «abrir red», grupos-escenas, gráficas de historial |
| Ajustes | URL del broker MQTT, tema base, usuario/contraseña |
| Estado | filas de la base `plugin-zigbee-*` — sin ficheros en disco |
| Servicios externos | **Broker MQTT** (sidecar mosquitto incluido) + **Zigbee2MQTT** (sidecar, necesita el coordinador USB) — degradan con avisos si faltan |

## Cómo funciona

- **Config: `url` / `base` / `username` / `password`** en `ctx.sqlStore`;
  las variables `ZIGBEE_MQTT_URL`, `ZIGBEE_MQTT_BASE`,
  `ZIGBEE_MQTT_USERNAME`, `ZIGBEE_MQTT_PASSWORD` actúan como valores por
  defecto (gana la base). Por defecto `mqtt://mosquitto:1883` (el sidecar
  incluido), tema base `zigbee2mqtt`.
- **Una conexión MQTT** suscrita a `<base>/#`. Los anuncios retained
  llenan las cachés: `bridge/devices` (lista con exposes), `bridge/groups`
  (grupos + escenas), `bridge/info` (versión, estado de emparejamiento).
  El estado en vivo llega en `<base>/<nombre>` (y `<base>/<nombre>/availability`),
  así que las lecturas nunca tocan la red y la voz responde al instante.
- **Control** publica JSON en `<base>/<nombre>/set`: `{"state":"ON"}`,
  `{"brightness":180}`, `{"color_temp":370}`, `{"color":{"x":…,"y":…}}`
  (convertido del HSV hablado), `{"position":60}`, `{"fan_mode":"medium"}`,
  `{"current_heating_setpoint":21.5}`, `{"state":"LOCK"}`. Los dispositivos
  multicanal aceptan claves tipo `state_l2` por enchufe. Tras publicar,
  el plugin espera (hasta ~3 s) el eco en el topic de estado.
- **Añadir dispositivos**: `permit` abre la red 10–254 s
  (`bridge/request/permit_join`); la página del plugin muestra un botón
  con cuenta atrás. El emparejamiento se hace en la interfaz de Z2M o con
  el botón del dispositivo.
- **Ciclo**: cada 60 s comprobar la conexión (auto-reconexión), cada
  5 minutos muestrear la historia, purga tras 370 días. Los cambios se
  publican como `zigbee.device` en el bus de eventos.

## Puesta en marcha

1. **Instala el plugin** (carpeta `server/plugins/zigbee/`; reinicia el
   núcleo). El sidecar compose incluido trae **mosquitto + zigbee2mqtt**
   (el instalador lo fusiona con la pila). Zigbee2MQTT necesita el
   **coordinador USB**: ajusta el mapeo `devices:` del sidecar (ruta
   `/dev/serial/by-id/…` de tu stick — ver «Supported adapters» en la
   doc de Z2M) y arranca:
   `docker compose up -d mosquitto zigbee2mqtt`.
2. **Empareja los dispositivos** en la interfaz de Z2M (Permit join →
   botón del dispositivo) y nómbralos por habitaciones («kitchen light»).
3. **Configura el plugin** en su página: URL del broker (dentro de la red
   compose el valor por defecto ya vale), tema base, credenciales si las
   hay; pulsa **Probar**.
4. Sin broker accesible todo degrada en consejos concretos.

Zigbee2MQTT en otra parte (Raspberry Pi, add-on de Home Assistant) vale
igual: el plugin solo necesita la URL del broker y el tema base.

## Voz / agente

Tool `zigbee` (rol kid; scopes `devices:zigbee:read` / `devices:zigbee:write`): `devices` (lista, `query`
opcional), `value` (lecturas de un dispositivo — «¿qué temperatura hace
en la cocina?», en unidades reales: °C, %, lx, hPa, V/A/W/kWh — Z2M
reporta unidades reales), `control` (`on/off/toggle/brightness/color_temp/
color/position/speed/temp/mode/lock/unlock/open/close`), `status`,
`scenes`, `trigger` (escena de grupo), `permit` (abrir la red, solo
admin), `dp` (propiedad en crudo, solo admin). Búsqueda difusa de nombres
(incluido cirílico) con sugerencias de los más cercanos en el error.

## Rutas (backend de la página)

`GET/PUT/DELETE /config` (admin), `GET /test`, `GET /devices`,
`GET /device/:id`, `GET /device/:id/history?from=&to=&bucket=&code=`,
`POST /control`, `PUT /device/:id/name` (alias local), `POST /refresh`,
`POST /permit` (admin), `GET /groups`, `POST /trigger` — todo bajo
`/api/v1/plugins/zigbee/…`.

## Tests

`node tests/zigbee.js` — completamente offline contra un **cliente MQTT
falso**: enrutado de topics, mapeo de comandos (luces/enchufes/persianas/
ventiladores/termostatos/cierres incl. HSV→xy y mireds), búsqueda difusa,
frases de `value` (ru/en), escenas, permit, rutas de configuración,
historial + agregación, roles.

## Problemas

- **`MQTT broker unreachable`** — URL errónea o mosquitto parado
  (`docker compose up -d mosquitto`); dentro de la red compose el broker
  es `mosquitto:1883`, no `localhost`.
- **Test OK pero sin dispositivos** — Z2M no corre o publica en otro
  tema base: compara `mqtt.base_topic` en su config.
- **«Comando no disponible»** — las exposes del dispositivo no traen esa
  propiedad (p. ej. un sensor puro): escribe la propiedad en crudo con `dp`.
- **Los dispositivos nuevos no aparecen** — la lista viene de anuncios
  retained: pulsa «Actualizar» (reconecta) o espera el siguiente tick.
- **Escenas vacías** — los grupos de Z2M aún no tienen escenas (se crean
  en la interfaz de Z2M o con mandos vinculados).
