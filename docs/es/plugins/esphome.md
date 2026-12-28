# esphome — aprovisionamiento de dispositivos desde el navegador

Incorporar hardware ESP nuevo al hogar debe ser posible **sin SSH ni línea
de comandos**: el usuario compila/flashea su placa ESP y la conecta como un
dispositivo de primera clase — y el dispositivo **informa solo a holai**,
vía HTTP. El plugin esphome es el ejemplo de referencia de un plugin que no
es código del core y que trae su propia página de administración.

## Instalación

- Selecciona el plugin en el instalador; la página de administración queda
  disponible en `#/pui/esphome` de inmediato.
- El **servicio de compilación local** (~+2 GB — el contenedor ligero
  `esphome-build`) compila las configs YAML para el flasheo directo desde
  el navegador:

  ```sh
  docker compose --profile flash up -d
  ```

  El instalador lo ofrece al elegir esphome; sin él el botón "Compile &
  flash" queda deshabilitado. Alternativa para instalaciones bare-metal:
  pon `ESPHOME_CMD` (pantalla de variables de env) apuntando a un CLI de
  esphome instalado en local (`pip install esphome`).

## Qué contiene el plugin

- **Configuraciones predefinidas** — configs YAML listas para flashear para
  roles holai populares (satélite de voz, luz de relé, sensor de clima para
  el ESP32 clásico y para el ESP32-C3). Cada preset tiene nombre,
  descripción y el código YAML; los presets son de solo lectura.
- Pantalla de **biblioteca de configuraciones**:
  1. Elige una configuración predefinida (o custom) — ve el código + descripción.
  2. **Editar** — abrir una config *predefinida* para editar siempre crea
     una **copia nueva** (entrada custom); las configs *custom* se editan en
     el sitio.
  3. **Borrar** configuraciones custom (los presets no se pueden borrar).
  4. **Descargar** el YAML como archivo.
  5. **Instalar en un dispositivo** — ver abajo.
- Las configuraciones custom se guardan en la **base central** (fila
  `plugin-esphome-configs` vía `ctx.sqlStore`, sobrevive a las
  actualizaciones del plugin), nunca dentro de la carpeta del plugin.

## Instalación en un dispositivo

La UI del plugin muestra una única vía de instalación por configuración —
todo ocurre en el navegador desde el dashboard:

| Botón | Requisito | Cómo funciona |
|--------|-------------|--------------|
| **Compile & flash** (por defecto) | el servicio de compilación local (o `ESPHOME_CMD`) | El plugin compila **en el servidor**, sirve los artefactos con un manifest de ESP Web Tools y la página muestra el asistente de flasheo nativo |

web.esphome.io NO se ofrece aquí a propósito: ese servicio no puede
compilar las configs YAML del plugin — solo flashea archivos .bin listos
de un dashboard ESPHome externo.

Endpoints de compilación (solo admin): `POST /api/v1/plugins/esphome/build/:id`,
`GET /api/v1/plugins/esphome/build/:id/manifest` (manifest de ESP Web Tools),
`GET .../parts/:file` — los artefactos se copian al directorio de datos del
plugin, de modo que durante el flasheo el navegador solo habla con el core.

## Telemetría — los dispositivos informan a holai por HTTP

Los dispositivos flasheados de sensores/releós envían sus lecturas
directamente al core — sin broker ni servicios de terceros: **holai lee sus
dispositivos**.

- El YAML del dispositivo lleva un bloque `http_request` que cada 60 s envía
  un POST `{"device": "holai-climate", "temperatureC": 21.4, "humidityPercent": 44}`
  a `POST /api/v1/plugins/esphome/telemetry` (la luz de relé envía
  `lightOn`, los sensores de clima temperatura + humedad).
