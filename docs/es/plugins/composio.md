# composio — acciones en apps SaaS online

Un plugin preconstruido que le da al asistente manos dentro de
**1000+ apps online** (gmail, google_calendar, slack, github, notion,
todoist, spotify, linkedin, …) a través de la plataforma
[Composio](https://composio.dev/). El agente elige un toolkit, encuentra
el tool exacto para la tarea y lo ejecuta — los handshakes OAuth y el
almacenamiento de tokens viven en el lado de Composio; el hogar solo
guarda claves de API.

## Identidades — un proyecto por persona

Una clave de API de Composio pertenece a un solo proyecto, y quien la
tenga puede llegar a cada cuenta conectada dentro de ese proyecto. El
plugin, por tanto, enruta a cada persona que llama hacia su propia
identidad:

- **Los miembros** (user/admin/kid) pueden guardar su **clave de API
  personal** (su propio proyecto de Composio) en la página del plugin —
  las llamadas a tools usan entonces su clave y sus propias cuentas
  conectadas bajo el usuario de Composio `holai-<userId>`, así que el
  gmail/drive de nadie es accesible a través de otra persona.
- **La clave de la casa** (env `COMPOSIO_API_KEY`) es el fallback para
  los miembros sin clave personal. Es opcional, y el admin puede
  desactivar el fallback (policy `deny`), de modo que un miembro sin
  clave propia no tiene acceso a ningún tool de Composio.
- **Los invitados** nunca tocan identidades de miembros ni de la casa.
  Solo ejecutan lo que permite la **identidad de invitado** aparte: su
  propia clave de API (proyecto propio), cuentas curadas por el admin
  bajo el usuario de Composio `composio-guest`, y una **allowlist de
  slugs** que los invitados pueden ejecutar. Configuración típica: una
  cuenta de Google dedicada y con los mínimos privilegios a la que se
  comparte exactamente UN documento (el doc de feedback) — el uso
  compartido de Google es lo que lo restringe a ese doc; Composio
  conecta cuentas enteras, no documentos sueltos — y una allowlist con
  solo el tool de añadido al documento.

La identidad por persona que llama es posible porque el core pasa el
usuario invocador al ctx del tool (`ctx.user`, ver
[plugins-api.md](../plugins-api.md)).

## Cómo funciona

- El plugin es una cáscara fina alrededor del SDK oficial
  [`@composio/core`](https://www.npmjs.com/package/@composio/core)
  (dependencia del paquete npm; declarada en el `package.json` del
  plugin, instalada al instalar el plugin).
- El SDK es solo ESM y necesita node ≥ 22 — la imagen del core entrega
  node 22 en consecuencia. Se carga de forma perezosa (`import()`), se
  calienta una vez al arrancar (`warmup()`), así que la primera
  petición de voz no paga el import.
- `COMPOSIO_BASE_URL` (almacén de env / process env) apunta el SDK a
  otro backend — lo usan la prueba offline y los setups autohospedados.
- Las claves viven en la db central (`ctx.sqlStore`) — un sufijo de
  clave en vista enmascarada, nunca el de otra persona; cada operación
  con cuentas conectadas es propiedad del que llama (un miembro solo
  puede eliminar cuentas visibles en su propia identidad).

## Configuración

1. **Instala el plugin** (marketplace o pantalla Plugins; la carpeta
   local `server/plugins/composio/` es la fuente de verdad).
2. **Clave de la casa (opcional)**: crea una cuenta de Composio → copia
   la clave de API (composio.dev → Settings → API Keys) → dashboard →
   Settings → Env variables → `COMPOSIO_API_KEY = <key>`. Es solo el
   fallback para los miembros; los invitados nunca la usan.
3. **Miembros**: cada persona crea su propio proyecto (gratuito) de
   Composio, copia la clave de API y la guarda en el panel **Tu clave
   de Composio** de la página del plugin, y luego conecta sus toolkits
   para `holai-<userId>`.
4. **Feedback de invitados**: crea un segundo proyecto para la
   identidad de invitado → guarda su clave + allowlist en el panel de
   administración **Identidades**; en Google comparte el único doc de
   feedback con una cuenta de Google dedicada y conecta esa cuenta
   para la identidad de invitado.
5. Sin clave para el que llama todo degrada a pistas accionables en
   lugar de fallar.

## Página de administración (`#/pui/composio`)

- **Tu clave de Composio** — la clave del miembro conectado
  (guardar/eliminar) más una línea de "acting as" que muestra a qué
  identidad resuelven las llamadas a tools (clave propia / clave de la
  casa / identidad de invitado) con la clave enmascarada.
- **Identidades (admin)** — estado de la clave de la casa + policy de
  fallback (`allow`/`deny`), filas de miembros añadidas como pares
  user id + clave, y la identidad de invitado (la clave se conserva si
  el campo se deja vacío, allowlist como slugs separados por comas).
- **Toolkits conectados** — cuentas de la identidad de QUIEN VE con su
  estado de Composio (las conexiones `ACTIVE` son las que los tools
  ejecutan).
- **Toolkits disponibles** — los toolkits de Composio más usados
  (ordenados por uso) como chips clicables con una caja de filtro; la
  misma lista alimenta el autocompletado del campo de conexión. Otros
  slugs siguen funcionando.
- **Conectar un toolkit** — crea un enlace de auth de Composio para la
  identidad de quien ve (admin para la vista casa/invitado; un miembro
  conecta el suyo) y hace polling hasta que la cuenta aparece. Los
  invitados no pueden conectarse por sí mismos — el admin cura las
  cuentas de invitados.

## El tool `composio`

`POST /api/v1/tools/composio` — cada acción primero resuelve la
identidad del QUE LLAMA (`ctx.user`); las llamadas van contra la clave
y el usuario de Composio de esa identidad:

| action | args | qué hace |
|---|---|---|
| `kits` | — | toolkits conectados de la identidad del que llama con su estado — primero llama cuando no sabes qué hay disponible |
| `find` | `search`, opcional `toolkit`, `limit` (1–20, por defecto 6) | busca los tools de los toolkits conectados y devuelve slug, nombre, descripción y el esquema de parámetros (claves requeridos/opcionales); los invitados solo ven slugs de la allowlist |
| `run` | `tool` (slug de `find`), `args` (seguir el esquema) | ejecuta el tool por el camino de ejecución directa del SDK (versionado `latest` estilo session); para invitados el slug debe estar en el allowlist de invitados |

Flujo típico del agente: `find {search:"send email"}` → elegir
`GMAIL_SEND_EMAIL` → `run {tool:"GMAIL_SEND_EMAIL", args:{...}}`. El
resultado de `run` se cita del propio payload de `data` de Composio; los
fallos exponen el texto de error de Composio (recortado a 400 caracteres).

## Rutas (backend de la página del plugin)

| Método/Ruta | Rol | Qué |
|---|---|---|
| `GET /api/v1/plugins/composio/status` | user | la identidad resuelta del que llama (fuente, clave enmascarada, policy, allowlist) |
| `GET /api/v1/plugins/composio/my-key` | user | estado de la identidad de miembro propia |
| `PUT /api/v1/plugins/composio/my-key` | user | guardar/eliminar la clave de API propia (`{apiKey}`) |
| `DELETE /api/v1/plugins/composio/my-key` | user | eliminar la clave propia |
| `GET /api/v1/plugins/composio/identities` | admin | estado de la casa, policy, filas de miembros, fila de invitado (todas las claves enmascaradas) |
| `PUT /api/v1/plugins/composio/identities` | admin | fila de miembro `{userId, apiKey}`, fila de invitado `{guest:true, apiKey, allow}`, o cambio de `{policy}` |
| `DELETE /api/v1/plugins/composio/identities` | admin | eliminar una fila de miembro (`userId=`) o la identidad de invitado (`guest=1`) |
| `GET /api/v1/plugins/composio/accounts` | guest | cuentas conectadas de la identidad de QUIEN VE (toolkit, estado, creada) |
| `GET /api/v1/plugins/composio/kits` | guest | toolkits disponibles — ordenados por uso de Composio, con la marca "ya conectado" |
| `POST /api/v1/plugins/composio/connect` | user | `{toolkit}` → enlace de auth de Composio para la identidad de quien ve (invitados rechazados) |
| `DELETE /api/v1/plugins/composio/accounts?id=…` | user | eliminar una cuenta conectada — solo cuando pertenece a la identidad del que llama |

## Pruebas

`server/tests/composio.js` corre completamente offline contra un
**backend de Composio falso** (`node tests/composio.js`) — comprueba
qué clave de API y qué usuario de Composio usan las acciones de cada
persona que llama, la policy de fallback, el allowlist de invitados
(el rechazo no hace ninguna llamada a la nube) y el comportamiento de
`req.user` a nivel de rutas.

## Solución de problemas

- **"This Composio API key is not valid"** — la clave en uso recibió
  una 401 de Composio; comprueba de quién es la clave (la página del
  plugin muestra la clave activa enmascarada).
- **"No Composio identity of yours is set … (the house fallback is
  disabled)"** — el admin puso policy `deny`; añade una clave personal
  o pide al admin que reactive el fallback.
- **Invitados: "Composio guest access is not configured"** — todavía no
  existe la identidad de invitado; un admin la añade en el panel
  Identidades.
- **"Guests may only run allowlisted tools"** — el slug no está en el
  allowlist; el admin lo añade (slugs en mayúsculas, separados por
  comas).
- **Enlaces de auth que nunca se completan**: comprueba que la cuenta
  llegó en el dashboard de Composio; elimina aquí la cuenta caducada y
  conecta de nuevo.
- **`find` no devuelve nada**: el toolkit no está conectado — `kits`
  muestra lo que existe; los esquemas de auth personalizados (toolkits
  sin OAuth) necesitan que su config de auth se cree primero en el
  dashboard de Composio.
- **Time-outs de 10 s en los tools al primer arranque**: el SDK es muy
  grande — el plugin calienta el import al arrancar; un time-out justo
  tras una reconstrucción de imagen/reinicio significaba que el
  calentamiento no había terminado aún, la siguiente llamada es rápida.
