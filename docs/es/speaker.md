# Altavoz inteligente — Raspberry Pi + ReSpeaker

`speaker/` — un terminal de voz LAN siempre encendido para el núcleo holai.
Convierte una Raspberry Pi con un ReSpeaker 2-Mic HAT en un altavoz
inteligente: escucha la palabra de activación localmente, graba el comando
hablado, lo envía por el **mismo** pipeline de voz que el cliente Flutter
(`POST /voice`) y reproduce la respuesta hablada. Sin nube y sin cuentas
extra — toda la conversación permanece dentro de la LAN del hogar.

## Cómo funciona

El puente es un único proceso Python con este bucle:

| Estado | LEDs | Qué pasa |
|---|---|---|
| **Reposo** | apagado (tenue) | el flujo del micrófono alimenta el modelo openWakeWord |
| **Activación** | azul | suena la señal de confirmación — una pequeña guarda descarta su cola para que no corte la grabación antes de tiempo — y empieza la grabación |
| **Grabando** | azul | un VAD de energía corta la captura tras el silencio (`silence_ms`) o al llegar a `max_ms`; una pausa justo tras un BROTE corto de habla (cola de la palabra de activación, falso arranque) no la corta — el comando real puede llegar tras una respiración (`max_gap_ms`) |
| **Dictando** | violeta | dictado largo — datos, no un comando: los segmentos wav se suben en segundo plano mientras sigues hablando; la palabra de activación lo termina |
| **Pensando** | ámbar | el wav va a `POST /voice` (campo multipart `audio`, JWT Bearer) |
| **Hablando** | verde | la respuesta se reproduce: el `audioId` se obtiene vía `GET /audio/:id` y suena por la salida de línea del HAT |
| **Ventana de seguimiento** | verde tenue | durante `followup.window_ms` (10 s por defecto) cualquier habla inicia un comando nuevo **sin** la palabra de activación — conversación natural; durante `followup.echo_ms` justo tras una respuesta reproducida se ignoran los arranques de habla — la reverberación de la respuesta no puede iniciar una captura fantasma |
| **Error** | rojo | fallo de red / autenticación / STT-TTS — el estado se apaga tras unos segundos y el bucle vuelve al reposo |

**Volumen por voz.** Los comandos de volumen nunca llegan al núcleo: el
puente los detecta en el transcript y ajusta su propio mezclador ALSA,
confirmando el nuevo nivel vía `/tts` del núcleo. "louder" / "quieter"
mueven ±10 puntos porcentuales desde el
nivel ACTUAL (con tope 100 / 0), "max volume" / "min volume" saltan a los
extremos, y un porcentaje absoluto fija el nivel exacto: "volume 30" — con "to" o sin él; los valores por encima de 100 se
recortan a 100.

**Modo dictado.** Di la palabra de activación y luego "dictado" (añade
"al documento" o "a una nota" para los destinos docs/obsidian): el LED
se vuelve violeta y el altavoz graba MINUTOS u HORAS — esto son datos (un
mensaje de voz / texto de documento), no un comando de IA. La grabación
viaja al núcleo en segmentos wav de ~`dictation.chunk_seconds` que se
suben en segundo plano mientras sigues hablando (el servidor transcribe
cada segmento al momento); no se reproduce nada y el VAD no te corta.
Di la palabra de activación otra vez para TERMINAR el dictado: el último
segmento parcial sale como chunk final, el núcleo entrega la
transcripción — una tarjeta en la conversación con la grabación completa,
un documento de Google ampliado o una nota de Obsidian — y el altavoz
reproduce la confirmación hablada. El núcleo finaliza por sí solo al
límite de 2 horas.


Tanto el comando como la respuesta usan la semántica normal de `POST /voice`:
entra multipart `audio` (wav PCM mono 16 kHz), sale JSON + `audioId`. No hay
código de servidor específico del altavoz — el puente es simplemente otro
cliente de voz, así que todas las funciones del pipeline (comandos de idioma,
comandos dinámicos de proveedor, herramientas, segunda oportunidad) funcionan
desde el altavoz automáticamente.

