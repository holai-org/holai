# mqtt — dispositivos por el broker MQTT

Un plugin ya construido que conecta a holai **dispositivos MQTT
genéricos** (luces, enchufes, persianas, ventiladores, termostatos,
cerraduras, sensores y contadores DIY cuyo firmware ya habla MQTT). No
hay pasarela intermedia: el propio plugin es el cliente MQTT — se
suscribe a todo el broker, mantiene el estado en vivo de los
dispositivos que registraste en su **registro de dispositivos**, traduce
los comandos hablados a payloads publicados y descubre temas nuevos de
dispositivos al vuelo. Incluye un mapeador de comandos con lecturas de
sensores en unidades reales, seguimiento de disponibilidad, sondeo de
estado y muestreo de historia cada 5 minutos.

| | |
|---|---|
| Herramienta | `mqtt` (rol `kid`; scopes `devices:mqtt:read` / `devices:mqtt:write`) |
| Dashboard | Editor del registro, panel de temas descubiertos, cuadrícula con interruptores/deslizadores/sensores, renombrar, gráficas de historia, widgets runtime |
| Ajustes | URL del broker MQTT, usuario/contraseña |
| Estado | filas db `plugin-mqtt-*` (`config`, `devices`, `aliases`, `hist-…`) — sin archivos en disco |
| Servicios externos | Un **broker MQTT** (el plugin incluye un sidecar `mosquitto`) — degrada con avisos cuando falta |

## Un hogar, un broker

Esta es una **integración de nivel de vivienda**: todo dispositivo
registrado es visible para quien pase el control de rol/scope de la
herramienta. Los nombres son los que les diste en el registro (el botón
de renombrar guarda un alias local con el que coincide el asistente de
voz, sin tocar el broker).

## Cómo funciona

- **Registro en lugar de pasarela.** Un broker puro no anuncia nada, así
  que la lista de dispositivos vive en la db (`plugin-mqtt-devices`).
  Cada entrada describe un dispositivo:
  - `name` — cómo lo llamáis tú y el asistente;
  - `stateTopic` — donde el dispositivo publica su estado (obligatorio);
  - `commandTopic` — donde se publican los comandos (opcional — un
    sensor de solo lectura no lo necesita);
  - `availTopic` — tema de disponibilidad opcional
    (`online`/`offline`, texto o `{"state":…}`);
  - `format` — `json` (por defecto; un `true`/`false`/número simple
    también vale y va a la clave de estado) o `plain` (texto/número);
  - `keys` — sustitución de claves JSON (`state`, `brightness`,
    `position`, `color`, `color_temp`, `setpoint` — por defecto los
    nombres simples; el setpoint es `target_temperature`);
  - `onPayload` / `offPayload` — payloads ON/OFF propios para
    dispositivos `plain` (por defecto `ON`/`OFF`);
  - `brightnessMax` — la escala de brillo del dispositivo (255 por
    defecto; pon 100 en dispositivos porcentuales);
  - `colorTempRange` — rango de mireds opcional `[mín, máx]`
    (153–500 por defecto cuando los valores vistos son mireds; en
    dispositivos porcentuales pasa el porcentaje tal cual).
- **Una conexión MQTT** se suscribe a `#` (lo interno del broker
  `$SYS…` se ignora). Cada mensaje en el tema de estado de un
  dispositivo registrado se parsea y se fusiona en el estado en vivo en
  memoria — las lecturas nunca tocan la red y las respuestas de voz son
  instantáneas. La lista de dispositivos sale del registro y sobrevive
  a un broker caído.
- **Control** publica en el tema de comandos del dispositivo. Los
  valores ON/OFF se deducen del último estado visto (`ON`/`OFF`,
  booleanos, `1`/`0`); el brillo traduce el porcentaje hablado a la
  escala del dispositivo, la temperatura de color a mireds (o porcentaje
  en dispositivos porcentuales), el color se publica como `{h,s,v}`, las
  persianas toman `position`, el setpoint del termostato se redondea a
  medios grados y se limita a 5–40 °C. Tras publicar, el plugin espera
  (hasta ~2 s) a que el tema de estado refleje el cambio. Un dispositivo
  que nunca ha informado de su estado no promete comandos (honesto), y
  la acción `publish` de administración escribe cualquier tema/payload
  para lo que el mapeador no conoce.
- **Disponibilidad**: los dispositivos con `availTopic` muestran su
  estado real en línea; el resto cuenta como conectado (el plugin nunca
  inventa "desconectado").
- **Descubrimiento**: todo tema no registrado cuyo payload JSON lleve
  claves de dispositivo reconocibles (`state`, `brightness`, `position`,
  `color`, `color_temp`, `temperature`, `humidity`, `battery`, `power`,
  `energy`, `voltage`, `current`, `illuminance`, `pressure`, `contact`,
  `motion`, …) entra en un búfer de descubrimiento (los 50 temas más
  recientes) con payload de ejemplo, nombre y tema de comando
  sugeridos. Alimenta el panel "Temas descubiertos" de la página del
  plugin y la acción `learn` (admin).
