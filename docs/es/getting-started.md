# Primeros pasos

Un solo script instala una instancia completamente funcional en cualquier SO.
Luego sirve además como gestor y doctor (`./setup.sh` / `./setup.ps1`, los
modos están más abajo).

## Instalación rápida

```sh
# Linux / macOS — un único punto de entrada
bash <(curl -fsSL https://raw.githubusercontent.com/holai-org/holai/main/setup.sh)
# — o tras clonar: ./setup.sh
```

```powershell
# Windows
iwr https://raw.githubusercontent.com/holai-org/holai/main/setup.ps1 -OutFile setup.ps1; ./setup.ps1
```

El script pregunta por:

1. **Fuente** — clona el repositorio de holai en el directorio elegido cuando
   se ejecuta de forma independiente (git; si no hay git, recurre a un
   zipball de GitHub).
2. **Docker** — comprueba el motor; si falta, ofrece instalarlo desde el
   propio script (Linux: gestor de paquetes de la distro o get.docker.com;
   macOS/Windows: Docker Desktop vía brew/winget o página de descarga, y
   después espera).
3. **Modelos de voz** — qué voces de Piper tener en la instancia (selección
   múltiple a partir de una lista de preajustes numerados; inglés por
   defecto) → `PIPER_VOICES` en `.env`.
4. **Reconocimiento de voz** — el tamaño del modelo faster-whisper (de tiny a
   medium) → `WHISPER_MODEL`.
5. **Plugins preconstruidos** — todos desactivados por defecto; el script
   lista lo que se puede instalar en un orden fijo (1 esphome, 2
   google_docs, 3 cameras) y activa los elegidos (selección por secuencia
   como `1 2`).
6. **Compilación de ESPHome** — se pregunta solo si se eligió esphome; el
   servicio de compilación local (~+2 GB, perfil `flash` de compose) es la
   opción recomendada — compila las configs YAML del plugin para el flasheo
   directo desde el navegador. Sin él, web.esphome.io solo puede flashear
   archivos .bin listos (no compila el YAML). Si se selecciona cameras, se
   ofrece el perfil `cameras` de la misma manera.
7. **Contraseña de administración** — generar una fuerte (por defecto),
   conservar `admin/admin` o escribir una.

Después escribe `.env` (`JWT_SECRET` aleatorio, `PORT`, `PIPER_VOICES`,
`WHISPER_MODEL`), ejecuta `docker compose up -d --build` (+ los perfiles
elegidos), espera a que el core responda, aplica la selección de plugins y la
contraseña, y finalmente imprime —y abre— la URI de administración
`http://localhost:<port>/admin`.

## Modelos de voz

Las voces elegidas se descargan automáticamente en el primer arranque del
contenedor de TTS (persistentes en `ai-models/piper/`). Voces adicionales se
descargan a mano desde <https://huggingface.co/rhasspy/piper-voices> — para
una voz pon AMBOS archivos, `<voice>.onnx` y `<voice>.onnx.json`, en
`ai-models/piper/`. El nombre del archivo sin la extensión `.onnx` es una
entrada de `PIPER_VOICES` en `.env` (separadas por comas si hay varias; la
primera es la voz por defecto de la instancia).

## Modos del instalador

El script decide por sí mismo qué hacer (o acepta el modo como argumento:
`setup | manage | doctor`).

- **No instalado** → `setup` (el cuestionario anterior). Después el resumen
  apunta al mismo script para gestión y comprobación de salud.
- **Instancia detectada** (un `.env` del repo o un contenedor core en
  ejecución) → menú: `manage` o `doctor`.
  - `manage` — por ahora una sola función: descargar un modelo de voz nuevo.
    Las voces elegidas se añaden a `PIPER_VOICES` en `.env`, se recrea el
    contenedor de TTS (descarga las voces que falten al arrancar) y el
    script espera a que aparezca cada archivo en `ai-models/piper/`. Añadir
    modelos a mano (archivos de huggingface → el mismo directorio) sigue
    siendo posible en todo momento.
  - `doctor` — tabla PASS/WARN/FAIL: motor de docker, fuentes presentes,
    coherencia de `.env` (`JWT_SECRET` lejos del valor por defecto de
    compose, `PIPER_VOICES` / `WHISPER_MODEL` definidos), presencia de los
    archivos de cada voz en `ai-models/piper/`, contenedores
    core/stt/tts en ejecución, perfiles opcionales esphome/cameras-worker y
    la respuesta HTTP del core. Sale con código distinto de cero si hay
    FAIL, para que CI/supervisores pueden engancharse a él.

## Autoajuste por hardware (GPU / edge NPU / tamaño de modelo)

El instalador detecta la máquina durante `setup` y ajusta la pila de voz:

