# scenarios — automatizaciones del hogar por condiciones de dispositivos

Un plugin preconstruido que convierte la casa en un conjunto de
**automatizaciones**: un escenario vigila los datos de ENTRADA (estados
de los dispositivos de los plugins de dispositivos, la hora del día) y,
cuando se cumplen sus condiciones, ejecuta una CASCADE de acciones
(conmutar dispositivos, esperar entre pasos, enviar un aviso, llamar
cualquier otra herramienta). Los escenarios se crean y se ejecutan **por
voz** y se editan en el **panel** — la página del plugin en
`#/pui/scenarios`.

Es como las dos mitades clásicas de cualquier app de hogar inteligente,
unidas: un registro de dispositivos (qué existe y qué informa) y un
motor de automatización (CUÁNDO algo → HACER algo). holai ya tiene los
dispositivos — este plugin añade sobre ellos la capa CUÁNDO→HACER.

## Modelo de escenario

```json
{
  "name": "Salgo",
  "phrases": ["me voy de casa"],
  "enabled": true,
  "trigger": { "type": "condition", "provider": "tuya", "device": "Sensor del pasillo",
               "attribute": "temperature", "op": ">", "value": 30, "forSeconds": 120 },
  "conditions": [ { "window": { "start": "08:00", "end": "23:00" } } ],
  "actions": [
    { "type": "device", "provider": "tuya", "device": "Enchufe del calefactor", "command": "off" },
    { "type": "notify", "text": "Hace calor en el pasillo — el calefactor está apagado." }
  ],
  "cooldownSeconds": 600
}
```

| parte | qué es |
|---|---|
| `trigger` | QUÉ arranca el escenario — exactamente uno: **condición** (una lectura cruza un umbral: `{device, provider, attribute, op, value, forSeconds?}`), **horario** (`{kind:"daily", time:"22:00", weekdays:[1..7]?}` o `{kind:"interval", minutes:30}`), **manual** (frase de voz o el botón Ejecutar del panel) |
| `conditions` | condiciones opcionales que TODAS deben cumplirse al dispararse: comparaciones de dispositivo (la misma forma que un trigger de condición) y/o una ventana horaria (`{window:{start,end}}`, las nocturnas envuelven la medianoche) |
| `actions` | la cascada ordenada: `{type:"device", …}` (controlar un dispositivo), `{type:"wait", seconds}` (pausa entre pasos, ≤ 300 s), `{type:"notify", text}` (push a los móviles), `{type:"tool", plugin, args}` (llamar cualquier otra herramienta de holai), `{type:"scenario", name}` (ejecutar un escenario existente — las cadenas se limitan a profundidad 3 y un escenario no puede ejecutarse a sí mismo, así que un bucle accidental A→B→A termina) |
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
  (`tuya` por defecto) llamando a su acción `devices` (la instantánea se
  cachea un minuto — una casa tranquila cuesta una llamada al
  proveedor).
- **Los triggers de condición disparan en la TRANSICIÓN**: la lectura
  debe salir de la zona del umbral y volver a entrar antes de volver a
  disparar (más el enfriamiento). `forSeconds` exige que la condición se
  mantenga tanto tiempo seguido (p. ej. «por encima de 30° durante 2
  minutos») — un parpadeo del sensor no dispara la cascada.
- **Los horarios** disparan una vez por minuto que coincida (diario, con
  máscara de días opcional) o cada N minutos (intervalo).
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

## Por voz

Frases típicas (el asistente compone el escenario estructurado; la
herramienta valida los nombres contra el registro y responde con los
dispositivos existentes más cercanos cuando un nombre falla):

- «Crea un escenario: si la temperatura del pasillo supera los 30 grados
  durante dos minutos, apaga el enchufe del calefactor y avísame.»
- «Todos los días a las once de la noche apaga todas las luces y cierra
  las persianas.» (un escenario de horario; el asistente lista una acción
  por luz)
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
  condición / diario / intervalo) con listas de proveedor, dispositivo y
  magnitud alimentadas por el registro vivo; constructor de condiciones
  (condiciones extra + ventana horaria); constructor de acciones (paso
  de dispositivo, espera, aviso, llamada genérica a herramienta) con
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
| `create` | `name`, `trigger`, `actions`, opcionales `phrases`, `conditions`, `cooldownSeconds`, `enabled` | crear un escenario (validado: a los dispositivos/magnitudes desconocidos se responden los existentes más cercanos) |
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
por nombres y frases, horarios diarios/por intervalo, activar/desactivar/
eliminar y la persistencia del estado tras reiniciar el motor.
