# Desarrollo de plugins holai (contrato de la API)

Un plugin de holai es **una carpeta con `manifest.json` + `index.js`** donde
`index.js` exporta un objeto con `execute(...)` (el Tool al que llama el
agente de IA), opcionalmente `routes(...)` (API HTTP de administración) más
`ui/index.html` (su propia pantalla de administración). Un plugin = UN tool:
el nombre del plugin ES el nombre del tool y la superficie de argumentos se
conmuta con un enum `action` dentro de `execute`.

Desarrollas en la carpeta `server/plugins/<name>/` de tu instancia, lo
pruebas en vivo y —cuando esté listo— publicas esa misma carpeta como
paquete npm; desde entonces los usuarios lo instalan desde el marketplace
del dashboard buscando por palabra clave ([marketplace.md](marketplace.md)).

## 1. Estructura de la carpeta

```text
my-plugin/
├── manifest.json      # the tool schema the AI sees + permissions + UI entry
├── index.js           # module.exports = { execute(args, ctx), routes?(ctx), health?() }
├── ui/index.html      # optional: own admin screen (iframe page)
├── ui/i18n/*.json     # optional: translations for the admin page (see §6)
├── migrations/        # optional: data-dir migrations for updates
└── package.json       # for npm publishing (version must equal manifest version)
```

## 2. manifest.json

```json
{
  "name": "my_plugin",
  "version": "1.0.0",
  "description": "What the tool does — the agent chooses it by this text, so
                  write it for the AI, not for humans.",
  "parameters": {
    "type": "object",
    "properties": {
      "action": {
        "type": "string",
        "enum": ["list", "run"],
        "description": "'list' shows ..., 'run' starts ..."
      }
    },
    "required": ["action"]
  },
  "ui": { "title": "My plugin", "entry": "ui/index.html" },
  "permissions": {
    "scopes": ["devices:lights:write"],
    "minRole": "user"
  },
  "events": [
    { "type": "my_plugin.washed", "label": "the car wash finished",
      "fields": ["car", { "path": "bay", "label": "wash bay number", "values": [1, 2] },
                 { "path": "car", "valuesFrom": { "tool": "my_plugin", "args": { "action": "list" }, "list": "data.cars", "pick": "plate" } }] }
  ]
}
```

Reglas que aplica el core: nombre de la carpeta == `name`; versión del
paquete npm == `version` del manifest; la primera instalación y cada
**scope nuevo** piden la aprobación del admin
([marketplace.md](marketplace.md)). `minRole` se aplica a las llamadas al
tool de todos los usuarios.

El campo opcional `"events"` declara los eventos del bus que publica tu
plugin (`ctx.publish` — vease la tabla de ctx abajo): un array de strings
"type" u objetos {type, label} (el label es una pista corta en ingles,
como los titulos de widgets). Cada entrada puede llevar tambien `fields` —
las rutas del payload que valen para matches, como strings "path" u
objetos {path, label}. Un campo tambien puede sugerir CON QUE matchear:
`values` estaticos (booleanos/enumeraciones) o un puntero `valuesFrom` a
tu propio tool de lista read-only — {tool, args?, list?, pick?} — asi el
editor ofrece nombres VIVOS (nombres de escenarios, camaras, modelos), no
suposiciones. El core los lista en `GET /api/v1/plugins`, y el editor de
escenarios rellena con esas declaraciones mas el trafico reciente del bus
los tres autocompletados — el campo **Event type**, las rutas de match de
payload y sus valores — asi un usuario puede cablear "tu evento -> una
accion" sin leer tu codigo. Nombra los tipos de evento `<plugin>.<que>`
(`cameras.detect`, `orbit.location`) y manten los payload planos y
documentados en la pagina del plugin.

Un campo más del manifest que el plugin backup entiende:
`"backup": { "include": ["vault"] }` — nombres de directorios (relativos a
tu data-dir) que viajan en el zip de recuperación ante desastres como
`files/<name>/…` ([plugins/backup.md](plugins/backup.md)); úsalo solo para
archivos que DEBEN vivir en disco para herramientas externas (p. ej. la
bodega de obsidian) — todo lo demás se queda en `ctx.sqlStore`.