- **Detección de GPU** — si `nvidia-smi` está presente (Windows/Linux) se
  usa la imagen CUDA de Speaches (`STT_IMAGE=…:latest-cuda` en `.env`) y se
  adjunta el override opcional `docker-compose.gpu.yml` (reservas de GPU
  para stt, ollama, cameras-worker) mediante `COMPOSE_FILE=…` en `.env`.
  Docker Desktop expone el runtime `nvidia` de serie; en Linux hace falta
  el NVIDIA Container Toolkit. El TTS de Piper se queda en CPU — es de
  tamaño audio-dsp, la GPU no aportaría nada.
- **Modelo Whisper según hardware** (el instalador muestra una sugerencia +
  valor por defecto): VRAM de GPU ≥ 10 GB → `large-v3`; VRAM de GPU ≥ 4 GB →
  `medium`; CPU con ≥ 8 GB de RAM → `small`; ≥ 4 GB de RAM → `base`; si no
  → `tiny`. El idioma de respuesta no se ve afectado (ver
  [agent-and-language.md](agent-and-language.md) — medium y superiores
  conservan la precisión multilingüe).
- **Dispositivos edge** — una Google Coral USB TPU opcional (YOLO de
  cameras) se detecta por id USB en Linux y se ofrece como pista
  (`CAMERAS_MODEL=…_edgetpu.tflite` + el bloque `devices:` en el servicio
  camera de compose); el usuario la instala explícitamente. El archivo GPU
  nunca activa los dispositivos edge por sí mismo.
- **doctor** verifica el emparejamiento: una imagen STT `cuda` sin el
  runtime docker `nvidia` es un WARN con una corrección de una sola línea
  (volver a poner `STT_IMAGE` en `latest-cpu`).
- Reejecutar el instalador sobre la misma instancia solo cambia estos
  ajustes cuando el modo lo indica explícitamente (repair puede proponer
  corregir una discrepancia; las preguntas de setup nunca reescriben en
  silencio los valores elegidos).

Verificación de una instalación en marcha: abre `http://localhost:8080/admin`
(por defecto `admin`/`admin` — ¡cámbiala!) y revisa las tarjetas de salud de
la pantalla Overview. Ver también [dashboard.md](dashboard.md).

## Notas del primer arranque

- Docker descarga las imágenes base y construye el core (unos minutos).
- La primera **petición de voz** desencadena una descarga única del modelo
  STT (~500 MB en un volumen de Docker) — la primera transcripción es lenta,
  las siguientes rápidas.
- Las voces se descargan en `./ai-models/piper/` (persistido en el host).
- Cambia la contraseña de administración de inmediato (pantalla Users) y
  pon un `JWT_SECRET` real — los valores por defecto existen solo para un
  primer vistazo rápido.

## Configuración (`.env` junto a `docker-compose.yml`)

```dotenv
JWT_SECRET=long-random-string-of-your-choosing   # default: dev value — CHANGE FOR REAL USE
PIPER_VOICES=en_US-lessac-medium de_DE-thorsten-medium   # space-separated; first = default
```

También existe una variante dev predefinida: `docker compose --env-file .env.dev
up -d --build`.

Variables de entorno útiles, ajustables además mediante mapeos de
`docker-compose.yml`:

| Variable | Significado / valor por defecto |
|---|---|
| `STT_URL` / `TTS_URL` / `TTS_TTS_PATH` | dónde encuentra el core los contenedores de voz |
| `STT_MODEL` | id del modelo faster-whisper (`Systran/faster-whisper-small`) |
| `STT_DETECT_LANGUAGE` | `false` desactiva la autodetección de idioma por grabación |
| `NPM_REGISTRY` | espejo del registro npm para el marketplace |
| `TOOL_TIMEOUT_MS` | timeout de ejecución de los tools |
| `JWT_TTL` | vida del token de sesion del dashboard/app (`7d` por defecto en compose, `12h` sin docker) |
| `ESPHOME_CMD` | comando de un CLI esphome local (o arranca el perfil `flash` — [plugins/esphome.md](plugins/esphome.md)) |
| `HOLAI_LAN_URL` | dirección LAN de este host (el instalador la detecta, p. ej. `http://192.168.1.218:8080`) — a ella envían los dispositivos sus lecturas |

## ¿Dónde están mis datos?

| Ruta / volumen | Contenido |
|---|---|
| Volumen Docker `core-data` (`/app/data`) | audio de respuestas, directorios de datos por plugin |
| SQLite `holai.db` (directorio de datos / `DB_PATH`) | usuarios, ajustes, variables de entorno, activación/bloqueo de plugins, registro de auditoría, identidad del hogar |
| `./server/plugins/` (bind del host) | plugins instalados + de marketplace, `.versions/` |
| `./ai-models/piper/` (host) | modelos de voz de Piper (ver `PIPER_VOICES`) |
| Volumen Docker `stt-cache` | modelo whisper descargado |

Copia de seguridad de `core-data` + `./server/plugins/` y podrás mover la
instalación a cualquier lugar. El modelo de estado se describe en
[architecture.md](architecture.md).
