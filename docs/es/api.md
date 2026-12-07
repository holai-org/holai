# Referencia de la API

URL base: `/api/v1` (puerto 8080, mismo host que el dashboard). Todas las
rutas excepto `/auth/login` y `/health` requieren
`Authorization: Bearer <JWT>`; la aplicación de ámbitos sigue
[architecture.md](architecture.md).

## Auth y salud

| Método | Ruta | Scope | Descripción |
|--------|------|-------|-------------|
| POST | `/auth/login` | público | `{username, password, remember?}` → `{token, user}` (JWT, rol incrustado) |
| POST | `/auth/guest` | público | Sesión de invitado sin contraseña (rol menos privilegiado); acepta la misma flag `remember` |
| GET | `/health` | público | Estado del core + STT + TTS + plugins |

Por defecto el JWT emitido caduca tras `JWT_TTL` (12 h). Pasar
`"remember": true` emite en su lugar un token de larga duración
(`JWT_LONG_TTL`, por defecto 90 días) para que los clientes móviles
persistan la sesión entre reinicios de la app — ya la almacenan
localmente y la reutilizan vía `/auth/me`. El token es autosuficiente:
un cambio de rol/contraseña solo surte efecto al volver a iniciar
sesión, y todos los tokens emitidos previamente se invalidan a la vez
rotando `JWT_SECRET`.

## Voz y ejecución

| Método | Ruta | Scope | Descripción |
|--------|------|-------|-------------|
| POST | `/voice` | cualquier autenticado | `.wav` multipart (PCM 16 kHz), campo **`audio`** — pipeline completo STT → Agent → Tool → TTS; campo multipart opcional `history` (`cadena JSON de [{mine, text}]`, igual que en `/chat`) para que el asistente mantenga el diálogo en el pipeline de voz; sin él, la memoria rodante por usuario del core proporciona el contexto. Devuelve JSON + `audioId` |
| POST | `/chat` | cualquier autenticado | Variante de texto: JSON `{text, language?, history?}` **o** multipart con `text` + un archivo `media` adjunto (foto/vídeo). `history` es el contexto reciente de la conversación (`[{mine, text}, …]`, últimos ~20 turnos) que los clientes envían para que el Agent vea el diálogo en curso y no solo el mensaje actual. El medio adjunto se almacena, se audita y se muestra al Agent como parte del contexto del mensaje |
| POST | `/tts` | cualquier autenticado | `{text, language?}` — sintetiza texto arbitrario del cliente a través del pipeline de piper; devuelve bytes `audio/wav`. La voz se elige igual que para las respuestas guardadas (mapa por idioma vía `/settings/speech`); sin el contenedor TTS → 502. El énfasis Markdown de `text` se elimina de la versión hablada, igual que para las respuestas |
| POST | `/tools/:name` | scopes por plugin | Invocación directa de un tool sin voz; los args se validan contra el `parameters` del manifest |
| GET | `/tools` | cualquier autenticado | Tools disponibles para el *usuario actual* (ya filtrados por rol) |
| GET | `/audio/:id` | cualquier autenticado | Recupera una respuesta TTS generada por id |
| POST | `/media` | cualquier autenticado | Subida independiente de un adjunto de chat (multipart `file`, ≤ 25 MB) — devuelve `{id, kind, mime, size, url}` |
| GET | `/media/:id` | cualquier autenticado | Medio subido previamente |
| POST | `/notify` | cualquier autenticado | `{title, body, audioId?}` — publica una notificación in-app (push al teléfono cuando es remoto) |
| POST | `/dictation` | cualquier autenticado | Un chunk wav de un **dictado largo** — voz grabada durante minutos u horas y entregada como DATOS, nunca como comando. Multipart `audio` (chunk wav) o JSON `{id, audioBase64, target, doc, final}` (la vía del túnel del hub). Campos: `id` (id de sesión, lo genera el cliente), `target` (`message` \| `docs` \| `obsidian` — se honra en el PRIMER chunk), `doc` (nombre del documento/nota, opcional), `final` (`1` en el último chunk; un final sin audio finaliza la transcripción tal cual). Cada chunk se transcribe de inmediato (faster-whisper por chunk mantiene la latencia plana; el idioma detectado en el primer chunk fija la pista para el resto); una respuesta con `final: true` lleva `{text, minutes, chars, reply, confirmAudioId, audioId, delivered}` — `audioId` es una entrada `/media/:id` con la grabación FUSIONADA (destino message), `confirmAudioId` una confirmación hablada breve. Las sesiones viven en `data/dictation/<id>/` y sobreviven a un reinicio del núcleo; el tope duro es 2 h (la sesión se autofinaliza en el tope) |
| GET | `/dictation/:id` | cualquier autenticado | Estado de la sesión: `{id, target, doc, language, seconds, chars, final, text}` — la transcripción hasta ahora |