## 3. index.js — la forma

```js
class MyPlugin {
  // ---- the TOOL (called by the AI agent / voice pipeline) ----
  async execute(args, ctx) {
    try {
      switch (args?.action) {
        case 'list': return { success: true, message: '…', data: {…} };
        case 'run':  return { success: true, message: 'done', data: {…} };
        default: return { success: false, error: `unknown action "${args?.action}"` };
      }
    } catch (err) {
      return { success: false, error: err.message }; // human error, never a crash
    }
  }

  // ---- own HTTP routes under /api/v1/plugins/<name>/… (optional) ----
  routes(ctx) {
    return [
      { method: 'GET', path: '/status', role: 'user', handler: (req, res) => res.json({ ok: true }) },
      { method: 'PUT', path: '/settings', role: 'admin', handler: (req, res) => { /* … */ } },
    ];
  }
}

module.exports = new MyPlugin();
```

- Los valores devueltos son `{ success, message?, data?, error? }` — el
  agente cita el `message` al usuario por voz; el mensaje SUCCESS de un
  tool lo escribe el propio plugin (las frases de servicio/fallos del lado
  del servidor ya las localiza el core, ver
  [agent-and-language.md](agent-and-language.md)).
  Pon `data.noData = true` cuando el tool no encontró NADA en una búsqueda
  tipo conocimiento (p. ej. la lista de cumpleaños del hogar no tiene a
  esa persona) — el pipeline le pregunta entonces al proveedor de IA
  configurado por una respuesta directa de conocimiento general
  («cumpleaños Pushkin») y la usa como respuesta hablada; sin respuesta
  del proveedor se queda tu frase «no encontrado». Nunca lo pongas para
  fallos de datos en vivo (dispositivos, clima) — el proveedor no debe
  inventar lecturas.
- El `role` de las rutas lo aplica el core (`kid < guest < user < admin`);
  la autenticación y la comprobación de scopes ocurren ANTES de que corra tu
  handler. Una ruta nunca puede ocultar los endpoints de gestión de plugins
  del core (se hace matching después de que las rutas del core hayan tenido
  su oportunidad). Lanza errores con un código de estado — los errores en
  crudo se convierten en HTTP 500.
- Un método `health()` opcional se ejecuta tras las actualizaciones del
  plugin; lanza una excepción para hacer rollback.
- **LA REGLA DE LOCALIZACIÓN** — las herramientas hablan el idioma del
  usuario: el core inyecta el `language` del pipeline en CADA llamada (chat,
  voice; las llamadas directas a `/tools` lo pasan por sí mismas). Un tool
  DEBE aceptar el argumento opcional `language` y componer su `message` en
  él; `en` es el respaldo para códigos sin frases. `language` es una clave
  de transporte reservada del core — una no declarada pasa igualmente la
  validación de argumentos.

### Detalle de las rutas HTTP

Archivos estáticos de UI — todo lo que hay bajo `<plugin>/ui/` lo sirve el
core en `GET /plugins-ui/<plugin>/<path>` (mismo origen que `/admin`). Las
páginas son HTML/JS simple (sin paso de build). Se autentican como lo hace
la SPA: leen `holai_token` del localStorage (mismo origen) y lo envían como
`Authorization: Bearer`. En el dashboard la página se abre en
`#/pui/<plugin-name>`; el elemento de navegación aparece automáticamente
para los usuarios cuyo rol satisface el `minRole` del plugin.

### Fallback de chat

Además de `execute`, un plugin puede exportar `chat(text, ctx)` — el PRIMER
plugin activado que lo haga se convierte en el fallback conversacional:
responde toda petición que no encaje con ningún tool (y todo caso en el que
el proveedor LLM configurado haya fallado). Devuelve `{ reply, model? }` o
`null` para declinar. Implementación de referencia:
[plugins/ollama.md](plugins/ollama.md).

## 4. La API de alojamiento del plugin — `ctx`

Todo lo que necesitas llega a través del argumento ctx. **No hagas
`require()` de internals del core** — esas rutas solo existen dentro del
repo empaquetado y se romperían en cuanto el plugin se instale desde npm.

