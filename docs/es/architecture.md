# Arquitectura

## Patrón de Agent y Tools

El núcleo del sistema actúa como un **Agent**; los plugins sirven de
**Tools** que la IA puede invocar dinámicamente. Cada plugin se registra con
una descripción JSON precisa de sus capacidades; el agente compara la
petición con los tools disponibles para el usuario actual y ejecuta el
elegido.

Recorrido de una petición de voz (el pipeline completo):

1. El cliente graba audio en `.wav` (PCM 16 kHz) y lo publica en el core.
2. STT — el core envía el audio a un contenedor faster-whisper y recibe el
   texto transcrito.
3. Agent — el texto se pasa al modelo de IA (matcher simulado, LLM local o
   en la nube — ver [agent-and-language.md](agent-and-language.md)), que
   compara la petición con los tools disponibles.
4. Ejecución del tool — el core llama al `execute()` del plugin; el
   resultado es un objeto `{success, message?, data?, error?}` cuyo
   `message` es lo que oye el usuario.
5. TTS y respuesta — piper sintetiza la respuesta; el cliente recibe JSON +
   el audio de la respuesta.

```mermaid
graph TD
    Client[Flutter Client] -->|1. POST .wav| Core[holai Core Node.js]
    Core -->|2. Transcribe| Whisper[Faster-Whisper]
    Core -->|3. Agent| Agent[AI Agent Layer]
    Agent -->|4. Tool| Plugins[Plugins Engine]
    Plugins -->|execute| Tool[Specific Plugin]
    Core -->|5. Synthesize| Piper[Piper TTS]
    Core -->|6. JSON + .wav| Client
```

Los detalles del estado, de los plugins y del almacenamiento siguen más
abajo; la superficie REST está en [api.md](api.md) y la interfaz de
administración en [dashboard.md](dashboard.md).

## El estado vive en la base de datos

Los usuarios, los ajustes, las variables de entorno, la selección de plugins
activados/desactivados, el bloqueo de plugins y el REGISTRO DE AUDITORÍA
viven en la base de datos SQLite (`holai.db`) — tabla `store` (una fila por
almacén lógico, valor JSON: users / settings / env / plugin-state /
plugins-lock) y tabla `audit` (columnas de filtro extraídas + JSON completo
del evento, filtrado SQL real). Las clases con interfaz `store`
(`SqlStore`) son drop-in compatibles con los antiguos almacenes de archivos
JSON, de modo que las rutas y los servicios quedan intactos.

- `holai.db` es la ÚNICA capa de estado persistente — no hay fallback JSON
  ni migración desde archivos antiguos: una fila de almacén ausente se
  rellena simplemente con los valores por defecto del almacén al arrancar.
  El archivo vive en el directorio de datos (`data/holai.db`, `DB_PATH`
  lo anula); una copia heredada en la raíz se mueve en el próximo arranque.
- El historial de mensajes/conversaciones NO se persiste así a propósito
  (las respuestas de voz son audio efímero); la retención del registro de
  chat pertenece al almacén de medios.
- La copia de seguridad de toda la instancia la hace el plugin **backup**
  ([plugins/backup.md](plugins/backup.md)): programado, envía un zip con el
  solo el snapshot de la db (formato 2 — el estado de cada plugin ya está
  dentro de la db, en filas `ctx.sqlStore`) a Google Drive (por
  defecto)/FTP/S3 y lo restaura sobre una instalación nueva. A mano:
  copiar `holai.db` (+ los directorios de medios). Los zips antiguos
  formato 1 que llevaban `data/plugin-data/**` siguen restaurando — los
  plugins re-importan sus archivos JSON a la db en la primera lectura.
  Borrar el archivo de la base de datos reinicia de facto el hogar (usuarios/ajustes/env/selección de plugins vuelven a sus
  valores por defecto: admin/admin por defecto, proveedor mock, sin claves
  de env).

## Permisos y roles