Un dictado terminado se difunde a todos los clientes como evento
**`dictation`** (`{by, id, minutes, chars, target, doc, audioId, text
(primeros 4000 caracteres), truncated}`) — los demás dispositivos lo
muestran como tarjeta del feed; la transcripción completa sigue
disponible vía `GET /dictation/:id`. Destinos de entrega: `message` →
tarjeta del feed más la grabación completa (entrada de media); `docs` →
el texto va por la herramienta [google_docs](plugins/google_docs.md)
(bloque fechado encima del documento, título por defecto "holai notes");
`obsidian` → el texto se añade a una nota (por defecto `Dictation.md`)
vía la herramienta [obsidian](plugins/obsidian.md). Cuando el plugin de
destino no está instalado/conectado, el dictado degrada honestamente a
una tarjeta de mensaje.

El pipeline de `/voice` también lleva el INICIO del dictado: frases como
"dictation", "dictation to my document" se emparejan ANTES del
agente y responden con `tool: "dictation"`, `args: {action: "start",
target}` (confirmación hablada) — el puente del altavoz entra en su
estado de grabación larga con esto; el dictado TERMINA con la palabra de
activación (altavoz) o el botón de parar (cliente).

Ejemplo de respuesta de `/voice`:

```json
{
  "transcript": "turn off the lights in the kitchen",
  "tool": "manage_light",
  "args": { "room": "kitchen", "action": "off" },
  "result": { "success": true, "message": "The lighting in the kitchen is off." },
  "audioId": "resp_ab12cd"
}
```

Sin contenedores STT/TTS alcanzables, `/voice` devuelve 502 con la URL del
servicio — esa es la degradación prevista, no un bug; `/chat` funciona por
sí solo (un fallo de TTS solo elimina `audioId`).

## Plugins

| Método | Ruta | Scope | Descripción |
|--------|------|-------|-------------|
| GET | `/plugins` | cualquier autenticado | Plugins instalados: versión, estado de activación, scopes concedidos, `minRole` |
| GET | `/plugins/:name/manifest` | cualquier autenticado | `manifest.json` en crudo |
| POST | `/plugins/:name/enable` | `plugins:update` | Registra el tool con el Agent |
| POST | `/plugins/:name/disable` | `plugins:update` | Anula el registro del tool, la instancia se descarga |
| POST | `/plugins/install` | `plugins:install` | Paquete npm (name/version) → instalación escalonada; los paquetes no verificados (fuera del scope @holai-org y de la lista aprobada) exigen `acknowledgeRisk: true` (docs/marketplace.md «Verificación de plugins y confianza») |
| POST | `/plugins/:name/apply-update` | `plugins:update` | Ejecuta validate → migrate → swap → health check; devuelve el diff de permisos si se requiere aprobación del admin |
| POST | `/plugins/:name/rollback` | `plugins:update` | Vuelve a la versión anterior |
| GET | `/plugins/:name/migrations` | cualquier autenticado | Lista de migraciones aplicadas / pendientes |
| GET | `/plugins/updates` | cualquier autenticado | Versiones instaladas vs. últimas de los paquetes bloqueados |
| DELETE | `/plugins/:name` | `plugins:remove` | Desinstalar (el estado se conserva para reinstalar) |
| * | `/plugins/<plugin>/<path>` | rol/scope por ruta | Rutas HTTP propias del plugin — el contrato está en [plugins-api.md](plugins-api.md) |

Las páginas de UI de los plugins se sirven (estáticas) en
`GET /plugins-ui/<plugin>/<path>`; se autentican llamando a la API anterior
con el token del dashboard.

## Ajustes, usuarios, auditoría, registro