| miembro | qué es |
|---|---|
| `ctx.plugin` | tu nombre de montaje (== nombre del manifest == nombre del tool) |
| `ctx.dataDir` | directorio de datos persistente que sobrevive a actualizaciones/reinicios del plugin (`<data>/plugin-data/<plugin>/`) — solo para artefactos en runtime (zips, cachés, staging); **el estado de configuración va en `ctx.sqlStore`** |
| `ctx.plugins` | visión de solo lectura de todos los plugins CARGADOS: `ctx.plugins()` → `{ name: { dir, dataDir, manifest } }` (información plana a nivel admin; por ejemplo, el plugin backup entrega así los directorios declarados por cada plugin — nunca escribas en el directorio de datos de otro plugin a través de ella) |
| `ctx.env` | copia de solo lectura del almacén de env (dashboard → Settings → Env variables); combínala con `process.env` |
| `ctx.logger` | logger con namespace |
| `ctx.publish(type, payload)` | publicar en el bus de eventos del hogar — se envía como push a los teléfonos a través del hub (ver [hub.md](hub.md)). Tipos: `notify`, o tu propio `<plugin>.<event>`; el host te añade el prefijo `plugin:` |
| `ctx.token(ttl='10m')` | JWT de máquina de vida corta (admin, `sub: plugin-<name>`) para llamar a la propia API HTTP del core o autenticarte ante TU contenedor sidecar (el mismo patrón de secreto que el worker del plugin cameras) |
| `ctx.sqlStore(sub)` | un almacén JSON por fila dentro de la holai.db central (tabla `store`, clave `plugin-<name>-<sub>`), la misma forma `data`/get/set/persist que JsonStore. **Todo el estado persistente del plugin vive aquí** — el zip de copia solo lleva la db (formato 2), el estado fuera de ella (medios, artefactos) no sobrevive a una restauración. Las versiones anteriores al registro guardaban archivos JSON en el directorio de datos: se importan en la primera lectura y borran el archivo, así un zip antiguo restaurado lo re-importa automáticamente |
| `ctx.user` | quién invocó la llamada al tool: `{ id, username, role, scopes }` (el core estampa la persona que llama autenticada, los plugins construyen sobre ella el enrutado de credenciales por usuario; una llamada de pseudousuario interna del plugin lleva `id: null` y el propio nombre del plugin) |
| `ctx.dbPath` + `ctx.snapshot(to)` | ruta de la holai.db central y una copia consistente awaitable (`await ctx.snapshot('<path>')`) — al estilo recuperación de desastres (el plugin backup embarca con ella todo el estado) |

¿Necesitas más? Propón una adición a esta tabla en lugar de saltarte el
contexto — la tabla es el contrato estable para la distribución (la carpeta
empaquetada y los paquetes npm obtienen exactamente la misma API).

### Servicios sidecar sin el socket de docker

Un plugin puede traer un `docker-compose.yml` junto a `index.js` — el
instalador lo fusiona en la pila principal (`COMPOSE_FILE` en `.env`; en
una configuración GPU también el `docker-compose.gpu.yml` hermano), de modo
que tu servicio se une a la red de holai y es alcanzable por nombre
(`http://<service>:<port>`; elige un nombre que no pueda chocar con los
servicios propios del core). El doctor avisa cuando no está fusionado.
Nunca hagas `require()` del SDK de docker ni montes el socket para esto.
Detalles: [deployment.md](deployment.md).

## 5. `ui/index.html` (pantalla de administración opcional)

Página HTML propia servida en `/plugins-ui/<name>/`, incrustada por el
dashboard en un iframe:

```html
<script>
  const headers = () => ({
    authorization: `Bearer ${localStorage.getItem('holai_token')}`,
    'content-type': 'application/json',
  });
  fetch('/api/v1/plugins/my_plugin/status', { headers: headers() }).then(r => r.json())
</script>
```

### Widgets del dashboard (opcional)

Un plugin puede ofrecer mosaicos compactos y vivos para la pantalla de
inicio del dashboard. Se declaran en el manifest:

