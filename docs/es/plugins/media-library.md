# Biblioteca de música (Music Assistant)

El plugin `media_library` conecta holai a un servidor
[Music Assistant](https://music-assistant.io) en marcha: la biblioteca de
música del hogar (archivos locales, Spotify, YouTube Music, radio — lo que
MA tenga como fuentes) se vuelve reproducible desde el dashboard de holai
y por voz («pon algo de jazz en la cocina»). Un comando de voz desde un
altavoz con nombre suena en el reproductor de ESE altavoz por defecto —
nombra otra habitación para reproducir en otro sitio. La integración habla la **API
JSON nativa** de MA (`POST http://<ma-host>:8095/api`) — la misma que usa
la integración de Home Assistant, aquí en Node puro — así que no hay que
configurar nada de MCP del lado de Music Assistant.

| | |
|---|---|
| Tool | `media_library` (rol user) |
| Dashboard | Reproductores con controles de transporte, sonando ahora, búsqueda en la biblioteca, reproducido recientemente, enlace al dashboard de MA |
| Ajustes | URL de MA, token de larga vida (solo escritura), reproductor por defecto |
| Estado | filas de la db `plugin-media-library-config` / `-default-player` — ningún archivo en disco |
| Servicio externo | Servidor Music Assistant (Docker `ghcr.io/music-assistant/server`, puerto web/API **8095**) — se degrada con elegancia cuando falta |

## Configuración de una sola vez

1. **Arranca el servidor Music Assistant** (una vez, tras habilitar el
   plugin): el plugin trae un sidecar de compose opcional
   (`server/plugins/media_library/docker-compose.yml`). El instalador lo
   hace el merge en el stack principal (`COMPOSE_FILE` en `.env` —
   autodescubrimiento del compose de plugins), pero lleva un **perfil**
   de compose, así que un `docker compose up -d` a secas NO lo instalará.
   Arráncalo solo cuando el plugin media_library esté habilitado:

   ```
   docker compose --profile media-assistant up -d music-assistant
   ```

   Lo arranca en `http://localhost:8095` (dashboard web + API) con sus
   datos en `server/data/music-assistant/`. MA quiere **host networking**
   para el descubrimiento de reproductores (mDNS/uPnP) — en Docker
   Desktop activa «Host networking» en sus ajustes; sin él, los
   reproductores software siguen funcionando, pero el descubrimiento
   AirPlay/Chromecast/Sonos no. Igual de bien puedes ejecutar MA en
   cualquier otro sitio — al plugin solo le hace
   falta la URL.

2. **Crea un token de larga vida** en Music Assistant: Settings → Profile →
   Long-lived access tokens → crear, copiar.

3. **Configura el plugin** (dashboard → Media Library → Ajustes): la URL
   de MA (por defecto `http://host.docker.internal:8095` dentro del
   contenedor, `http://127.0.0.1:8095` en bare metal) y el token. El token
   es solo escritura — el campo se queda vacío, guardar un campo en blanco
   conserva el almacenado. Elige el **reproductor por defecto** al que
   deben ir los comandos de voz.

## Página del dashboard

- **Línea de estado** — punto de alcanzabilidad, la dirección del servidor
  de MA y un botón **Abrir Music Assistant** que abre el propio dashboard
  web de MA (atajo de integración al máximo; la gestión de la biblioteca,
  los proveedores y los ajustes de MA viven ahí).
- **Reproductores** — una fila por reproductor de MA: nombre, punto de
  estado, qué está sonando (título · artista, artwork), botones de
  transporte (play/pause, anterior, siguiente, stop) y un deslizador de
  volumen. Los reproductores agrupados muestran su nombre de grupo.
- **Búsqueda** — una sola entrada busca en toda la biblioteca (canciones,
  álbumes, artistas, playlists, radio); cada resultado tiene un botón de
  reproducción que lo lanza en el reproductor elegido.
- **Reproducido recientemente** — los últimos elementos que recuerda MA,
  un toque para reproducir de nuevo.

## Voz / agente

El tool `media_library` está expuesto al agente (rol user), de modo que
frases como estas funcionan en cada idioma que habla holai:

| di | el agente hace |
|---|---|
| «pon <lo que sea>» / «pon algo de jazz en la cocina» | `play` — busca en la biblioteca y reproduce la mejor coincidencia en el reproductor por defecto (o nombrado) |
| «pausa la música» / «continúa» / «para» | `pause` / `resume` / `stop` |
| «siguiente canción» / «anterior» | `next` / `previous` |
| «sube el volumen a 30» / «más alto» / «más bajo» | `volume` (level / up / down) |
| «¿qué está sonando?» | `now` — la canción y el reproductor actuales |
| «¿qué altavoces hay?» | `players` — lista con estados |
| «encuentra <canción>» | `search` — lista las coincidencias y luego «pon la segunda» |

Acciones: `play`, `pause`, `resume`, `play_pause`, `stop`, `next`,
`previous`, `volume`, `players`, `now`, `search`, `recent`, `status`.

## Comandos de API utilizados

Todas las llamadas son `POST <ma-url>/api` con `{message_id, command,
args}` y `Authorization: Bearer <token>` (catálogo completo de comandos:
`http://<ma-host>:8095/api-docs`):

| comando | usado para |
|---|---|
| `players/all` | lista de reproductores + estados (dashboard, tool) |
| `players/cmd/play_pause` · `pause` · `resume` · `stop` · `next` · `previous` | transporte |
| `players/cmd/volume_set` · `volume_up` · `volume_down` | volumen (0–100) |
| `player_queues/play_media` | arrancar medios (uri de la búsqueda) en una cola |
| `player_queues/all` · `player_queues/items` | sonando ahora / contenido de la cola |
| `music/search` | búsqueda en la biblioteca (`search_query`, `media_types`, `limit`) |
| `music/recently_played_items` | reproducido recientemente |

El artwork se proxifica por la ruta del plugin (`GET
…/artwork?u=…&token=…`) porque las etiquetas `<img>` no pueden mandar la
cabecera Authorization.

## Notas

- Cuando MA no está alcanzable, la línea de estado muestra un punto fuera
  de línea con una pista, y el tool responde con un mensaje accionable —
  la voz sigue funcionando para todo lo demás.
- La db de holai solo guarda las filas de configuración de arriba; el
  estado propio de MA (biblioteca, reproductores, colas) vive por completo
  en la carpeta de datos del servidor de MA.
- MA tiene que ser alcanzable desde el contenedor del core — dentro de la
  red compose usa `host.docker.internal:8095` (Docker Desktop) o el nombre
  del contenedor de MA / la IP del host de tu instalación.
