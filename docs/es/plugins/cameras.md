# cameras — detección de objetos RTSP

Varias cámaras IP se conectan por RTSP; un contenedor dedicado de detección
vigila los flujos, detecta objetos (YOLO), guarda clips/instantáneas en los
destinos de almacenamiento configurados y envía notificaciones push al
teléfono.

Un plugin, un tool: `cameras` (enum `action` del manifest).

## Instalación

- El plugin en sí viene con el core; el **contenedor de detección** es el
  servicio opt-in `server/cameras-worker/` (ffmpeg/OpenCV + YOLO):

  ```sh
  docker compose --profile cameras up -d --build
  ```

- El instalador ofrece el perfil automáticamente cuando se selecciona
  cameras.
- CPU por defecto; **GPU** (líneas de reserva de GPU de compose, vía el
  archivo de override GPU) y **Google Coral USB** (bloque de dispositivo
  `/dev/bus/usb` + modelo `CAMERAS_MODEL=…_edgetpu.tflite`) son opcionales.
  El runtime de EdgeTPU NO viene preinstalado (Google retiró el repo de
  paquetes) — suministra tú el deb de libedgetpu; ver la nota en
  `server/cameras-worker/Dockerfile`.
- El modelo (`CAMERAS_MODEL`, por defecto `yolov8n.pt`) se descarga en el
  primer arranque del worker.

El plugin *comprueba* el worker (salud en la UI de estado) y lo *gestiona*
en runtime: cada cambio de configuración se EMPUJA al worker vivo (las
cámaras aparecen/desaparecen sin reinicio). Lo que no puede hacer desde
dentro de su propio contenedor es el build de docker en sí — el endpoint de
estado informa exactamente de esa instrucción.
El mismo empujon tambien ocurre en el ARRANQUE DEL NUCLEO (conciliacion de
calentamiento): tras un reinicio el contenedor detector arranca vacio, y la
configuracion guardada se vuelve a aplicar automaticamente — no hace falta
abrir la pagina.

## Configuración de cámaras (página de administración `#/pui/cameras`)

Todas las credenciales se introducen desde el lado de administración,
nunca en código:

1. **Cameras** — CRUD con nombre, URL RTSP
   (`rtsp://user:pass@host:554/...`), toggle de activación.
   Cada cámara lleva un indicador de estado en vivo: una cámara que deja de responder se muestra en rojo **offline**, el contador de emisiones del encabezado cuenta las cámaras a las que el detector está REALMENTE conectado (no solo las que intenta), y la vista en vivo muestra una tarjeta de «sin conexión» en lugar del último fotograma congelado. Si una cámara queda inalcanzable 5 minutos, se envía UNA notificación a los teléfonos (y otra cuando vuelve) — los cortes breves como un reinicio de la cámara permanecen en silencio. La notificación llega a la barra de notificaciones del teléfono, no solo al feed de la app.
   el nombre de la cámara se renombra en línea: haz clic en el nombre, edita, ✓ guarda / ✕ (o Esc) cancela.
2. **Ajustes de detección** — `precision` (puntuación mínima de detección
   en %, por defecto 25), `detectionTime` (segundos mínimos en pantalla,
   por defecto 0), el **modelo de detección** (`yolov8n.pt` — rápido, por
   defecto; `yolov8s.pt` — más preciso, aproximadamente el doble de coste
   de inferencia; el worker descarga los pesos en el primer uso y reinicia
   sus flujos al cambiar), `minArea` (tamaño mínimo del objeto, % del área
   del fotograma — las cajas más pequeñas se ignoran por completo: nieve
   cayendo, insectos, un gato a lo lejos; por defecto 0.3, 0 desactiva el
   filtro) e `ignoreStatic` (activado por defecto — el objeto debe
   MOVERSE entre dos muestras para avisar: al menos el 1 % de la diagonal
   del fotograma Y el 12 % de la diagonal de la propia caja, así el
   temblor del IR nocturno sobre un vehículo aparcado grande nunca pasa,
    mientras una persona andando sí; un objeto visto por primera vez
    espera una muestra para revelar si se mueve; una caja que no se puede
    juzgar (sin id de rastro por fallo del rastreador, o sin coordenadas)
    también cuenta como estática — solo en el modo sin rastreador esas cajas
    se quedan), más una lista `excludeLabels` por cámara (etiquetas cuyas
   detecciones se descartan del almacenamiento — el flujo se sigue viendo en
       vivo). `persist` (persistencia del rastro, segundos) es el amortiguador de la nevada: un id de rastro debe VIVIR este tiempo antes de abrir un evento — los copos de precipitacion caen rapido, el filtro de movimiento no los retiene, pero sus ids mueren tras una muestra o dos, un visitante real permanece mas tiempo en pantalla; por defecto 0 = off, 2–3 s doman una nevada.