```json
"widgets": [
  {
    "id": "last-motion",
    "title": "Last motion",
    "entry": "widgets/last-motion.html",
    "size": [2, 2],
    "min": [2, 1],
    "max": [2, 2]
  }
]
```

`size` es el área por defecto en la cuadrícula del dashboard (ancho × alto
en celdas), `min`/`max` acotan lo que el usuario puede ciclar. El HTML vive
en `ui/widgets/<id>.html` — servido en
`/plugins-ui/<name>/widgets/<id>.html` e incrustado por el dashboard como
un pequeño iframe same-origin, así que rige el mismo contrato que la página
de administración: el cargador i18n (`/plugins-i18n.js`, `data-i18n`,
`holaiT.ready.then(boot)`), el contrato de tema (`holai_theme` en
localStorage + postMessage `holai-theme`) y el token compartido
(`localStorage.getItem('holai_token')`) para llamar a las rutas propias del
plugin. Mantén el widget autocontenido, con fondo transparente y sin
desplazamiento — se dibuja dentro de una celda de cuadrícula de 88 px por
fila y refresca sus datos por su cuenta con un temporizador (el core no
empuja a los widgets). La pantalla de inicio del dashboard también lleva
dos widgets `core` integrados (salud del sistema, eventos en vivo) que
ningún plugin aporta; la disposición por usuario (orden + áreas) la
persiste la ruta `/dashboard/layout` del core.

Tarjetas de widgets en tiempo de ejecución: además de la lista estática del
manifest, un plugin puede implementar un método `widgets(ctx)` en `index.js`
que devuelva declaraciones extra — el core fusiona ambas listas por id (una
entrada en tiempo de ejecución gana el conflicto). Tuya lo usa para ofrecer
una tarjeta de gráficas por dispositivo **que realmente reporte lecturas
de sensores** (enchufes y hubs sin lecturas no reciben tarjeta — sus
interruptores viven en el widget de vista general)
(`entry: "widgets/device.html?dev=<id>"` — el widget toma el id del
dispositivo del query de su propia URL). Mantén el hook barato: se ejecuta
en cada llamada a `/dashboard/widgets`, así que sirve solo datos en caché y
devuelve `[]` cuando no hay nada; un hook lento o que falla degrada a la
lista estática.

Ajustes del widget: un widget que quiera una UI de ajustes declara
`"settings": true` en su entrada del manifest (o en su tarjeta runtime
`widgets(ctx)`) — el botón ⚙ aparece **solo en ese widget**. Los iframes de
los widgets son same-origin, así que el apretón de manos es una llamada de
función directa, sin carreras: el dashboard llama
`iframe.contentWindow.holaiWidgetSettings()` (reintentando mientras el
widget aún se monta o carga datos) y el widget devuelve su esquema y sus
valores actuales — `fields` son
`{id, type:'select'|'multi', label, options:[{v,l}]}` (etiquetas ya
traducidas con el i18n propio del widget; `options` puede ser dinámico,
p. ej. la lista de dispositivos), `values` son los ajustes actuales;
`null` significa "aún no listo". La llamada puede recibir los valores del
borrador actual — un widget puede reconstruir sus opciones en vivo (Tuya:
la lista de casillas de dispositivos sigue el toggle conectados/todos
antes de aplicar). El
dashboard dibuja un modal genérico (select = botones de elección, multi =
casillas) y al aplicar guarda los valores como el objeto `s` del elemento
de disposición (por usuario, en `/dashboard/layout`) y recarga el iframe
con `?s=<urlencoded json>` — el widget lee sus ajustes de su propia URL:

```js
let S = {};
try { S = JSON.parse(new URLSearchParams(location.search).get('s') || '{}'); } catch { }
```
Los clientes nativos (la pestaña del panel en la app móvil) incrustan las mismas páginas de widgets en WebViews y pasan `?token=` (el authenticate del núcleo lo acepta en cualquier ruta) y `?lang=` — el idioma de la URL manda sobre localStorage, que un WebView ajeno no tiene.