| Método | Ruta | Scope | Descripción |
|--------|------|-------|-------------|
| GET/PUT | `/settings/ai-provider` | `settings:ai-provider` | Proveedor, modelo, temperatura, fallback |
| GET/PUT | `/settings/env` | `env:read` / `env:write` | Variables de env; los secretos son de solo escritura y van enmascarados en el GET |
| GET/POST | `/users` | `users:manage` | Perfiles del hogar, roles, restricciones de los niños, enrolamiento de voz |
| GET | `/audit` | `audit:read` | Registro consultable (filtrar por usuario, tool, rango de fechas de/a; paginación vía `limit` + `offset`).El filtro por tool incluye por defecto; `toolExclude=1` en su lugar quita las entradas del tool. Cada fila lleva también la respuesta: resultado del tool, respuesta del agente, cuerpo JSON de la ruta del plugin |
| GET/PUT | `/events/priorities` | `settings:events` | Reglas de prioridad de eventos (panel → Prioridades de eventos): una regla coincide por tipo, fuente y/o fragmento de texto y asigna `moderate` o `alarm`; gana la primera coincidencia, sin regla es `normal` |
| GET | `/events/recent` | `settings:events` | Los últimos ~200 eventos publicados (anillo, desde el reinicio) — el editor de reglas «marcar un evento pasado» |
| GET | `/events/alarms?since=ISO` | cualquier autenticado |  — los clientes ligeros lo sondean (el altavoz habla los eventos ALARM en voz alta); `deep=1` también lee el historial persistente de auditoría para la puesta al día de un teléfono tras estar sin conexión |
| GET | `/consent/pending` | cualquier autenticado | Solicitudes de permiso de IA abiertas ([architecture.md](architecture.md) «Permisos de IA y consentimiento») — propias; el admin ve todas. Respuesta `{requests: [{id, userId, username, kind, key, name, at}]}` |
| POST | `/consent/respond` | dueño o admin | `{id, allow, always?}` responde una solicitud pendiente; `always:true` eleva el modo del sujeto a `allow`. Errores: 403 (no es el dueño), 404 (ya respondida/expirada) |
| GET/PUT | `/permissions/:userId` | `settings:ai-permissions` | Modos de permiso de IA por usuario: mapas `{provider, tool, device, scenario}` de `allow/ask/deny` (por defecto `ask`); el PUT toma `{kind, key, mode}` |
| GET | `/permissions/catalog` | `settings:ai-permissions` | Qué se puede permitir: proveedores externos + acciones `control` de cada herramienta; las claves de dispositivos las da `GET /plugins/tuya/devices` |
| POST | `/stt` | cualquier autenticado | Transcripción desnuda: multipart `audio` (wav 16 kHz PCM) → `{text, language}` — las respuestas habladas de consentimiento del altavoz; sin agente ni herramientas |
| GET | `/registry/search?q=` | `plugins:install` | Búsqueda en el marketplace de npm |
| GET | `/registry/:pkg` | `plugins:install` | Detalles del paquete + vista previa del manifest + scopes + `trust` (oficial/aprobado/no verificado) |
| GET | `/updates` | cualquier autenticado | Estado de actualización del core: versión actual, canal, release más reciente del canal, `updateAvailable`, petición en cola, estado vivo del actualizador, historial (docs/deployment.md «Actualizaciones de software y reversión») |
| POST | `/updates/check` | cualquier autenticado | Forzar ahora una consulta de releases de GitHub (caché del feed de 10 min; `HOLO_GH_API` sustituye la base de la API — para tests/forks) |
| PUT | `/updates/channel` | `settings:updates` | `{channel: stable\|unstable, repo?: owner/name}` — el canal decide si los prereleases cuentan |
| POST | `/updates/apply` | `settings:updates` | `{version?}` (por defecto: la más reciente del canal) — instantánea de la base → petición en cola para el actualizador del host; solo modo docker (409 con los comandos manuales si no) |
| POST | `/updates/rollback` | `settings:updates` | `{version?}` (por defecto: la versión anterior) — deja la misma petición de reversión (imagen anterior + instantánea de la base previa a la actualización) |

**WebSocket** `ws://…/api/v1/events` — empuja eventos en vivo al dashboard:
estado de plugins cambiado, progreso de actualización, pasos de migración,
errores, comandos entrantes, cambios de `speech.language`. Los teléfonos
remotos reciben los mismos eventos como tramas `push` a través del hub
(ver [hub.md](hub.md)). Cada evento lleva `priority` cuando una regla coincide (`moderate`/`alarm` — ver `/events/priorities`).
La puerta de permisos de IA publica `consent.request` (un diálogo en la app / una pregunta hablada en el altavoz) y `consent.done` (la respuesta o el timeout) por cada llamada controlada — véase docs/architecture.md.

## Tokens de máquina (plugin → core / auth de sidecar)

`ctx.token(ttl='10m')` acuña un JWT de vida corta con rol admin y
`sub: plugin-<name>` — la autenticación estándar entre un plugin, la API del
core y sus propios contenedores worker. Cameras-worker es el usuario de
referencia: las llamadas de ingesta worker → core llevan un JWT de máquina
acuñado por sí mismo; revocar = rotar `JWT_SECRET`.
