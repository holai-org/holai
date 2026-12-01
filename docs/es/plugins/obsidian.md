# obsidian — la base de conocimiento del hogar («segundo cerebro»)

Un plugin preconstruido que convierte una **bodega de
[Obsidian](https://obsidian.md/)** en la memoria a largo plazo de la IA:
hechos, recetas, garantías, rutinas, ideas — notas markdown simples que el
agente puede buscar, leer, ampliar y podar. La familia trabaja con ella en
la **aplicación real de Obsidian**; el agente trabaja con ella a través del
**obsidian-mcp-server**, y todo queda versionado con git y transportado por
cada zip de copia.

## Dónde vive la bodega

Todos los archivos md viven dentro de la carpeta de datos del plugin:

```text
<data>/plugin-data/obsidian/vault/     # ← the Obsidian vault
```

- Los cambios del agente aterrizan ahí; cada cambio en la bodega se
  commita a un repositorio git local dentro de la bodega (`isomorphic-git`,
  mensajes como `agent: Remembered.md (append)` /
  `vault sync (file changes)`).
- La bodega es la piel que Obsidian abre directamente — sin import/export,
  sin servicio de sincronización: Obsidian edita los mismos archivos que
  escribe el agente.
- El manifest declara `backup.include: ["vault"]`, así que el zip de
  formato 3 del plugin backup empaqueta cada archivo md
  ([plugins/backup.md](backup.md)). `.git` y node_modules nunca se
  empaquetan — la historia es una conveniencia de sincronización local, el
  zip es la capa de recuperación ante desastres.

## Cómo se conecta el lado de la IA (tres transportes)

El trabajo pesado lo hace `obsidian-mcp-server` — el plugin nunca
reimplementa la lógica de la bodega, le habla el protocolo MCP:

| transporte | cómo | cuándo |
|---|---|---|
| `sidecar` (HTTP) | el plugin trae su propio `docker-compose.yml` que ejecuta la imagen preconstruida `ghcr.io/cyanheads/obsidian-mcp-server` (servicio `obsidian-mcp`, puerto 3010); el core llama a `http://obsidian-mcp:3010/mcp` | Despliegue Docker (recomendado — la imagen del core va con Node 20, la imagen del servidor MCP corre en su propio runtime) |
| `spawn` (stdio) | el plugin arranca el obsidian-mcp-server vendido como proceso hijo MCP (necesita Node ≥ 24 en ese HOST — un host bare-metal `npm start` suele cumplir; el contenedor Docker del core no) | bare metal |
| `off` / fallback | nada de MCP — el agente lee y escribe los archivos markdown directamente | disponible siempre como modo degradado |

Mecánica:

- obsidian-mcp-server habla con tu **app de Obsidian**, que debe tener en
  marcha el plugin de comunidad **"Local REST API with MCP"**.
  La clave API se guarda del lado del plugin (solo escritura en la UI) o
  vía la variable de entorno `OBSIDIAN_API_KEY`.
- **El puente llega a la app por su puerto HTTPS (27124)** — está siempre
  activo, no hay que habilitar nada más; el certificado autofirmado se
  acepta porque la comprobación de certificado está desactivada por
  defecto (`OBSIDIAN_VERIFY_SSL=false`, tanto para el sidecar como para
  el servidor arrancado).
- **Nota de loopback**: desde dentro del core Docker, `127.0.0.1` es el
  propio contenedor, así que en el despliegue Docker el plugin pone por
  defecto la URL REST en `https://host.docker.internal:27124` (bare-metal
  mantiene `https://127.0.0.1:27124`). Lo mismo aplica al `OBSIDIAN_BASE_URL`
  del sidecar.
- Cuando la app de Obsidian está cerrada (o el sidecar está caído), el
  fallback de archivos toma el relevo automáticamente:
  buscar/leer/escribir/añadir/listar/etiquetas siguen funcionando sobre los
  archivos planos. `status` indica qué lado respondió (`via: mcp` vs
  `via: file-fallback`).
- Los endpoints/tools extra del servidor MCP (cirugía de frontmatter,
  gestión de etiquetas, introspección del último archivo) también son
  alcanzables si el servidor MCP los ofrece — la superficie que ve el
  agente sigue siendo el pequeño enum de abajo.

## Instalación (el lado del usuario)

1. Instala/habilita el plugin. La carpeta de la bodega existe de inmediato
   (un `Welcome.md` explica estos mismos pasos).
2. **Crea el vínculo del espacio de trabajo**: instala Obsidian en tu
   ordenador, ábrelo, → *File → Open folder as vault* → elige la carpeta de
   la bodega (del PC) que se muestra en la página del plugin: en el despliegue
   Docker el compose ya monta la bodega en el host como
   `<repo>/server/data/plugin-data/obsidian/vault`; un servidor bare-metal
   sirve esa misma ruta de forma nativa.
3. En Obsidian: *Settings → Community plugins → enable community plugins →
   install "Local REST API with MCP" → enable it*, crea una API key en sus
   ajustes (el puerto HTTPS 27124 está siempre activo — no hay nada más
   que habilitar).
4. Pega la misma clave en la página del plugin (sección del puente) o pon
   `OBSIDIAN_API_KEY` en *Dashboard → Settings → Env variables*. Elige el
   transporte y pulsa **Probar conexión**.

El bind-mount Docker viene de serie en `docker-compose.yml` (una línea en
el servicio `core`, como el volumen de medios de las cámaras) — sin
edición manual:

```yaml
services:
  core:
    volumes:
      - ./server/data/plugin-data/obsidian/vault:/app/data/plugin-data/obsidian/vault
```

## Página de administración (`#/pui/obsidian`)

- Estado: número de notas, tamaño de la bodega, la carpeta del PC que se
  abre en Obsidian y la ruta de la bodega del lado del servidor, estado del
  puente (alcanzable / no alcanzable / solo file-fallback).
- Ajustes del puente: transporte (`sidecar` / `spawn` / `off`), MCP URL,
  Local REST API with MCP URL (modo spawn), clave API (solo escritura), auto-commit
  on/off, botón **Probar conexión**.
- Git: estado de sincronización, **Commit now** (caja de mensaje), lista de
  historial (hash, hora, autor, mensaje).

## Acciones del tool (`POST /api/v1/tools/obsidian`)

| acción | args | qué |
|---|---|---|
| `search` | `query`, `limit` | encontrar notas que coincidan (fragmentos; punto de entrada principal del agente) |
| `read` | `path` | el markdown de una nota |
| `write` | `path`, `content` | crear o reemplazar por completo una nota |
| `append` | `path`, `content`, `heading?` | añadir texto al final (o bajo un encabezado); nota inexistente → se crea |
| `list` | `path?` | notas y carpetas bajo una ruta |
| `tags` | `limit` | etiquetas de la bodega por uso |
| `delete` | `path`, `confirm=true` | quitar una nota (se niega sin `confirm`) |
| `history` | `limit` | commits de git recientes de la bodega |
| `status` | — | estadísticas de la bodega + qué lado respondió |

La descripción del manifest que ve el agente orienta a la IA del hogar aquí
para «recuerda que …», «qué sabemos de …» — con el fallback local de Ollama
así es como el modelo pequeño gana una memoria a largo plazo en la que se
puede buscar.
La función de [dictado](../api.md) usa la acción `append` del lado del servidor: la transcripción de una grabación de voz larga se añade a una nota (por defecto `Dictation.md`) cuando el usuario dicta a la bodega.

## Resolución de problemas

- **«el puente no está alcanzable»** — la app de Obsidian está cerrada,
  Local REST API with MCP está deshabilitado, la clave difiere o el sidecar no se
  unió a la pila: `curl -k https://<host>:27124/` desde el host del servidor
  muestra si la app responde; `docker compose ps obsidian-mcp`, el sidecar.
  El tool sigue funcionando en modo archivo mientras tanto.
- **`fetch failed` en una URL `127.0.0.1`** — se usó una URL loopback
  desde dentro de un contenedor, donde `127.0.0.1` es el propio
  contenedor. La URL REST debe ser `https://host.docker.internal:27124`
  (el plugin la pone por defecto en el despliegue Docker; bare-metal
  mantiene el loopback).
- **spawn falla** — el host corre Node < 24 (el obsidian-mcp-server vendido
  requiere ≥ 24): usa el transporte sidecar o pon el modo en `off`.
- **Las notas no se ven en Obsidian** — la app de escritorio abrió una
  carpeta DISTINTA como su bodega. La ruta de la bodega debe ser
  exactamente la de la página del plugin.
- **Una restauración borró una nota** — comprueba primero el historial git
  en la página del plugin; el zip de copia restaura toda la bodega tal como
  estaba en la copia, las notas editadas después viven en el historial git
  local.
