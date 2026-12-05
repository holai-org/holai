# Despliegue

## Pila base

El despliegue vive en `docker-compose.yml` en la raíz del repo (un archivo,
tres servicios más perfiles opcionales) — `docker compose up -d --build`
instala toda la pila en cualquier SO. Solo el core se publica en el puerto
del host (8080); STT y TTS son internos de la red de compose.

```yaml
services:
  core:  # build: ./server (Node.js + dashboard integrado) — puerto host 8080
         # environment: STT_URL=http://stt:8000, TTS_URL=http://tts:5000, TTS_TTS_PATH=/synthesize
  stt:   # image: ghcr.io/speaches-ai/speaches:latest-cpu (ASR faster-whisper, :8000)
         # volume: named volume para la caché de modelos de HuggingFace (descargado en el primer uso)
  tts:   # build: ./tts (servidor web python piper-tts[http], :5000)
         # POST /synthesize {text, voice}; voces descargadas en ./ai-models/piper vía PIPER_VOICES
  ollama: # opcional (perfil llm) LLM local para el Agent
```

La imagen del core construye la SPA del panel de administración durante el
`docker build` (`server/Dockerfile`) y la sirve en `/admin`. La identidad del
hogar, los ajustes y los datos de auditoría persisten en un named volume
(`DB_PATH=/app/data/holai.db`); los plugins se quedan en un bind mount
(`./server/plugins`).

El contenedor de TTS es el moderno servidor HTTP de piper (piper1-gpl):
`POST /synthesize` con `{"text": "...", "voice": "..."}` devuelve un WAV — el
core mapea un idioma STT detectado a un nombre de voz de
`/api/v1/settings/speech` (`ttsVoices`).

Si la red del despliegue solo llega a internet mediante un proxy (algunos
plugins llaman a APIs públicas, p. ej. los servicios de tiempo/festivos
de orbit), añade al entorno del servicio `core` `NODE_USE_ENV_PROXY=1` y
`HTTPS_PROXY=http://<host>:<port>` — el `fetch` de Node respetará
entonces el proxy.

## Perfiles opcionales

| Perfil | Qué arranca |
|---|---|
| `llm` | el contenedor LLM `ollama` local para el Agent |
| `flash` | el servicio ligero de compilación de ESPHome (~+2 GB; ver [plugins/esphome.md](plugins/esphome.md)) |
| `cameras` | el contenedor de detección de cámaras (ver [plugins/cameras.md](plugins/cameras.md)) |

Las reservas de GPU se adjuntan mediante el instalador a través del
hermano `docker-compose.gpu.yml` (ver [getting-started.md](getting-started.md)).

## Autodescubrimiento de compose de los plugins

Los plugins pueden traer su propio `docker-compose.yml` junto a `index.js`
(servicios sidecar). El instalador fusiona esos archivos en la pila
principal: `COMPOSE_FILE=docker-compose.yml[:…]:server/plugins/<name>/docker-compose.yml`
en `.env` — así los servicios se unen a la red de holai y el core los
alcanza por nombre de servicio con HTTP simple, y NINGÚN plugin necesita
nunca el socket de docker ni un `require()` de SDKs de docker. El doctor
avisa cuando un plugin instalado trae un archivo compose que aún no está
fusionado, e imprime la línea exacta que hay que añadir.

Reglas para los archivos compose de los plugins:

- los nombres de los servicios sidecar no deben chocar con los nombres de
  los servicios del core (el plugin ollama trae `ollama-local` porque el
  perfil opcional `llm` define `ollama`);
- un `docker-compose.gpu.yml` hermano opcional se añade a la cadena cuando
  se aceptó el modo GPU;
- las redes/volúmenes tienen alcance de proyecto — un archivo compose de
  plugin añade solo su servicio, su volumen y nada más.

Ejemplo de referencia: [plugins/ollama.md](plugins/ollama.md).

## Contenedores backend que gestiona el core (opt-in)

Algunos plugins son solo front-ends de un contenedor que hace el trabajo
pesado; el core/plugin no puede ejecutar (`docker build`) la construcción
por sí mismo, así que el perfil debe arrancarlo una vez el admin:

- **cameras-worker** — `docker compose --profile cameras up -d --build`.
  Detalles de almacenamiento/UI del plugin: [plugins/cameras.md](plugins/cameras.md).
- **esphome flash** — `docker compose --profile flash up -d`.
  Detalles: [plugins/esphome.md](plugins/esphome.md).