## Hardware y requisitos del sistema

- Raspberry Pi (Zero 2 W / 3 / 4 / 5 — la Pi Zero 2 W basta; openWakeWord es
  la parte más pesada)
- ReSpeaker 2-Mic HAT (SEEED, códec wm8960) — array de micrófonos **y**
  salida de línea para el audio de respuesta; sus 3 LEDs APA102 integrados
  se usan para el estado
- Altavoces o auriculares conectados al jack de 3,5 mm del HAT
- SPI habilitado en la Pi (`dtparam=spi=on`), con el controlador Seeed wm8960
  instalado (ver [instalación en el HAT](#instalación))
- Un núcleo holai accesible en la LAN (puerto por defecto `:8080`)

## Autenticación

Crea un usuario dedicado para el altavoz en el panel de administración (p.
ej. `speaker`, rol *user* — el altavoz no necesita permisos de admin) y pon
las credenciales en `config.yaml`. El puente inicia sesión con
`POST /auth/login` y reentra de forma transparente ante un 401, así que la
caducidad del token no requiere acción manual.

## Configuración

Copia `speaker/config.example.yaml` a `speaker/config.yaml` y edítalo:

| Clave | Por defecto | Significado |
|---|---|---|
| `core.url` | `http://holai.local:8080` | URL base del núcleo (LAN) |
| `core.username` / `core.password` | — | el usuario dedicado del altavoz |
| `audio.mic_device` | `plughw:CARD=aic3104soundcar,DEV=0` | dispositivo de captura ALSA (ver `arecord -l`; install.sh lo detecta y repara) |
| `audio.play_device` | `default` | dispositivo de reproducción ALSA para respuestas |
| `audio.channels` | `2` | el HAT captura estéreo; los canales se mezclan a mono |
| `audio.sample_rate` | `16000` | 16 kHz fijos (contrato del pipeline) |
| `audio.cue` | `true` | pitido breve de dos tonos tras la palabra de activación para saber que la grabación empezó |
| `audio.debug_dump` | `false` | guardar cada comando en `/tmp/holai-last-command.wav` para inspección de calidad |
| `wake.model` | `hey_jarvis` | modelo openWakeWord — un nombre integrado, una ruta o un nombre simple de un `.onnx`/`.tflite` propio colocado junto a `config.yaml` (un `.tflite` explícito necesita tflite-runtime, no disponible en Python ≥ 3.13) |
| `wake.threshold` | `0.5` | puntuación que dispara la palabra de activación |
| `record.silence_ms` | `900` | silencio final que termina un comando |
| `record.min_ms` | `400` | capturas más cortas se descartan (golpes/clics) |
| `record.max_ms` | `12000` | tope duro de un comando |
| `record.energy_threshold` | `600` | un RMS mayor cuenta como habla (súbelo cerca del televisor) |
| `record.min_level` | `600` | las capturas con RMS medio menor se descartan antes del STT (solo producen alucinaciones) |
| `record.min_speech_ms` | `1000` | habla más corta es una cola de la palabra de activación / falso arranque — el primer silencio después NO corta la captura, el comando puede llegar tras una pausa |
| `record.max_gap_ms` | `2500` | tope de espera tras un brote corto de habla: no siguió nada, así que la captura se descarta (una palabra de activación sola nunca se envía como pregunta) |
| `record.no_speech_ms` | `2500` | tope para una captura sin habla contada en absoluto |
| `followup.window_ms` | `10000` | cuánto tiempo tras una respuesta la siguiente habla se salta la palabra de activación (`0` = off) |
| `followup.energy_threshold` | `800` | umbral (más alto) de inicio de habla dentro de la ventana de seguimiento |
| `followup.echo_ms` | `500` | justo tras una respuesta reproducida la ventana de seguimiento ignora los inicios de habla durante este tiempo (guarda de reverberación) |
| `dictation.chunk_seconds` | `120` | duración del segmento subido durante un dictado largo (ver Modo dictado arriba) |
| `alarms.enabled` | `true` | el vigilante de alarmas consulta al núcleo por eventos peligrosos (reglas de prioridad en el panel) y LEE cada evento ALARM en voz alta en cuanto se publica |
| `alarms.poll_seconds` | `5` | cada cuánto consulta `GET /events/alarms` (un sondeo REST normal — sin websocket abierto) |
| `speaker.name` | *(vacío)* | el nombre de este dispositivo — una alarma/temporizador con destino («temporizador en la cocina») suena SOLO en el altavoz coincidente; vacío — este dispositivo reproduce eventos de difusión (alarmas de peligro + alarmas sin destino). El nombre también es el destino de reproducción por defecto para los comandos de voz («pon jazz», dicho aquí, suena aquí) |
| `leds.enabled` | `true` | indicación de estado APA102 (se desactiva sola si SPI no está disponible) |
| `leds.spi_bus` / `leds.spi_dev` | `0` / `1` | el 2-Mic HAT expone sus LEDs en `/dev/spidev0.1` (0.0 lo usa el códec) |
| `leds.count` / `leds.brightness` | `3` / `31` | número de LEDs (brillo en escala 0–31) |

Todas las claves son opcionales salvo `core.url` + credenciales — los valores
por defecto cubren la configuración estándar del 2-Mic HAT.

## Alarmas

El núcleo etiqueta cada evento publicado con una prioridad — las reglas se definen a mano en el panel (los eventos solo ocurren en el futuro): `moderate` = una notificación en los móviles, `alarm` = reacción inmediata.

El puente mantiene un hilo vigilante (solo requests, sin dependencias nuevas): cada `alarms.poll_seconds` lee `GET /events/alarms?since=…` y, para cada evento **alarm**, sintetiza «¡Alarma! <mensaje>» vía `POST /tts` y lo reproduce en la salida al instante. Los eventos moderate son solo para los móviles — el altavoz calla. Las alarmas y temporizadores de orbit puestos por voz llevan destino (`speaker`) y la marca `speak`: se dicen SIN el prefijo «¡Alarma!» y solo en el altavoz coincidente (comparación de subcadena con `speaker.name`); sin destino los reproducen todos los altavoces. Los móviles reciben el push de todos modos. Si el TTS está caído el aviso se salta con una línea de log (los móviles siguen recibiendo su notificación). Nota: una alarma leída puede ser captada por el micrófono propio del puente si cae en una ventana follow-up; las guardas de voz mínima lo hacen inocuo (un aviso solitario no es un comando válido — no lleva wake word y el LLM solo responde una vez).

## Consentimiento (permisos de IA)

La puerta de permisos de IA del core ([architecture.md](architecture.md) «Permisos de IA y consentimiento») pausa una llamada de control de una herramienta o de un proveedor externo hasta que el usuario responde. En los móviles la respuesta es un diálogo; el altavoz pregunta en voz alta: un hilo vigilante (`consent.py`) consulta `GET /consent/pending` cada `consent.poll_seconds` y, por cada solicitud, dice «Petición de permiso. ¿Puedo usar <name>? Di sí o no» vía `POST /tts`, captura `consent.answer_seconds` de audio del flujo de micrófono compartido y lo envía a `POST /stt` para analizarlo. Un sí claro responde a `POST /consent/respond` con `allow` (una vez — «permitir siempre» vive en el diálogo de la app); una respuesta poco clara, el silencio o cualquier fallo es una **denegación** — el consentimiento nunca se adivina. Las solicitudes del usuario del altavoz aparecen solo mientras el hilo principal espera dentro de `POST /voice`, así que el micrófono está libre y la lectura de fotogramas no entra en conflicto; una pregunta hablada que caiga en el micrófono la manejan las mismas guardas que los avisos de alarma (arriba). Si el core es más viejo que los endpoints de consentimiento, el vigilante simplemente espera (registra el 404 una vez).

| clave | por defecto | qué |
|---|---|---|
| `consent.enabled` | `true` | las solicitudes de permiso de IA se dicen en voz alta y se responden con la captura sí/no |
| `consent.poll_seconds` | `2` | con qué frecuencia el vigilante consulta al core por solicitudes abiertas |
| `consent.answer_seconds` | `5` | cuánto escucha el micrófono la respuesta sí/no |

## Estados de los LEDs

| Estado | Color |
|---|---|
| reposo | blanco tenue (latido apenas visible) |
| activación / grabando | azul |
| dictando | violeta |
| pensando | ámbar |
| hablando | verde |
| ventana de seguimiento | verde tenue |
| error | rojo |

## Instalación

En la Pi, copia la carpeta `speaker/` del repositorio y ejecuta UN script:

```bash
cd speaker
bash install.sh
```

`install.sh` realiza toda la configuración y es idempotente — vuélvelo a
ejecutar cuando él lo pida o tras actualizar el puente:

1. instala las dependencias apt y añade los parámetros de bus a
   `/boot/firmware/config.txt` (`dtparam=spi=on` para los LEDs,
   `dtparam=i2c_arm=on` para el códec — debe responder en la dirección
   I²C `0x1a`, verifica con `i2cdetect -y 1`),
2. cuando `arecord -l` no muestra ninguna tarjeta de captura, la levanta
   en vivo — primero el overlay STOCK `wm8960-soundcard` que trae el
   kernel RPi, luego (las placas clon responden en otra dirección I²C,
   p. ej. `0x18` en vez de `0x1a`) un overlay mínimo ligado a la dirección detectada, probando las
   familias de códecs conocidas (wm8960, TLV320AIC3104) y persistido
   en `config.txt`; y solo
   como último recurso el driver fuera-del-árbol de Seeed
   (`respeaker/seeed-voicecard`, descarga de tarball — sin cuenta
   GitHub; `install_arm64.sh` en un OS de 64 bits). No hace falta
   reiniciar; se pide uno solo como reserva si la tarjeta no aparece; con
   la tarjeta en marcha, install.sh también habilita los caminos de
   mezclador de captura/salida del códec y los guarda con `alsactl
   store` — si no, se resetean en cada reinicio),
3. crea el venv de python con todas las dependencias del puente
   (openWakeWord corre sobre onnxruntime — ver solución de problemas
   abajo) y pre-descarga los modelos de palabra de activación,
4. genera un `config.yaml` de primer arranque con la tarjeta de mic
   detectada y el dispositivo SPI de LEDs pre-rellenados (un
   `config.yaml` existente nunca se modifica — salvo que `mic_device`
   nombre un dispositivo ALSA inexistente, p. ej. un placeholder
   olvidado o un id de tarjeta obsoleto: se repara automáticamente a la
   tarjeta detectada y el servicio se reinicia),
5. registra el servicio systemd `holai-speaker`.

Después:

```bash
nano config.yaml                       # core.url + credenciales del altavoz
sudo systemctl enable --now holai-speaker
journalctl -u holai-speaker -f
```

Un `config.yaml` que aún lleve la contraseña por defecto mantiene el
servicio desactivado a propósito.

Ejecución manual (sin systemd):

```bash
cd speaker
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -m holai_speaker --config config.yaml
```

Los logs van al journal (`journalctl -u holai-speaker -f`) o a stdout; cada
intercambio aparece también en el registro de auditoría del núcleo y en el
muro del cliente del teléfono (usuario del altavoz), igual que cualquier otro
cliente de voz.

## Solución de problemas

- **`POST /voice` devuelve 502 con una URL de servicio** — los contenedores
  STT/TTS son inalcanzables desde el núcleo; es degradación esperada, ver
  [getting-started.md](getting-started.md).
- **Sin dispositivo de captura** — `arecord -l` no lista ninguna tarjeta:
  falta el controlador Seeed (instala `respeaker/seeed-voicecard`, ver
  instalación) o no está puesto `dtparam=i2c_arm=on`. Hay tarjeta pero
  `arecord` se queja de "Unknown PCM": pon en `audio.mic_device` el nombre
  real de la tarjeta, p. ej. `plughw:CARD=wm8960soundcard,DEV=0` — el
  puente registra la lista de tarjetas ante este error.
- **El micrófono graba silencio tras un reinicio** — los caminos de
  mezclador del códec (interruptores de entrada, ganancia, HPF) vuelven
  a sus valores por defecto en cada arranque; **install.sh** los habilita y
  guarda (`alsactl store`) — reejecútelo, o configúrelos a mano y
  `sudo alsactl store` de nuevo.
- **La palabra de activación nunca dispara** — el puente registra `wake
  scores peak …` cada 3 s; ponga `wake.threshold` justo bajo los picos
  que produce su frase (súbalo si dispara sin usted hablar).
- **Los LEDs nunca encienden** — comprueba que existe `/dev/spidev0.1`
  (SPI habilitado) y que el usuario está en los grupos `spi` + `gpio`
  (`sudo usermod -aG spi,gpio <usuario>`); sin LEDs el puente sigue
  funcionando (se desactivan automáticamente).
- **La ventana de seguimiento se dispara con ruido de TV** — sube
  `record.energy_threshold` y `followup.energy_threshold`, o pon
  `followup.window_ms: 0`.
- **`capture discarded (…)` justo tras el pitido** — el registro indica la
  causa: `no speech within 2.0 s` significa que empezó a hablar más tarde
  de lo que el puente espera tras la señal (hable justo después del
  pitido); `too short` significa que solo se captó un golpe o clic. La
  cola del pitido y su eco se descartan con una pequeña guarda, así que
  ya no pueden cortar la grabación antes de que hable.
- **La palabra de activación se dispara siempre / nunca** — ajusta
  `wake.threshold` (sube/baja en pasos pequeños); un modelo propio de
  palabra clave puede entrenarse con las herramientas de openWakeWord y
  referenciarse por ruta en `wake.model`.
- **`tflite-runtime` no tiene versión instalable** ("No matching
  distribution found") — el backend por defecto de openWakeWord no publica
  wheels para Python ≥ 3.13 (Raspberry Pi OS Trixie); `install.sh`
  instala openWakeWord sin sus dependencias fijadas y el puente lo ejecuta
  automáticamente sobre onnxruntime con la variante `.onnx` del modelo —
  no hay que hacer nada.
- **La respuesta suena con otro volumen solo en el altavoz** — `alsamixer`
  en la Pi (tarjeta `wm8960soundcard`) controla la ganancia de salida; el
  puente no la toca.

## Ficheros

```
speaker/
├── config.example.yaml   # plantilla de configuración (cópiala a config.yaml)
├── install.sh            # instalación de un script: buses + controlador Seeed + dependencias + config + systemd
├── holai-speaker.service # plantilla de unidad systemd
├── fix-codec-card.sh      # rescate de overlay en un paso para placas con TLV320AIC3104 (v2.0)
├── requirements.txt
├── README.md             # acceso directo a esta página
└── holai_speaker/
    ├── __main__.py       # punto de entrada + bucle principal de estados
    ├── config.py         # carga de configuración + valores por defecto
    ├── core.py           # cliente HTTP del núcleo (login, /voice, /audio)
    ├── audio.py          # flujo arecord, VAD, empaquetado wav, reproducción
    ├── wake.py           # envoltorio de openWakeWord (import diferido)
    ├── leds.py           # indicación de estado APA102 (degradación amable)
    └── volume.py         # control local de volumen por voz (mezclador de este dispositivo)
```