El control de acceso se divide en dos capas: **quién pregunta** (roles de
usuario) y **qué se permite hacer a un plugin** (ámbitos de permiso). Ambas
las aplica el core antes de ejecutar cualquier tool.

### Roles de usuario

| Rol | Quién | Capacidades |
|------|-----|--------------|
| `admin` | Propietario | Todo: instalar/actualizar/eliminar plugins, configurar env, cambiar el proveedor de IA, gestionar usuarios |
| `user` | Miembro de la familia | Invocar todos los plugins marcados con `minRole: user`, ver estados de dispositivos |
| `guest` | Temporal | Solo plugins con `minRole: guest` (luces, música); sin acceso al historial, sin tools sensibles |
| `kid` | Niños | Tools en lista blanca + restricciones por horario (horario silencioso). La puerta de rol solo deja pasar herramientas declaradas al nivel `kid` — el más bajo, que también pasan guests y usuarios (luces, música, hora/alarmas); la lista blanca por usuario acota más — cerraduras, cámaras, backups etc. quedan inalcanzables |

Resolución del rol:

1. Los clientes se autentican con un JWT (emitido en el login); el rol va
   incrustado en el token.
2. Para la voz, un paso opcional de reconocimiento del hablante (embedding
   de voz) mapea el audio a un perfil del hogar; con baja confianza la
   petición cae al rol menos privilegiado (`guest`).

### Ámbitos de permiso

Los plugins declaran lo que necesitan en `manifest.json`. El Agent solo ve
los tools que el usuario actual puede llamar, y la ejecución de los tools
vuelve a comprobar los ámbitos en el momento de la ejecución (defensa en
profundidad):

```json
{
  "name": "manage_light",
  "permissions": {
    "scopes": ["devices:lights:write"],
    "minRole": "user"
  }
}
```

Convención de ámbitos: `<domain>:<resource>:<action>` — p. ej.
`devices:lights:write`, `media:music:play`, `system:exec`,
`data:history:read`, `network:external` (cualquier llamada HTTP saliente de
un plugin).

Las operaciones internas (core) usan la misma convención:
`plugins:install` / `plugins:update` / `plugins:remove`, `env:write` (los
valores se enmascaran siempre en las respuestas), `settings:ai-provider`.

### Flujo de aplicación

```text
voice/HTTP request → auth token / speaker ID → role
    → tool list filtered by role (the LLM only sees allowed tools)
    → agent picks tool → callTool()
    → permission check: role ≥ minRole AND scopes ⊆ user's granted scopes
    → execute → audit log (who, which tool, args, result, timestamp)
```

Cada ejecución se escribe en el registro de auditoría, visible en el panel
de administración — así siempre es posible responder "qué comando apagó las
luces a las 3 de la madrugada".

### Configurar derechos y permisos (cómo hacerlo)

Todo vive en el dashboard; no hace falta ningún fichero de configuración.

| Qué | Dónde | Controla |
|---|---|---|
| Cuentas y roles | **Usuarios** | crear usuarios, elegir el rol (`admin`/`user`/`guest`/`kid`), contraseñas |
| Lista blanca de herramientas por usuario | **Usuarios** → "herramientas permitidas" | multiselección sobre las herramientas instaladas en este momento (chips conmutables, se guarda como lista separada por comas, `tuya, media_library`); vacío = todo lo que el rol permite. Las herramientas filtradas desaparecen de la lista del LLM Y se rechazan en la ejecución |
| Modos de permiso de IA | **Permisos de IA** | por usuario: `permitir siempre` / `preguntar cada vez` / `denegar` para proveedores externos, acciones de control de herramientas, dispositivos concretos, escenarios concretos (véase «Permisos de IA y consentimiento» abajo); el botón «Siempre» del diálogo de consentimiento escribe en el mismo almacén |
| Horario silencioso de los niños | **Usuarios** → interruptor de horario silencioso + inicio/fin | durante la ventana toda llamada a herramienta del niño se rechaza (403, antes de que corra cualquier herramienta) |
| Scopes de plugins | **Marketplace** en la instalación | los scopes declarados se muestran y se aprueban una vez por instalación/actualización; no por usuario |
| Identidad del altavoz | `config.yaml` del altavoz (`core.username/password`) | cada altavoz entra COMO un usuario del hogar — el altavoz del cuarto del niño entra con la cuenta del niño, así que rol, lista blanca, horario silencioso y consentimiento se le aplican igual |