Los cambios dentro de `server/src/…` se hornean en la imagen del core →
ejecuta `docker compose up -d --build core`. Los cambios de los plugins van
montados por bind — un `docker restart <container>` simple basta. El worker
de cameras contiene su propia copia de `app.py` → reconstrúyelo tras editar.

## Actualizaciones de software y reversión

Las nuevas versiones del core se publican en GitHub (`holai-org/holai`):
un tag `vX.Y.Z` por release; todo prerelease (`vX.Y.Z-rc.N`, con la marca
"pre-release" de GitHub) cuenta como **inestable**. Un release lleva
imágenes Docker preconstruidas: `ghcr.io/holai-org/holai/core:<tag>` — en
la máquina del usuario no se compila nada. Los plugins se actualizan por
su cuenta vía el marketplace npm con su propia puesta en escena y
reversión ([marketplace.md](marketplace.md)).

El dashboard tiene una página **Actualizaciones de software** (admin):

- **Buscar** — el core consulta el feed de releases de GitHub (cada 6 h en
  segundo plano, a demanda con el botón) y se compara con su propia
  versión. El **canal** decide qué cuenta: `stable` solo ve releases
  reales, `unstable` también prereleases.
- **Actualizar ahora** — pide confirmación (el core se reinicia). Al
  confirmar, el core toma una **instantánea de la base de datos**, deja
  un fichero de petición plano en `server/data/updates/` — y ahí termina
  su trabajo: el contenedor no puede reemplazarse a sí mismo.
- El **actualizador del host** (`updater/holai-updater.sh`, se inicia una
  vez con `./updater/holai-updater.sh install-service` o en primer plano)
  recoge la petición:
  bash + docker CLI — funciona en Linux/RPi/macOS/Git-Bash-Windows; necesita
  Compose, y si falta retrocede al binario independiente `docker-compose`.
  `install-service` registra un servicio systemd de usuario en Linux/RPi; en
  macOS/Windows imprime la receta launchd / Programador de tareas en vez de
  instalar (o ejecútalo en una terminal cuando haga falta). descarga la imagen del release, etiqueta la imagen
  en marcha como `holai-core:rollback`, recrea el contenedor del core y
  espera la comprobación de salud HTTP. El progreso en vivo (copia de la base → pull
  → swap → health) se ve en la misma página del dashboard.
- **Fallo seguro**: si la nueva versión nunca responde, el actualizador
  restaura por sí mismo la imagen anterior + la instantánea de la base de
  datos y comunica el fallo. **Revertir** también es un clic (o
  `./updater/holai-updater.sh once` tras la petición por la API) — vuelve
  a la versión anterior y a la instantánea de la base previa a la
  actualización; los cambios hechos desde la actualización se pierden
  (ese es el precio honesto).
- **Actualización desde la consola** — el actualizador prepara la petición él mismo: `./updater/holai-updater.sh update v0.1.1` (o `update latest`) toma la copia de la base de datos, descarga la imagen de esa versión y sustituye el contenedor con el mismo fail-safe; `rollback` sin argumentos vuelve a la versión de la copia más reciente. Funciona desde cualquier consola: `bash <(curl -fsSL https://raw.githubusercontent.com/holai-org/holai/main/updater/holai-updater.sh) update v0.1.1` — el actualizador encuentra por sí mismo la carpeta de instalación (a partir de los contenedores en marcha); `HOLOAI_DIR=<carpeta>` solo hace falta si no lo consigue, p. ej. con varias instalaciones en una máquina. El gemelo de Windows en PowerShell (`updater/holai-updater.ps1`) acepta los mismos argumentos.
Modo manual (sin actualizador del host, o instalaciones bare-metal): el
dashboard no tiene botón de actualización y apunta a esta documentación.
Los comandos de consola: `docker compose pull core && docker compose up
-d core` (instalación en Docker) o `git fetch --tags && git checkout
vX.Y.Z && cd server && npm install && npm start` (bare-metal). El feed de releases es
configurable (`HOLO_REPO` env / un campo `repo` en el endpoint del canal)
para forks.

## Alternativa bare-metal

Un proceso Node (`cd server && npm install && npm start`) funciona sin
Docker; las URLs de STT/TTS pasan a ser overrides de variables de entorno
simples. El plugin ollama arranca su archivo compose a través del CLI de
docker en este modo. Modo dev del dashboard:

```bash
cd server && npm install && npm start             # core on :8080
cd server/dashboard && npm install && npm run dev # dashboard on :5173 (proxies /api)
```

## Parar / restablecer

```bash
docker compose down        # stop (data volumes are kept)
docker compose down -v     # stop and delete ALL data (models, users, db)
```
