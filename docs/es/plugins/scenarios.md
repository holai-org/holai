# scenarios — automatizaciones del hogar por condiciones de dispositivos

Un plugin preconstruido que convierte la casa en un conjunto de
**automatizaciones**: un escenario vigila los datos de ENTRADA (estados
de los dispositivos de los plugins de dispositivos, la hora del día,
cualquier evento del **bus de eventos** del hogar) y, cuando se cumplen
sus condiciones, ejecuta una CASCADE de acciones (conmutar dispositivos,
esperar entre pasos, enviar un aviso, llamar cualquier otra
herramienta, publicar un evento de vuelta al bus). Los escenarios se
crean y se ejecutan **por
voz** y se editan en el **panel** — la página del plugin en
`#/pui/scenarios`.

Es como las dos mitades clásicas de cualquier app de hogar inteligente,
unidas: un registro de dispositivos (qué existe y qué informa) y un
motor de automatización (CUÁNDO algo → HACER algo). holai ya tiene los
dispositivos — este plugin añade sobre ellos la capa CUÁNDO→HACER.

## Modelo de escenario

```json
{
  "name": "Persona en la puerta principal",
  "enabled": true,
  "trigger": { "type": "event", "event": "cameras.detect",
               "matches": [ { "path": "camera", "op": "==", "value": "Puerta principal" },
                            { "path": "labels", "op": "==", "value": "person" } ] },
  "conditions": [ { "device": "teléfono de papá", "attribute": "presence", "op": "==", "value": true } ],
  "actions": [
    { "type": "device", "provider": "tuya", "device": "Luz del porche", "command": "on" },
    { "type": "notify", "text": "Persona en la puerta principal." }
  ],
  "cooldownSeconds": 120
}
```

| parte | qué es |
|---|---|
| `trigger` | QUÉ arranca el escenario — exactamente uno: **condición** (una lectura cruza un umbral: `{device, provider, attribute, op, value, forSeconds?}`), **evento** (un evento del bus del hogar: `{event: "cameras.detect", matches?: [{path, op, value}]}`), **horario** (`{kind:"daily", time:"22:00", weekdays:[1..7]?}` o `{kind:"interval", minutes:30}`), **manual** (frase de voz o el botón Ejecutar del panel) |
| `conditions` | condiciones opcionales que TODAS deben cumplirse al dispararse: comparaciones de dispositivo (la misma forma que un trigger de condición) y/o una ventana horaria (`{window:{start,end}}`, las nocturnas envuelven la medianoche) |
| `actions` | la cascada ordenada: `{type:"device", …}` (controlar un dispositivo), `{type:"wait", seconds}` (pausa entre pasos, ≤ 300 s), `{type:"notify", text}` (push a los móviles), `{type:"tool", plugin, args}` (llamar cualquier otra herramienta de holai), `{type:"event", event, payload?}` (publicar un evento de vuelta al bus — el siguiente escenario con trigger de evento lo recoge), `{type:"scenario", name}` (ejecutar un escenario existente — las cadenas se limitan a profundidad 3 y un escenario no puede ejecutarse a sí mismo, así que un bucle accidental A→B→A termina) |
| `phrases` | alias hablados extra para la coincidencia al ejecutar por voz («me voy», «buenas noches», …) |
| `cooldownSeconds` | segundos mínimos entre dos disparos del mismo escenario (300 por defecto) — un sensor inestable no debe ametrallar la cascada |

## Cómo funciona el motor

- Un **tic de temporizador** (cada 20 s por defecto, `checkSeconds` en
  los ajustes del plugin) evalúa los escenarios activos en el propio
  proceso del núcleo — el mismo patrón de planificador en proceso con
  zona horaria del plugin orbit. Sin sidecars ni planificadores
  externos.
- Las lecturas vienen de los **plugins de dispositivos**: en cada tic el
  motor refresca una instantánea por cada **proveedor** configurado
  (por defecto: AUTO — se pregunta a todo plugin instalado con acción
  `devices`/`players`, así tuya, zigbee, zwave, matter y mqtt entran sin
  configuración; guardar una lista explícita de proveedores en los ajustes
  la acota) llamando a su acción `devices` (la instantánea se
  cachea un minuto — una casa tranquila cuesta una llamada al
  proveedor).
- **Los triggers de condición disparan en la TRANSICIÓN**: la lectura
  debe salir de la zona del umbral y volver a entrar antes de volver a
  disparar (más el enfriamiento). `forSeconds` exige que la condición se
  mantenga tanto tiempo seguido (p. ej. «por encima de 30° durante 2
  minutos») — un parpadeo del sensor no dispara la cascada.
- **Los horarios** disparan una vez por minuto que coincida (diario, con
  máscara de días opcional) o cada N minutos (intervalo).