- **Bucle de refresco**: cada 60 s el plugin mantiene viva la conexión
  MQTT (el cliente reconecta solo); cada 5 minutos las lecturas
  numéricas frescas de todos los dispositivos se muestrean en la
  historia; purga diaria tras 370 días. Todo lo que holai cambia
  publica `mqtt.device` en el bus de eventos.

## Puesta en marcha

1. **Instala el plugin** (carpeta `server/plugins/mqtt/`; reinicia el
   núcleo para que el cargador lo recoja). El plugin incluye un
   sidecar compose opcional (`docker-compose.yml`) con **mosquitto**;
   el instalador lo fusiona en la pila. Si la pila ya tiene un broker
   como servicio `mosquitto`, las definiciones se fusionan — conserva
   solo una. Cuando haga falta: `docker compose up -d mosquitto`.
2. **Apunta tus dispositivos al broker** (ajustes de su firmware) y
   hazles publicar su estado JSON en un tema de estado.
3. **Registra los dispositivos**: observa el panel "Temas descubiertos"
   de la página del plugin — **Añadir** abre el editor prerellenado
   (nombre y tema de comando sugeridos), ajusta y guarda. O pulsa
   **Añadir dispositivo** y rellena los temas a mano.
4. **Configura el plugin** en su página: URL del broker (dentro de la
   red compose el valor por defecto `mqtt://mosquitto:1883` ya es
   correcto) y credenciales opcionales; pulsa **Probar**.
5. Sin broker accesible la lista de dispositivos sigue cargando del
   registro; solo control/publish necesitan la conexión y responden con
   avisos accionables si falta.

Un broker en otra máquina (Raspberry Pi, NAS, …) vale igual — el plugin
solo necesita la URL y las credenciales.

## Página de administración (`#/pui/mqtt`)

- **Conexión** — URL del broker, usuario/contraseña (contraseña de solo
  escritura), **Probar** (conecta y cuenta los dispositivos del
  registro), **Eliminar** (el registro de dispositivos se conserva).
- **Temas descubiertos** — cada tema no registrado que parezca estado
  de dispositivo, con su último payload y un botón **Añadir** que abre
  el editor prerellenado; botones de refresco y limpieza.