Una configuración práctica para los niños:

1. Crea la cuenta del niño con rol `kid` (su propio login funciona también en
   una app de teléfono/tablet propia).
2. Pon en lista blanca las herramientas que el niño puede usar —    p. ej. `tuya` para la lámpara de su cuarto y `media_library` para música.
   Ojo con la restricción de dos capas: un `kid` primero debe pasar el
   `minRole` de cada herramienta (solo luces, música y hora/alarmas se
   declaran al nivel `kid`, el más bajo (también lo pasan los guests) — cerraduras, cámaras, backups, escenarios,
   acciones web quedan inalcanzables para los niños pase lo que pase la
   lista blanca), y la lista blanca acota después lo que queda.
3. Activa el horario silencioso (p. ej. 21 → 7): de noche la IA no responde
   nada más que preguntas generales — cualquier llamada a herramienta se
   rechaza con un mensaje claro.
4. Dale al niño un **altavoz propio**: apunta su `config.yaml` al core con el
   usuario/contraseña del niño. Las peticiones de voz desde ese altavoz corren
   bajo el rol del niño — lista blanca, horario silencioso y modos de permiso
   de IA se aplican igual que en su teléfono. De noche una pregunta general
   aún se responde (sin herramienta y sin proveedor cuando responde el modelo
   local), accionar la casa no.
5. Consentimiento para el niño: una petición en modo `ask` levantada por el
   niño la responde o bien el diálogo de su propia app o bien **cualquier
   admin** (el padre) — la app del padre lista las solicitudes pendientes de
   todo el hogar y puede aprobarlas o denegarlas a distancia. «Permitir
   siempre» es de facto una decisión parental.

Todo lo que hace el niño cae en el mismo registro de auditoría (usuario,
herramienta, argumentos, resultado) — incluido qué proveedor externo
respondió, cuándo se pidió consentimiento y quién lo concedió.

## A dónde va el código modificado

Aspectos destacados de la estructura del código fuente (el core es
`server/src/`):

| Área | Archivos |
|---|---|
| Punto de entrada HTTP + servicio de la UI de plugins | `server/src/index.js` |
| Carga de plugins, montaje de rutas, filtrado de tools | `server/src/core/PluginManager.js` |
| Actualizaciones escalonadas de plugins, marketplace de npm | `server/src/core/PluginUpdater.js` |
| Estado SQLite + auditoría | `server/src/core/sqlStore.js`, `server/src/core/audit.js` |
| Rutas del pipeline de voz | `server/src/routes/voice.js`, `server/src/routes/chat.js` |
| Agent + proveedores LLM | `server/src/services/agent.js` |
| Túnel de acceso remoto | `server/src/services/hubSession.js`, `hub/server.js` |
| Autenticación de máquina para llamadas plugin→core | `server/src/core/auth.js` (JWT_SECRET) |

## Confinamiento de la IA e integridad del código

Una IA externa inyectada por prompt (o simplemente con fallos) nunca debe poder parchear el código de holai ni llegar al SO. La defensa es por capas:

