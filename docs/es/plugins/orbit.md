# orbit — lugar, hora y tu día entero

El plugin combinado de geo/fecha-hora/calendario: le dice al asistente
**dónde está la casa, qué hora es allí, el tiempo, los festivos y quién
cumple años**. El agente lo elige para "¿qué tiempo hace?", "recuérdame a
las 7:30", "¿cuándo es Pascua?", "¿quién cumple años pronto?" — y el
fallback de chat de Ollama recibe en cada turno una línea `facts`
condensada con todos estos datos, así que las preguntas generales ("¿son
días festivos en Polonia?") se responden con datos reales y no
alucinaciones.

Todo funciona sin claves API sobre servicios públicos gratuitos; sin
internet el plugin indica qué no pudo obtener y nunca rompe el turno de
voz.

## Instalación

Plugin integrado (pantalla Plugins → activar). Utiliza:

- **Open-Meteo** geocodificación y pronóstico (`api.open-meteo.com`,
  `geocoding-api.open-meteo.com`) — sin clave ni cuotas;
- **Nager.Date** (`date.nager.at`) para festivos por código ISO de país
  (el país de la ubicación se deduce automáticamente del lugar fijado).

## Configuración

1. Por voz: "pon la ubicación de la casa en [*Berlín*]" — o la UI de admin.
2. UI de admin: el campo Place geocodifica el nombre (sugerencias de
   Open-Meteo, elige una con clic). Al guardar se almacenan lat/lon, país y
   huso horario local: toda fecha/hora y alarmas se evalúan en ese huso, no
   el del servidor.
   El idioma de los avisos programados (alarmas y recordatorios de
   cumpleaños y festivos) se cambia en la página del plugin — inglés por
   defecto.

La página del plugin se divide por lógica: una **línea de estado** (fecha y
hora locales y temperatura actual) y la sección de **domicilio** — la
dirección actual (nombre, región, país, coordenadas, zona horaria) se
muestra de inmediato en una sola tarjeta, y la **elección por mapa sin
claves** — un mapa Leaflet incrustado (tiles de OpenStreetMap, ficheros
incluidos en el plugin, sin API keys) — la sustituye **en la misma
tarjeta** solo cuando aún no hay lugar o al pulsar "Cambiar" ("Cerrar"
vuelve a la vista de dirección): haz clic para soltar el marcador y
confirma "Set as home", o pulsa "My location" (geolocalización del
navegador). El mapa se inicializa de forma perezosa — la página no carga
tiles hasta que el selector se abre de verdad. Las coordenadas del
marcador reciben un nombre legible vía geocodificación inversa de
Nominatim (también sin claves), así que la acción `set_location` acepta
tanto un nombre `place` como `latitude` + `longitude`. El **idioma de los pushes** para notificaciones programadas
vive en su propia sección al final de la página — fija el idioma solo de
los pushes proactivos del plugin (alarmas, cumpleaños, festivos); las
respuestas de voz siempre siguen el idioma de la petición del usuario.

## Acciones de la herramienta (POST /api/v1/tools/orbit)

| acción | parámetros extra | qué hace |
|---|---|---|
| `status` | – | instantánea completa: lugar, hora local, tiempo actual, alarmas, próximos cumpleaños/festivos |
| `facts` | – | lo mismo en una línea compacta — así lo llama Ollama |
| `now` | – | fecha, hora, día de la semana, huso horario de la casa |
| `set_location` | `place` | geocodifica un nombre de lugar y lo hace la ubicación de la casa |
| `weather` | `days?` (1–7, por defecto 3), `place?` | pronóstico para la casa (u otro lugar) |
| `alarms` | – | lista de alarmas fijadas |
| `alarm_add` | `time` (HH:MM) O `in` (`15`, `"15m"`, `"2h30"`, `"1:30"` — minutos/intervalo; la forma "fija una alarma en 15 minutos"), `date?` (`AAAA-MM-DD`, `DD.MM.`, `today`/`tomorrow` — hoy por defecto), `label?`, `repeat?` (`once`/`daily`/`weekdays`), `weekdays?` (`Mon,Wed` o `1,3`) | fija una alarma (los intervalos relativos se resuelven a una hora absoluta en el huso de la casa; con fecha no puede estar en el pasado); suena como push al teléfono (bus de eventos `notify`) y hablado en el altavoz de destino (`speaker?`, p. ej. «cocina») — o en todos si no hay destino |
| `alarm_remove` | `id` o `all: true` | quita una alarma / todas |
| `birthdays` | – | cumpleaños ordenados por días que faltan |
| `birthday_add` | `name`, `date` (AAAA-MM-DD o DD.MM.) | añade una persona (también por voz) |
| `birthday_remove` | `name` | quita a una persona |
| `birthdays_import` | `text` | pega una lista de contactos (una por línea: `Nombre, AAAA-MM-DD`; tolera CSV/punto y coma/dos puntos) |
| `holidays` | `country?` (ISO-2), `year?` | festivos públicos de Nager.Date con los "faltan N días" |

La forma del resultado es la estándar `{success, message, data}` — el
agente reproduce el `message`: "alarma de 7:30 entre semana fijada para la
luz de la cocina", "3 cumpleaños esta semana: Anna en 3 días (22)…".

## Recordatorios de cumpleaños y alarmas (bus de eventos del host)

El plugin mantiene un planificador dentro del proceso del núcleo:

- cada alarma que coincide con el minuto actual en el huso de la casa suena
  exactamente una vez (`ctx.publish('notify', …)` → el hub envía el push a
  los teléfonos); las alarmas `once` quedan marcadas como hechas; el altavoz lo reproduce al dispararse: con destino `speaker`
  («cocina») solo suena ese altavoz, sin destino — todos; los eventos de
  peligro de prioridad `alarm` suenan como «¡Alarma! …» en todos los
  altavoces (ver [speaker.md](../speaker.md) «Alarmas»).
- cumpleaños: una vez al día (9:00 hora de casa) — quién cumple **hoy** y
  quién en los próximos 7 días;
- festivos: cuando el próximo festivo está a 3 días o menos, un aviso único
  al día.

El estado "ya disparado" se guarda (SQLite `plugin-orbit-…`), por eso un
reinicio del núcleo no dispara dos veces el mismo minuto. Borrar los datos
del plugin deja alarmas y cumpleaños vacíos.

## UI de administración

Pantalla Plugins → página de orbit: línea de estado, búsqueda de lugar,
tabla de alarmas (añadir/quitar), tabla de cumpleaños con importación
(pegar una lista o cargar un archivo CSV/JSON) y los festivos del año.
Traducido completamente (los siete idiomas) como el resto del panel.

## Diagnóstico

- "no hay ubicación fijada…" → nunca se fijó el lugar (`set_location` o UI).
- Los errores de tiempo/festivos se devuelven literalmente si su servicio
  está caído — reinténtalo más tarde; alarmas y recordatorios no dependen
  de ellos (solo necesitan la hora local).
- Un push que no llega → comprueba la conexión del teléfono con el hub
  ([../hub.md](../hub.md)); el tipo del bus de eventos es `notify`.