- **Los triggers de evento** no esperan ningún tic: el motor se suscribe
  al bus de eventos del hogar (`ctx.on`) y reacciona en el momento en
  que se publica un evento coincidente — una detección de la cámara se
  convierte en una luz encendida en milisegundos. Las mismas
  salvaguardas (comparaciones de dispositivo, ventanas horarias) y el
  enfriamiento aplican como a cualquier otro trigger.
- Las acciones corren **en orden**; un paso fallido se registra y la
  cascada continúa (un dispositivo offline no bloquea el resto); cada
  disparo queda en el escenario (`lastFiredAt`, `firedCount`,
  `lastError`) y se empuja como evento `scenarios.fired` a los móviles.

## Proveedores — de dónde salen los dispositivos

El motor habla UNA convención con cada plugin de dispositivos: su
herramienta debe aceptar `devices` (→ `data.devices`: filas con `id`,
`name`, mapa `status` de códigos DP, `online`) y `control`
(`{device, command, value, outlet}` — nombres emparejados de forma
difusa). `tuya` lo implementa hoy; una futura integración solo necesita
esas dos acciones y su nombre de herramienta entra en la lista de
proveedores de la página del plugin (panel Ajustes) — y todos sus
dispositivos son enseguida material para escenarios.

La acción `devices` muestra el registro vivo — los dispositivos de cada
proveedor con sus magnitudes — que es también cómo el asistente aprende
qué puede cablearse en un escenario.
Las referencias a dispositivos sobreviven a los renombrados: un escenario vincula sus dispositivos por id (el nombre se guarda solo para mostrarlo), así que renombrar un dispositivo en su proveedor no bloquea ni editar ni disparar — el editor muestra los nombres actuales y el guardado canonicaliza los guardados.

## Eventos — el bus del hogar

Cada plugin publica en un bus de eventos interno (`ctx.publish`) y el
motor de escenarios está al otro lado (`ctx.on`). Un trigger de tipo
`event` dispara en el instante en que pasa un evento coincidente — sin
sondeo, sin esperar el tic. La carga útil del evento es un objeto
sencillo cuyos campos el trigger puede inspeccionar y la cascada puede
reutilizar.

Eventos disponibles hoy (cada plugin inventa sus nombres
`<plugin>.<event>`; `notify` es el evento genérico de push al móvil que
hablan todos los plugins):

| evento | publicado por | campos destacados |
|---|---|---|
| `notify` | cameras, backup, orbit, scenarios, … | `message`, `title`, `body`, `kind`, `source` |
| `cameras.detect` | cameras | `camera`, `camId`, `objects[]` (`label`, `score`), `labels`, `clip`, `snapshot` |
| `cameras.status` | cameras | `camera`, `camId`, `online` |
| `scenarios.fired` | scenarios | `name`, `reason`, `ok`, `results[]` |
| `orbit.location`, `orbit.alarm` | orbit | `place` / `alarm` |
| `ollama.pull` | ollama | `model`, `pct` / `status` |
| `tool.call` | núcleo | `plugin`, `username`, `success`, `durationMs` |

La acción `events` de la herramienta (y el selector de triggers del
editor) lista los últimos tipos de eventos que el motor ha visto de
verdad — ata un trigger a lo que realmente fluye, no a una suposición.
El campo **Event type** del editor autocompleta también SIN tráfico: los
plugins declaran los eventos que publican en su manifest (`"events"`,
véase [plugins-api.md](../../plugins-api.md) "manifest.json"), y el editor
fusiona esas declaraciones, los dos eventos del core (`notify`,
`tool.call`) y el anillo reciente en una sola lista — `cameras.detect` se
ofrece desde el arranque en frío, antes de la primera detección.

- **Coincidencias del trigger** — `matches: [{path, op, value}]`
  opcionales sobre rutas de la carga útil (rutas con puntos, p. ej.
  `camera`, `objects.0.label`): todas deben cumplirse, los operadores
  son los de siempre `> < >= <= == !=`. Una ruta ausente nunca
  coincide.
  El editor autocompleta la **ruta** por el tipo de evento elegido — a
  partir de los `fields` declarados por el plugin más las rutas con
  puntos que sus muestras realmente llevaban — así no se cuela una
  errata; una ruta errónea simplemente nunca coincide.
  El cuadro de **valor** también autocompleta: `values` estáticos de la
  declaración del plugin (p. ej. `true`/`false` para online de
  cameras.status) y nombres vivos vía `valuesFrom` — nombres reales de
  escenarios para `scenarios.fired`/`name`, nombres reales de cámaras
  para `cameras.detect`/`camera`.
- **Plantillas de la carga útil** — `{{path}}` dentro de `notify.text`,
  argumentos `tool` de cadena y valores de payload de `event` se
  sustituye por el valor del evento (`«Alguien en {{camera}}»` →
  «Alguien en Puerta principal»; una ruta desconocida queda visible
  como el literal).