Los widgets de Tuya lo usan: la tarjeta general filtra solo-conectados
frente a todos los dispositivos más una lista de casillas por dispositivo
(el resumen es solo interruptores); la tarjeta de dispositivo elige el
periodo de la gráfica (24 h / 7 d / 30 d) y qué parámetros graficar (la
tarjeta es solo gráficas). Un mismo widget puede colocarse varias veces
con ajustes distintos (el elemento de disposición lleva `iid`) — p. ej. dos
tarjetas del mismo dispositivo: una grafica temperatura, otra humedad.

## 6. i18n de la página de administración

Las páginas incluyen una sola vez el loader compartido
(`<script src="/plugins-i18n.js"></script>`) y:

- marcan los textos con `data-i18n="KEY"` (textContent),
  `data-i18n-ph="KEY"` (placeholder), `data-i18n-title="KEY"` (title);
- ponen las traducciones como objetos planos `{ KEY: "text with {vars}" }`
  en `ui/i18n/{en,ru,es,de,pl,fr,nl}.json` (en es la tabla de fallback);
- usan `const t = window.holaiT.t;` para cadenas dinámicas
  (`t('KEY', {count})`).

El idioma elegido sigue al `holai_lang` del dashboard (en vivo, evento de
storage). Un `t()` funcional está disponible de forma síncrona, pero devuelve
la clave en crudo hasta que llega la tabla del idioma — una página que dibuja
contenido traducido de inmediato (listas, botones) espera `holaiT.ready`
antes del primer render y puede redibujar sus partes dinámicas con el evento
`holaiT:lang` cuando el usuario cambia de idioma

Contrato de tema: las páginas de plugins van por defecto en negro y siguen
el tema común del dashboard — al cargar leen la clave localStorage
`holai_theme` (`"light"` / `"dark"`, por defecto `"dark"`), escuchan eventos
de storage sobre esa clave y postMessages `{type:'holai-theme', theme}` del
frame padre, y la página refleja la paleta con una clase `html.light`.
Contrato del velo modal: el fondo de un modal fijo solo cubre el iframe del plugin; los clics en el marco de la app a su alrededor caerían muertos. Una página con modales fijos informa `{type:'holai-modal', open}` al padre cada vez que uno se abre/cierra; el host del dashboard entonces oscurece y desenfoca TODA la app ALREDEDOR del iframe (el marco queda apilado sobre el velo) y responde a un toque del velo con `{type:'holai-modal-close'}`, que la página atiende cerrando sus modales abiertos. Si `window.parent === window`, todo el intercambio se omite.

## 7. Estado del directorio de datos

Guarda el estado en `ctx.sqlStore` — la base SQLite central es la única
capa de estado persistente, y el zip de copia lleva exactamente esa db. La
ÚNICA excepción: las carpetas que el usuario puede abrir/tocar con una
aplicación externa (un editor de texto, Obsidian …) deben vivir como
archivos planos — decláralas (`manifest.backup.include`) y el zip de copia
también las lleva. El
directorio de datos (`ctx.dataDir`) es para artefactos en runtime (cachés,
archivos de preparación); los archivos ahí sirven como importación legada:
cuando el almacén está vacío, un `<archivo>.json` con la misma forma de
estado se importa en la primera lectura y se elimina. Cuando el FORMATO del
estado cambia entre versiones, escribe un descriptor
numerado `migrations/0020-add-field.js` con `up(state)/down(state)`
(ciclo de vida: [marketplace.md](marketplace.md)).

## 8. Flujo de desarrollo local

1. Crea `server/plugins/my_plugin/` en tu instancia en marcha con los
   archivos anteriores; el loader lo recoge al reiniciar — edita + reinicia
   (`npm run dev` recarga al guardar; en el despliegue Docker reinicia el
   contenedor del core tras editar el plugin).
2. Prueba el tool por voz o vía API:
   `POST /api/v1/tools/my_plugin {"action":"list"}` (token Bearer de
   `POST /api/v1/auth/login`).
3. Prueba las rutas/UI en la pantalla de plugins del dashboard.
4. Depura el caso "el agente lo eligió mal" afilando el `description` del
   manifest y las descripciones por acción.

## 9. Publicación en npm