- **Dispositivos** — una cuadrícula de tarjetas (filtro + "mostrar
  desconectados"): un interruptor real por dispositivo conmutable,
  deslizadores de brillo y temperatura de color, posición de persiana +
  abrir/cerrar, cerrar/abrir cerradura, termostato ±1°, lecturas en vivo
  (temperatura, humedad, potencia, energía, iluminancia, presión,
  batería, …) como líneas de tarjeta, vista de detalles de propiedades
  y refresco global; auto-refresco cada 15 s. Clic en el nombre
  renombra el dispositivo (✓ guarda el alias, ✕/Esc cancela; vacío
  vuelve al nombre del registro). El botón ✎ abre el **editor del
  dispositivo** (temas, formato de payload, payloads, escalas) y ✕ lo
  quita del registro. El icono de gráfica abre el **historial**
  (abajo).

## Historia y gráficas

Cada **5 minutos** el plugin muestrea las propiedades numéricas frescas
de cada dispositivo en la db central — una fila de store por dispositivo
y día, purgada tras **370 días** (un año de gráficas). El icono de
gráfica abre un modal por dispositivo: cualquier propiedad numérica como
serie, períodos predefinidos (7 d / 30 d / 3 / 6 / 12 meses) o un rango
propio, agrupación automática o fija. Para `power` la gráfica integra
los cubos en energía (total del período en `kWh`, línea acumulada
discontinua); para contadores (`energy`, ya en kWh) suma las diferencias
tolerando reinicios del contador; para sensores normales muestra la
serie promediada con mín/medio/máx.

Ruta de historia: `GET /device/:id/history?from=&to=&bucket=&code=`.

## La herramienta `mqtt`

`POST /api/v1/tools/mqtt` (roles `user+`; los invitados no pueden usarla
— como en los demás scopes de dispositivos de holai, los tokens kid
necesitan la concesión de scope del admin):

| acción | argumentos | qué hace |
|---|---|---|
| `devices` | opcional `query` | el registro con tipo, estado en línea, último estado y comandos soportados (filtro por nombre) |
| `value` | `device`, opcional `reading` (`temperature`/`humidity`/`illuminance`/`pressure`/`voltage`/`current`/`power`/`energy`/`battery`), `dpCode` | lee los valores de un dispositivo y responde con palabras naturales — "¿qué temperatura hay en la cocina?"; se hablan en unidades reales (°C/%, lx, hPa, V/A/W/kWh — los dispositivos informan unidades reales, sin escalado) |
| `control` | `device`, `command`, opcional `value` | conmuta un dispositivo por nombre (coincidencia difusa): `on`, `off`, `toggle`, `brightness` (0–100), `color_temp` (0–100), `color` (`"h,s,v"`), `position` (0–100, persianas), `temp` (°C, termostato), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | detalle completo incl. temas, formato de payload y mapa de claves |
| `learn` | — | el búfer de descubrimiento: temas no registrados que parecen estado de dispositivo (solo admin) |
| `publish` | `topic`, `payload` | publicación en crudo para lo que el mapeador no conoce — payloads propios del firmware, órdenes de reinicio, … (solo admin; los textos que parecen booleanos/números se convierten) |

El flujo típico del agente: `devices {query:"dormitorio"}` → `control
{device:"luz del dormitorio", command:"off"}`. Los nombres ambiguos
devuelven los más cercanos en el error para que la pregunta de seguimiento
funcione. Para lecturas basta `value {device:"cocina"}` — el texto de la
respuesta es lo que se habla.

## Rutas (backend de la página del plugin)

| Método/Ruta | Rol | Qué |
|---|---|---|
| `GET /api/v1/plugins/mqtt/config` | admin | config enmascarada + estado de conexión + contadores |
| `PUT /api/v1/plugins/mqtt/config` | admin | guardar `{url, username, password}` — `password` vacío conserva el guardado; reconecta |
| `DELETE /api/v1/plugins/mqtt/config` | admin | quitar la conexión guardada (el registro se conserva) |
| `GET /api/v1/plugins/mqtt/test` | admin | prueba de conexión |
| `GET /api/v1/plugins/mqtt/discover` | admin | el búfer de descubrimiento |
| `DELETE /api/v1/plugins/mqtt/discover` | admin | vaciar el búfer |
| `GET /api/v1/plugins/mqtt/devices` | user | registro con último estado |
| `POST /api/v1/plugins/mqtt/device` | admin | añadir definición de dispositivo (validada) |
| `PUT /api/v1/plugins/mqtt/device/:id` | admin | actualizar definición |
| `DELETE /api/v1/plugins/mqtt/device/:id` | admin | quitarla del registro |
| `GET /api/v1/plugins/mqtt/device/:id` | user | detalle incl. temas y definición cruda |
| `GET /api/v1/plugins/mqtt/device/:id/history` | user | series para gráficas |
| `POST /api/v1/plugins/mqtt/control` | user | control `{device, command, value?}` |
| `PUT /api/v1/plugins/mqtt/device/:id/name` | user | guardar/quitar el alias local |
| `POST /api/v1/plugins/mqtt/refresh` | user | reconectar el cliente MQTT |
| `POST /api/v1/plugins/mqtt/publish` | admin | publicación en crudo `{topic, payload}` |

## Pruebas

`server/tests/mqtt.js` se ejecuta totalmente offline contra un **cliente
MQTT falso** (`node tests/mqtt.js`): verifica el CRUD y la validación del
registro, el enrutado de temas (fusión de estado, escalares simples,
payloads planos, disponibilidad, exclusión de ecos y temas de comando,
filtro `$SYS`), el búfer de descubrimiento con sugerencias, el mapeo de
comandos para luces/enchufes/booleanos/persianas/termostatos/cerraduras
(incl. inferencia de escala, mireds vs. porcentaje, payloads HSV),
coincidencia difusa con sugerencias, la locución de `value` (listas
multilingües, en/ru), la acción `publish`, rutas de configuración
(contraseña enmascarada, solo escritura), muestreo y agregación de
historia + ruta de gráficas, y el control de roles.

## Resolución de problemas

- **`MQTT broker unreachable`** — URL incorrecta o mosquitto no está
  iniciado: `docker compose up -d mosquitto`. Dentro de la red compose
  el broker es `mosquitto:1883` — no `localhost`.
- **Nada en Temas descubiertos** — el payload debe ser un objeto JSON
  con al menos una clave de dispositivo reconocida (valores de depuración,
  latidos de apps y lo interno de `$SYS` se ignoran); registra el
  dispositivo a mano con **Añadir dispositivo**.
- **Un dispositivo responde "not reported state yet"** — los
  dispositivos JSON deducen sus ON/OFF del último estado visto: espera
  el primer mensaje de estado (o envíalo) antes de controlar.
- **Un dispositivo responde "command not available"** — su estado nunca
  mostró esa capacidad (p. ej. un sensor puro): la acción `publish`
  escribe cualquier tema/payload que el dispositivo acepte.
- **El brillo se pasa** — probablemente usa una escala porcentual: pon
  `brightnessMax: 100` en el editor.
- **El dispositivo aparece desconectado aunque funciona** — el tema de
  disponibilidad configurado no se publica (o no dice `online`/`true`);
  borra el campo en el editor.
- **La lista está vacía tras un reinicio** — el registro vive en la db y
  sobrevive a los reinicios; si se borró la fila, vuelve a añadir los
  dispositivos (el búfer de descubrimiento ayuda).