3. **ROI — región de interés** (por cámara, se edita en la vista en vivo): el
   pequeño botón de mostrar/ocultar del vídeo abre una superposición
   transparente con el polígono de la zona vigilada — empieza como el
   FOTOGRAMA COMPLETO (4 puntos). Gestos, sin herramientas: **arrastre un
   punto para moverlo**; **doble clic en el área añade un punto** (el límite
   se dobla hacia allí — el área tras el nuevo punto sale del polígono);
   **doble clic en un punto lo elimina**. Debajo del vídeo: **✕** restablece
   al fotograma completo, **✓** guarda el polígono con la cámara. Solo se
   vigilan en absoluto las detecciones cuyo CENTRO DEL CUADRO está dentro
   del polígono — todo lo que queda fuera de la cerca sencillamente no
   existe para esta cámara (la propia vista en vivo sigue siendo el
   fotograma completo).
4. **Destinos de almacenamiento + retención** — `retentionDays` (por defecto
   90) rige todo destino; el worker purga a diario:
   - **Google Drive** (por defecto) — se conecta con el mismo flujo OAuth de
     un solo botón que google_docs (consentimiento en popup, UN URI de
     redirect compartido, `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` de la
     pantalla Env; ver [plugins/google_docs.md](google_docs.md)). Un nombre
     de carpeta / id de carpeta opcionalmente fija el destino. Un JSON de
     service-account pegado sigue aceptándose como fallback legado.
   - **FTP** — host/usuario/contraseña/directorio.
   - **S3** — endpoint/región/bucket/key/secret; funciona con AWS S3 y con
     servicios compatibles con S3 (MinIO, Backblaze, …). Clave `prefix`
     opcional.
   - **Buffering local** (por defecto ACTIVADO, `settings.bufferLocal`) — si
     una subida falla, el clip se queda en el volumen local de medios y un
     barrido de 2 minutos reintenta hasta que el destino responde; cada
     fallo, recuperación y descarte por retención de un archivo en buffer se
     reporta al registro de auditoría como incidencia. La UI de
     administración muestra una pista "N files buffered".
5. **Nombres de archivo y transcodificación** — los archivos se nombran
   `<camera>-<date>-<firstDetection>.webm|.mp4|.webp` (primero = objeto con
   mayor puntuación), legibles solo con el nombre. Los eventos se graban
   con un proceso hijo de ffmpeg en modo stream-copy (Matroska) — esto
   conserva la propia pista de audio de la cámara (si el flujo tiene una)
   y hace que la longitud del clip sea exactamente la ventana en tiempo
   real de la visita. Antes del almacenamiento, la grabación se recodifica: el primer intento es
   **VP9 + Opus WebM** (cuando eso sale realmente más pequeño); si la
   recodificación falla, el clip se guarda como **H.264 + AAC MP4**,
   reproducible en todos los navegadores; y si tampoco funciona, el clip
   conserva el contenedor original de la cámara tal cual — la grabación
   siempre se guarda, solo cede el formato. Las instantáneas de detección
   son **WebP**, o **JPEG** cuando no está disponible.

### Modelo de grabación por eventos

La grabación siempre cubre la visita COMPLETA — desde la aparición del
objeto hasta su desaparición — no fragmentos de un segundo: una oclusión
breve o un desenfoque de movimiento no puede cortar la grabación a mitad de
visita. Un destello de movimiento demasiado corto no se guarda. Una visita
continua larga nunca se convierte en un archivo infinito: cuando un clip
alcanza el límite de duración (~5 minutos), un objeto que SIGUE moviéndose
en ese momento continúa en el siguiente clip. Justo tras (re)conectar el
flujo, las detecciones guardan silencio unos segundos mientras el tracker se
estabiliza — el ruido de conexión parecería movimiento. El clip se graba con
el audio de la cámara (si el flujo lo tiene) y empieza en la detección, no
antes.

## Galería de detecciones y vista en vivo

- **Gallery** — clips/instantáneas servidas a través del core como proxy
  autenticado; filtros por fecha + paginación (6 por página); **borrado
  manual**: una casilla en la esquina superior derecha de cada tarjeta
  selecciona una o varias detecciones, aparece un botón Delete junto al
  paginador y pide confirmación en un modal; los elementos confirmados borran
  el clip + instantánea del volumen de medios del worker y eliminan sus filas
  de eventos — las copias ya subidas a Drive/FTP/S3 se quedan.
- **Uso de almacenamiento** — la página informa del número de archivos, del
  tamaño de los medios y del disco usado/libre en GB (porcentajes entre
  paréntesis).
- **Live view** — por cámara, un flujo MJPEG proxied por el core
  (`/cameras/:id/stream.mjpg`, instantáneas en `…/snap.jpg`).

## Almacenamiento de medios

Los medios viven en el volumen de medios del worker (en el despliegue por
defecto montado por bind en `server/data/media/`); las credenciales/config
viven en la base SQLite central (filas `plugin-cameras-*` vía
`ctx.sqlStore`), empujadas al worker solo por el canal interno.

## Tool del agente

`POST /api/v1/tools/cameras` (rol user):

| action | params | qué hace |
|---|---|---|
| `list` | — | cámaras + salud del worker |
| `events` | `camera?`, `from?`, `to?`, `page?`, `limit?` | detecciones recientes, de más nuevas a más viejas; `from`/`to` como `YYYY-MM-DD` |

Cada detección también se **envía por push** al bus de eventos del hogar
(`notify: "Front door: person detected"` — push al teléfono vía
[hub.md](../hub.md)).