- El envío se autentica con el **token de ingesta**: los dispositivos lo mandan en la cabecera
  `X-Ingest-Token`. Ambos valores van a parar a `secrets.yaml` al compilar —
  `holai_core_url` (la dirección completa de ingesta, p. ej. `http://192.168.1.10:8080/api/v1/plugins/esphome/telemetry`, derivada automáticamente de la dirección desde la que se abre el dashboard`)
  e `ingest_token`. El instalador pre-rellena la dirección LAN del host en `HOLAI_LAN_URL`, así la derivación también funciona al abrir el dashboard desde el propio servidor.
- La ruta es pública (un dispositivo no puede iniciar sesión) — su
  protección es el token, comparado en tiempo constante. Regenerarlo (↻ en el diálogo Secretos) invalida los tokens antiguos: actualiza el `secrets.yaml` de los
  dispositivos.
- holai guarda los últimos valores más las últimas 48 muestras por
  dispositivo (flota limitada a 32 dispositivos — uno nuevo expulsa al que
  lleva más tiempo en silencio).
- El panel **«Dispositivos — lecturas en vivo»** de la página lista cada
  dispositivo que informa con sus valores y una insignia de última vez
  (verde = visto en los últimos 5 min); los dispositivos silenciosos una semana desaparecen de la lista automáticamente.
- **El asistente lee los dispositivos**: el tool esphome ganó la acción
  `readings` — pregunta "qué temperatura hay en holai-climate" y el agente
  responde con los valores recibidos.
- Los presets de clima para ESP32 clásico y ESP32-C3 comparten el mismo
  flujo — elige la variante según tu placa (un `board:` incorrecto produce
  firmware que el asistente de flasheo se niega a instalar en el chip real).

## Gráficas — el historial de cada lectura

Cada envío se guarda como una muestra de historial (un año de retención),
así la página del plugin y el panel del cliente dibujan cómo cambió un
valor en el tiempo:

- En la **página del plugin** pulsa 📊 junto a un dispositivo: la ventana de
  gráficas muestra cualquier lectura de 7 días / un mes / 3 / 6 / 12 meses
  o fechas propias, con intervalo de agregación automático o fijo,
  consejos al pasar el ratón y medio/mín/máx. La lectura se cambia con el
  selector.
- El **widget del panel** dibuja un minigráfico por lectura; en su ⚙ se
  eligen el periodo (24 h / 7 d / 30 d) y las lecturas mostradas.
- Las muestras son los propios envíos: un dispositivo que envía cada minuto
  da resolución al minuto, uno con sueño profundo da un punto por ciclo
  (los huecos son reales). El historial empieza a acumularse con esta
  novedad.

## Sueño profundo para dispositivos a batería

Un nodo sensor con batería no tiene que estar en línea todo el tiempo:
activa **«Ahorro de batería — sueño profundo»** en el diálogo de secretos de
la configuración y el dispositivo vive otro ciclo — despertar, leer los
sensores, enviar una vez a holai y dormir los minutos elegidos (5 por
defecto). Un ESP32 dormido consume microamperios en vez de ~80 mA — la
batería dura semanas en vez de horas.

- La reescritura ocurre **al compilar** — el YAML del editor queda
  intacto. Los sensores más lentos que la ventana de ~30 s se aceleran a
  15 s, el envío corre una vez por despertar y la ventana siempre termina en
  `deep_sleep.enter` (sin Wi-Fi el dispositivo duerme en vez de gastar
  batería).
- El panel de dispositivos y el widget siguen siendo honestos: el punto de
  un dispositivo dormilón queda verde entre sus (normales) pausas de
  minutos, y el asistente menciona ese ritmo en vez de darlo por desaparecido.
- No para todo: el satélite de voz emite audio en vivo y la luz de relé debe
  despertar para reaccionar — el diálogo oculta la opción y el servidor
  rechaza el parche (HTTP 400).
- El parche también refuerza el **Wi-Fi para el ciclo de despertar**:
  espera hasta 2 minutos la red (un punto de acceso puede rechazar las
  primeras reautenticaciones rápidas con `Auth Expired`), ajusta
  `power_save_mode: none` y `fast_connect` (los datos de conexión viven
  en la memoria RTC — al despertar se salta el escaneo y el sondeo; si el
  intento rápido falla, igualmente se escanea) y suelta la asociación
  limpiamente antes de dormir: un apagado silencioso deja una entrada de
  cliente caducada en el punto de acceso y la siguiente autenticación es
  rechazada.
- **Regrabar**: el dispositivo está despierto ~2 min por ciclo — caza la
  ventana o mantén el botón BOOT al conectar el USB (funciona siempre).

El asistente entiende **alias**: en el panel de dispositivos pulsa ✏ junto
a un dispositivo y añade alias en cualquier idioma (p. ej. «котельная» para
boiler-room-temprature). Las preguntas que mencionan un alias — incluidas
las desinencias — llegan al dispositivo; las órdenes de encendido/apagado
quedan en las herramientas de conmutación. El alias pasa a ser el nombre
visible en el panel y en su widget del panel.

## Widget del panel del cliente

Cada dispositivo que ha enviado lecturas aparece como una tarjeta en el
panel inicial de la **app cliente de holai**: la tarjeta muestra el nombre
del dispositivo, un punto en vivo (verde = visto en los últimos 5 min),
todas las lecturas actuales con sus unidades y un minigráfico de los
últimos ~48 minutos (48 muestras, una por minuto). La tarjeta aparece en el panel automáticamente en cuanto un dispositivo
empieza a informar; si la quitó, vuélvala a añadir desde
**«Añadir widget»** — cada dispositivo tiene su propia tarjeta.
El botón ⚙ de la tarjeta elige qué lecturas mostrar; el idioma sigue el
idioma de la app del cliente.

## Alcance y seguridad

- El plugin nunca habla con un dispositivo real por sí mismo; el
  **navegador** es el flasheador (Web Serial). La única entrada del lado
  del servidor es la ingesta de telemetría, protegida por el token de
  ingesta (comparación en tiempo constante).
- Las rutas de escritura/borrado de configs requieren `admin`; la parte del
  tool de voz solo puede leer (el agente responde "qué configs de
  dispositivos tenemos" y lee las lecturas recibidas).