- **La superficie del agente es una lista cerrada de herramientas.** El modelo solo puede emitir `{tool, args}` contra los manifiestos que le dieron, y `callTool` revalida cada llamada: los parámetros desconocidos se rechazan, los campos con `enum` (p. ej. `action: on|off` de la luz, `action: status|run` del backup) actúan como lista blanca de valores y los tipos string/número se comprueban estrictamente (`PluginManager.validateArgs`). Ningún esquema contiene cadenas de shell, rutas ni trozos de código libres — no existe una herramienta «ejecutar comando». Rol, scopes y (para niños) horario silencioso se vuelven a comprobar en la ejecución, no solo al armar la lista de herramientas.
- **Las primitivas destructivas nunca son herramientas del agente.** Las escrituras a nivel de código (instalar del marketplace, restaurar un plugin, migraciones) y el lanzar procesos (compilación de esphome, CLI del backup) viven solo tras rutas de admin del dashboard; la herramienta backup visible para el agente solo sabe `status`/`run`. Los paquetes de plugins vienen del marketplace que eligió el admin — una instalación por el admin es una decisión explícita de confianza.
- **Nivel de SO (despliegue en Docker).** El contenedor del core corre con **sistema de archivos raíz de solo lectura** (`read_only: true`, `/tmp` en tmpfs): `server/src`, `node_modules` y `dashboard/dist` son físicamente inmodificables en tiempo de ejecución — incluso un proceso totalmente comprometido no puede tocar el código; solo el bind mount de plugins, el volumen de datos y `/tmp` son escribibles, y las capacidades Linux están recortadas (`cap_drop: [ALL]`, `no-new-privileges`). Un fichero de plugin adulterado es el único camino de código persistente restante — revisa la carpeta plugins con el mismo rigor que el marketplace.
- **Sin Docker (bare metal).** Ejecuta `npm start` con un usuario de SO dedicado sin privilegios y niega a ese usuario la escritura (ACL NTFS / chmod) en `server/src`, `server/dashboard` y `node_modules`. Así el proceso Node no puede parchear su propio código aunque una capa ceda.

La integridad es observable: cada llamada a herramienta, instalación/restauración de plugin y cambio de permisos cae en el registro de auditoría con el usuario que actuó.

## Permisos de IA y consentimiento

Capa aparte de la integridad de código de arriba: QUÉ puede usar la IA por su cuenta, por usuario. Tres modos por sujeto — **allow** (actúa libremente), **ask** (cada uso espera una confirmación: un diálogo en la app, un sí-no hablado en el altavoz; el valor por defecto) y **deny** (la IA no debe tocarlo). Sujetos:

| clase | qué |
|---|---|
| `provider` | un servicio de IA externo (openrouter, openai, anthropic) — las consultas no salen de casa sin consentimiento; ollama/llamacpp locales nunca preguntan |
| `tool` | las acciones de control de una herramienta (reproducir música, escribir en la bóveda, lanzar un escenario …) — las consultas de solo lectura nunca preguntan |
| `device` | un dispositivo controlable (tuya control por dispositivo resuelto, habitaciones de manage_light) |
| `scenario` | un escenario definido por el usuario (una ejecución iniciada por la IA) |

Mecánica: la puerta (`src/core/consent.js`) comprueba el modo; en `ask` publica un evento `consent.request` y pausa el pipeline hasta que el usuario responde (`POST /consent/respond`, timeout ~45 s → denegación). El cliente Flutter muestra el diálogo (permitir una vez / siempre / denegar); el puente del altavoz pronuncia la pregunta y parsea el sí-no hablado. «Siempre» eleva el modo del sujeto. Los cambios de modo los gestiona el admin en el dashboard (página Permisos de IA) y caen en la auditoría.

La lógica escrita por el usuario nunca pregunta: el auto-disparo de escenarios (evento, condición, programa) y los pasos encadenados van sin la puerta — el editor de escenarios es la voluntad explícita del usuario. Mecánicamente: el núcleo marca cada llamada de pseudousuario de plugin con `ctx.aiCall = false` (PluginManager) y los plugins con puerta (tuya, manage_light, scenarios) entonces se saltan `ctx.confirm` — una llamada del chat o del dashboard de un usuario real sigue preguntando. Así una IA externa no puede accionar un dispositivo sin consentimiento, y el consentimiento concedido se revoca cambiando el modo a `deny` en el dashboard.