1. Añade `package.json` a la carpeta del plugin:

```json
{
  "name": "@holai/plugin-my_plugin",     // community: "holai-plugin-my_plugin"
  "version": "1.0.0",                    // == manifest.json version
  "description": "…",
  "keywords": ["holai-plugin"],          // REQUIRED for marketplace discovery
  "main": "index.js",
  "dependencies": {}                     // real deps if any; installed on install
}
```

2. `npm publish` (los paquetes con scope necesitan `--access public`).
3. Las instalaciones/actualizaciones llegan luego desde el dashboard:
   búsqueda por palabra clave → Install → aprobar el diff de scopes → el
   core aplica staging, valida, migra, intercambia, hace health-check y
   registra `plugins.lock.json`. El rollback restaura el directorio de la
   versión anterior.
4. La regla de prioridad te protege: una carpeta local con el mismo nombre
   en `plugins/` ES la fuente de verdad; las operaciones del marketplace se
   niegan a sobrescribir ediciones locales (HTTP 409 +
   `{force: true}` para descartarlas a propósito).
   Detalles: [marketplace.md](marketplace.md).

## 10. Implementaciones de referencia

| plugin | demuestra |
|---|---|
| `manage_light` | tool mínimo, sin rutas/UI ([plugins/manage_light.md](plugins/manage_light.md)) |
| `esphome` | presets, customs en el data-dir, CLI por child_process + servicio sidecar opcional (guiado por `ctx.env`), página de UI completa ([plugins/esphome.md](plugins/esphome.md)) |
| `google_docs` | flujo OAuth2 en routes, almacén multi-cuenta en la base central (`ctx.sqlStore`), refresco de tokens, llamadas REST de Google ([plugins/google_docs.md](plugins/google_docs.md)) |
| `cameras` | `ctx.publish` (push al teléfono en eventos) + `ctx.token` (JWT de máquina hacia un contenedor worker), proxy de medios, detector dockerizado propio ([plugins/cameras.md](plugins/cameras.md)) |
| `orbit` | APIs externas gratuitas sin claves (Open-Meteo, Nager.Date), planificador con huso horario en el proceso del núcleo, recordatorios vía `ctx.publish`, UI de admin amplia ([plugins/orbit.md](plugins/orbit.md)) |
| `backup` | `ctx.snapshot` (copia consistente de la db), zip R/W de node puro (`lib/zip.js`), OAuth Drive + FTP mínimo (net) + S3 SigV4 sin dependencias, restauración pendiente consumida por el core al reiniciar, empaquetado de extras declarados formato-3 ([plugins/backup.md](plugins/backup.md)) |
| `obsidian` | tooling con fallback para todo: puente MCP (streamable-HTTP + proceso hijo stdio) al obsidian-mcp-server real, modo degradado de archivos directos, vigilante de auto-commits isomorphic-git, bodega en `backup.include` ([plugins/obsidian.md](plugins/obsidian.md)) |
| `composio` | puente SaaS en la nube: carga perezosa del SDK ESM (`import('@composio/core')` desde un plugin CJS), handshakes OAuth solo con key en el lado de Composio, puerta de enlace del agente en tres pasos (kits/find/run) ([plugins/composio.md](plugins/composio.md)) |
| `tuya` | cliente en la nube sin dependencias: REST firmado con HMAC (solo primitivas de crypto), caché de tokens + refresco, caché de dispositivos + mapeador de códigos DP en el tick `warmup`, credenciales combinadas de env/store ([plugins/tuya.md](plugins/tuya.md)) |

## Advertencias (convenciones del proyecto)

- Los archivos de rutas exportan factorías con dependencias inyectadas,
  p. ej.
  `module.exports = function routes({ pluginManager, agent, settingsStore })`
  — conecta las dependencias nuevas en `src/index.js` (solo relevante para
  rutas del lado del core).
- Los escapes `\"` estilo JSX de Svelte no son válidos dentro del markup —
  pasa las cadenas como expresiones JS o reconcomilla (incrustación HTML del
  dashboard).
- Escapa el HTML de los datos del usuario (`&<>"`) antes de inyectarlo.