- **Publicar de vuelta** — la acción `event` escribe en el bus
  (`{type:"event", event:"my.event", payload:{…}}`) — así una cascada
  se bifurca hacia otros escenarios con triggers de evento.

### Protección contra bucles

Cadenas a través de eventos podrían dar vueltas eternamente (A publica
`x`, B reacciona a `x` y publica `y`, C reacciona a `y` y publica
`x` …). Dos barreras lo hacen imposible:

1. **Comprobación de ciclos al guardar** — antes de guardar un
   escenario con cableado de eventos, el motor recorre el grafo de
   eventos de todos los escenarios guardados (quién escucha qué evento,
   quién publica cuál). Si el nuevo cableado cierra un ciclo de vuelta
   a uno de sus propios eventos trigger — o dispara y publica el mismo
   evento — el guardado se rechaza con un error explícito de «bucle de
   eventos» que nombra la cadena.
2. **Salvaguarda de cadena en runtime** — cada cascada estampa en los
   eventos que publica (tanto las acciones `event` como `notify`) su
   linaje (los ids de los escenarios que la produjeron); un trigger
   cuyo escenario ya figura en el linaje de un evento entrante se
   rechaza, y un linaje más profundo que el presupuesto de saltos se
   descarta — así ningún camino de publicación (notify incluido) puede
   cerrar un bucle, incluso con escenarios guardados por un núcleo
   antiguo.

El mismo tope de profundidad sigue limitando las cadenas simples
escenario→escenario (máx. profundidad 3, sin autoejecución).

### Cuando usar la acción event

Un escenario que solo PUBLICA (sin paso de dispositivo) es un
**enrutador**: un trigger, un sitio que mantener, muchos consumidores.
"Vigilia de helada" vigila un sensor y publica `home.freeze_warning`
con la lectura en el payload (`{{value}}`, `{{device}}`,
`{{attribute}}` — los triggers de condición también las llevan); el
push, el calefactor y todo lo que añadas DESPUÉS disparan sobre
`home.freeze_warning` — reconectar el sensor o renombrarlo significa
editar UN escenario, no cinco. Para un traspaso lineal simple A→B
prefiere la acción `scenario` (reporta fallos en la tarjeta del
escenario); la acción `event` es cuando varias automatizaciones deben
reaccionar a la misma detección, o cuando el conjunto de consumidores
puede crecer. Los bucles siguen siendo imposibles: la verificación de
ciclos al guardar y el presupuesto de linaje en runtime de arriba
rechazan cualquier cableado cuyos eventos vuelvan a sus propios
triggers.

## Por voz

Frases típicas (el asistente compone el escenario estructurado; la
herramienta valida los nombres contra el registro y responde con los
dispositivos existentes más cercanos cuando un nombre falla):

- «Crea un escenario: si la temperatura del pasillo supera los 30 grados
  durante dos minutos, apaga el enchufe del calefactor y avísame.»
- «Todos los días a las once de la noche apaga todas las luces y cierra
  las persianas.» (un escenario de horario; el asistente lista una acción
  por luz)
- «Cuando la cámara de la puerta vea a una persona y esté en casa,
  enciende la luz del porche.» (un escenario de evento: trigger
  `cameras.detect` con coincidencias, la comprobación de presencia como
  salvaguarda de dispositivo)
- «Ejecuta el escenario Salgo.» — y la forma corta también vale:
  «**Salgo**» / «buenas noches» ejecutan un escenario cuyo NOMBRE o
  `phrases` coincide con lo hablado (exacto → prefijo → solape de
  palabras). Si nada coincide, la respuesta lista los nombres
  disponibles y el siguiente «créalo» fluye de forma natural.
- «¿Qué escenarios hay?», «Activa/Desactiva el escenario …», «Borra el
  escenario …».

Un escenario se dispara por voz aunque su trigger sea una condición o
un horario — la ejecución manual simplemente corre la cascada ahora.

## Página del panel (`#/pui/scenarios`)

- **Tarjetas de escenario** — nombre, resumen del trigger, condiciones,
  lista de acciones, interruptor, **Ejecutar**, información del último
  disparo (hora, contador, último error), editar y eliminar.
- **Editor** — nombre + alias de voz; selector de trigger (manual /
  condición / evento / diario / intervalo) con listas de proveedor,
  dispositivo y magnitud alimentadas por el registro vivo (los triggers
  de evento reciben un campo de nombre de evento alimentado por la
  lista de eventos recientes del bus más filas de coincidencias de
  payload); constructor de condiciones
  (condiciones extra + ventana horaria); constructor de acciones (paso
  de dispositivo, espera, aviso, llamada genérica a herramienta,
  publicación de evento) con
  reordenación; enfriamiento.
  El editor se limita al registro vivo: las listas de dispositivos
  muestran solo los en línea (la casilla «incluir sin conexión» levanta
  el filtro en todas partes), las magnitudes ofrecen exactamente los
  códigos que reporta el dispositivo elegido, el operador y el campo de
  valor siguen el tipo de la magnitud (booleanos reciben «=»/«≠» y una
  elección on/off, los numéricos el rango completo y un campo numérico),
  y las acciones de dispositivo listan solo controlables — un sensor se
  observa en un trigger o condición, pero no se conmuta. El modal abre
  con una guía breve sobre la creación manual, «mantener (s)», el
  enfriamiento y la convención de segundos.
- **Depuración (prueba en seco)** — el botón Depurar (en las tarjetas y
  en el editor) evalúa el escenario contra el registro vivo: si la
  condición del trigger se cumple ahora mismo (con la lectura actual
  del dispositivo), qué salvaguardas se cumplen y qué haría cada
  acción — no se ejecuta ni se registra nada. El editor tiene una
  casilla «prueba en seco» (activada por defecto); desmárquela para
  lanzar la cascada de verdad (en segundo plano). La depuración del
  editor funciona sobre el estado SIN guardar — se puede probar antes
  de grabar.
- **Ajustes (admin)** — lista de herramientas proveedoras (separadas por
  comas) y el intervalo de comprobación.

## La herramienta `scenarios`

`POST /api/v1/tools/scenarios` (roles `user+`):

| acción | args | qué hace |
|---|---|---|
| `list` | — | los escenarios con sus resúmenes de trigger/acciones y estado de disparos |
| `devices` | — | el registro vivo de dispositivos (por proveedor: dispositivos + magnitudes) |
| `events` | — | los últimos tipos de eventos vistos en el bus (tipo, hora, origen, muestra de payload) — a qué pueden atarse los triggers de evento |
| `create` | `name`, `trigger`, `actions`, opcionales `phrases`, `conditions`, `cooldownSeconds`, `enabled` | crear un escenario (validado: a los dispositivos/magnitudes desconocidos se responden los existentes más cercanos; el cableado de eventos se comprueba contra ciclos) |
| `run` | `name` o `query` | ejecutar un escenario ahora (emparejamiento difuso por nombres + frases) |
| `enable` / `disable` | `name` | activar/desactivar un escenario |
| `delete` | `name` | eliminar un escenario |

## Rutas (backend de la página del plugin)

| Método/Ruta | Rol | Qué hace |
|---|---|---|
| `GET /api/v1/plugins/scenarios/scenarios` | user | lista completa de escenarios |
| `POST /api/v1/plugins/scenarios/scenarios` | admin | crear/actualizar (el body lleva `id` para actualizar) |
| `DELETE /api/v1/plugins/scenarios/scenarios?id=` | admin | eliminar |
| `POST /api/v1/plugins/scenarios/run` | user | `{id}` — ejecutar ahora |
| `POST /api/v1/plugins/scenarios/toggle` | admin | `{id, enabled}` |
| `GET /api/v1/plugins/scenarios/registry` | user | instantánea de dispositivos por proveedor |
| `GET /api/v1/plugins/scenarios/events` | user | últimos tipos de eventos vistos en el bus (fuente del selector de triggers) |
| `GET /api/v1/plugins/scenarios/settings` | user | proveedores + intervalo de comprobación |
| `PUT /api/v1/plugins/scenarios/settings` | admin | `{providers: [herramientas], checkSeconds}` |

## Almacenamiento y límites

Todo vive en `ctx.sqlStore('scenarios')` (la base central — viaja en el
zip de copia de seguridad con el resto del estado del hogar); el motor
solo guarda en memoria el estado en ejecución (marcadores «desde cuándo
se mantiene», banderas de ejecución), así que tras un reinicio los
triggers de condición se rearman desde cero — la contabilidad de
enfriamiento (`lastFiredAt`, `lastFiredDay`) se persiste y sobrevive.
Las acciones `notify` y los push de disparos reutilizan el bus de
eventos del núcleo (tipo `notify`) — los móviles los reciben como
cualquier otro evento del hogar.

## Pruebas

`server/tests/scenarios.js` corre totalmente offline contra una
herramienta proveedora falsa (`node tests/scenarios.js`): validación de
creación, semántica de transición + duración + enfriamiento, condiciones
y ventanas horarias, cascadas ordenadas con esperas, ejecución difusa
por nombres y frases, horarios diarios/por intervalo, triggers de
evento (entrega, coincidencias de payload, plantillas), la acción
`event` con publicación, el rechazo de bucles de eventos al guardar y
la salvaguarda de cadena en runtime, activar/desactivar/
eliminar y la persistencia del estado tras reiniciar el motor.
