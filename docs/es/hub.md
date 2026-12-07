# Acceso remoto mediante un hub

El core de holai solo gestiona sensores/dispositivos dentro de la LAN del
hogar, así que vive detrás de un NAT/router. Pero el usuario quiere
controlar la casa desde la carretera — desde cualquier conexión a
internet. Esto lo entrega un pequeño servicio de hub opcional.

## Antecedentes: dos roles, sin reenvío de puertos

El acceso remoto necesita los dos roles clásicos de servidor: un
**rendezvous** (ambos pares se anuncian en él) y un **relay** (transporta
el tráfico cuando los pares no se alcanzan directamente). Ambos extremos
solo hacen conexiones *salientes* al rendezvous, así que la red del hogar
no necesita reenvío de puertos. El hub de holai conserva exactamente esos
dos roles, adaptados a APIs HTTP/WS (el hole punching directo no aporta
nada para llamadas petición/respuesta):

- **home session** — el core abre siempre un WebSocket *saliente* hacia el
  hub y permanece acoplado bajo su id del hogar
- **tunnel** — el hub conecta un WebSocket de cliente con el del hogar; las
  tramas de la API fluyen de extremo a extremo
- **pairing key** — el hogar se acopla con un secreto; un cliente solo puede
  hacer túnel hacia ese hogar cuando la clave del QR coincide

La instancia del hogar conserva su vida en localhost (sensores,
dispositivos); el hub no sabe nada del contenido del hogar — el hogar
"llama" al VPS, y cada petición tunelizada sigue llevando el JWT real del
usuario.

## El hub (desplegado en un VPS)

`hub/` — un contenedor Node pequeño que lleva ambos roles (rendezvous +
relay) en un único
proceso (`hub/server.js`, ejecútalo como un contenedor normal en un VPS; sin
socket de docker, sin datos de usuario).

| Endpoint | Quién | Propósito |
|----------|-----|---------|
| `GET /health` | cualquiera | `{ok, app:"holai-hub", homes}` — también la firma del hub para el descubrimiento del cliente |
| `GET /admin/pubkey` | cualquiera | la clave pública ed25519 del hub (fijado del id) |
| `POST /admin/homes` | token de admin firmado por el hub | registrar un hogar / fijar-rotar su clave de emparejamiento (solo se guarda el hash; un array opcional `legacyKeys` mantiene viva la clave anterior como gracia legacy) |
| `DELETE /admin/homes/:id` | token de admin firmado por el hub | revocar el acceso remoto de un hogar |
| WS `/home-session?home=<id>&key=<pairKey>` | el *core del hogar* (saliente desde la LAN) | registro + presencia (heartbeat); el id debe estar registrado por el admin |
| WS `/tunnel?home=<id>&key=<pairKey>` | un cliente desde internet | valida clave + presencia, luego hace de puente con la sesión del hogar |

### Seguridad del hub y anti-spam (sin contraseñas en el cable)

- **Par de claves ed25519 autogenerado una vez**, guardado en `hub.json` en
  el VPS; el *token de admin* (impreso en el primer arranque) se firma en el
  hub y se verifica tanto por el hogar (contra la clave pública pegada) como
  por el propio hub.
- Los hogares se acoplan solo con **id registrado + pair key**; los ids
  desconocidos / claves incorrectas se rechazan antes del upgrade
  (HTTP 401) — nunca se crea ningún socket.
- **Límites de tasa por IP** en los upgrades (30/min) y las llamadas admin
  (10/min), mapas de tokens acotados, tope de trama de 8 MB.
- Los usuarios nunca pueden acuñar claves por sí mismos; toda operación
  admin es un token firmado por el hub.
- El hub persiste solo el par de claves + los hogares registrados en
  `hub.json` (sobrevive a reinicios; el hogar se reacopla automáticamente);
  sin usuarios, sin payloads — la caída de una home session desmonta sus
  túneles de clientes.
- `wss://` (TLS) pertenece al proxy inverso del VPS.

### Protocolo de tramas (mensajes JSON de texto, en ambos sentidos)

```json
{"c":"hReq","id":1,"method":"POST","path":"/chat","headers":{...},"body":"..."}
{"c":"hRes","id":1,"status":200,"headers":{...},"body":"..."}
```

## Push (hogar → teléfono): notificaciones, mensajes de chat, medios

Los perfiles remotos también deben recibir datos **iniciados por el
servidor**, exactamente igual que los clientes LAN (que escuchan
`ws /api/v1/events`). El socket de túnel está reservado 1:1 para hReq/hRes —
así que los push usan su propio **túnel en modo escucha**:

- el cliente abre un segundo WS
  `GET /tunnel?home=<id>&key=<key>&listen=1` (mismo firewall pre-upgrade) y
  responde `{"c":"listenOk"}`; este socket lleva **solo hogar → cliente**.
  Máximo `HUB_MAX_LISTENERS` (8) por hogar.
- el core del hogar se suscribe a su bus de eventos local y enmarca cada
  evento como `{"c":"push","event":{type, ts, …}}` por su sesión principal;
  el hub lo reenvía a cada listener vivo (tope de 64 KB por evento).
- la caída de la home session desmonta sus listeners (close 4502); el
  cliente reconecta el socket de escucha automáticamente.

Tipos de eventos entregados así (misma forma en LAN y en remoto):

| tipo | payload | reacción del cliente |
|------|---------|-----------------|
| `chat` | transcript, tool, reply, audioId, media | burbuja de chat + **voz**: obtener y reproducir `GET /api/v1/audio/:id` (respetando el ajuste "play always/mute") |
| `media` | id, kind, name, url | miniatura del adjunto vía `GET /api/v1/media/:id` (a través del túnel) |
| `notify` | title, body, audioId? | notificación in-app (publicada por los plugins vía `ctx.publish('notify', …)`) |

Los payloads de push son **punteros pequeños**, nunca blobs: el
audio/vídeo viaja a demanda por los endpoints normales del túnel hReq con
el JWT del usuario, de modo que el hub sigue sin ver payloads y nada se salta
la autorización.

## Cifrado de extremo a extremo — el hub funciona con ws:// o wss://

El hub funciona perfectamente en un `http://<vps-ip>:8091` desnudo (el TLS
es opcional; las claves de `ws://` para id del hogar + pair keys igualmente
se comprueban en el firewall antes del upgrade). Como a una IP de VPS no se
le puede obtener un certificado gratis, y porque el operador de un hub
malicioso no debe leer nada, **todo el tráfico de payloads está además
cifrado de extremo a extremo** entre el core del hogar y cualquier cliente
remoto (teléfono Flutter, cliente web, altavoz inteligente — cualquier cosa
que hable el protocolo de tramas):

- **`ek` (encryption key)**: otro aleatorio de 256 bits, generado junto con
  la pair key al emparejar/rotar. Vive **solo en la cadena
  QR/conexión**
  (`holai://connect?hub=…&home=…&key=<pairKey>&ek=<ek>`) y en el teléfono —
  **nunca se envía al hub**, de modo que el hub se queda ciego. Rotar la
  clave de emparejamiento MANTIENE `ek` estable (los teléfonos escaneados
  hace mucho siguen descifrando y se actualizan solos); `ek` se vuelve a
  generar solo en una revocación explícita — el corte duro que invalida
  todos los QR antiguos.
- **Las tramas** (hReq, hRes, eventos push) se envuelven como
  `{"c":"enc","v":1,"n":<12B nonce b64url>,"ct":<ciphertext‖GCM-tag b64url>}`
  con **AES-256-GCM**, clave = `ek` directamente (32 bytes). Cada trama
  lleva un nonce aleatorio fresco; los fallos de descifrado sueltan la
  trama.
- **Compatibilidad**: un cliente sin `ek` (QR viejo, herramienta solo-LAN)
  puede conectarse y abrir tramas en texto claro — el hogar detecta el soporte
  cuando el cliente dice `{"c":"helo","enc":1}` justo después de abrirse el
  túnel y solo entonces responde cifrado en esa conexión. Los listeners de
  push siempre reciben tramas AES cuando se configura `ek`. El acceso LAN no
  se ve afectado (ninguna trama).
- Lo que el hub aún puede ver: presencia del id del hogar, tamaños de
  trama, temporización — no URLs, no cuerpos, no JWT, no texto de
  notificaciones. Combínalo con `wss://` cuando esté disponible para
  ocultar también los metadatos.

### Modelo de amenazas: interrupción contra man-in-the-middle

- **MITM de lectura/modificación: no.** El TLS sobre `wss://` más los marcos
  AES-256-GCM hub-ciego de arriba: un atacante en el cable (o un operador de
  hub totalmente hostil) registra solo cifrado y metadatos; cada marco
  manipulado falla el tag GCM y se descarta, y un dial marcado E2E rechaza
  datos legibles (sin retroceso). La casa fija (pin) la clave ed25519 del hub
  en el emparejamiento y **se niega a re-emparejar si cambia** — un hub
  sustituido o typosquatted es rechazado; la clave de emparejamiento se
  guarda en el hub solo como hash sha256.
- **Interrupción (DoS): sí — y sigue siendo solo cuestión de disponibilidad.**
  El hub es un punto público único; tumbarlo (o descartar marcos) pierde el
  acceso remoto temporalmente. No escala: el control LAN no se ve afectado,
  la sesión de la casa se reconecta sola, no hay estado en el hub y las
  peticiones interrumpidas fallan honestamente en el cliente.
- **La raíz de confianza es el QR/código de conexión.** Lleva la clave de
  emparejamiento + `ek` — trátalo como una contraseña: quien lo tenga
  tunela. La rotación en el dashboard acuña una clave de emparejamiento
  fresca; la clave ANTERIOR sigue viva en el hub como **clave legacy**
  (exactamente una): teléfonos con un código antiguo — quizá meses fuera
  de la LAN de casa — todavía pueden abrir el túnel (solo túneles de
  teléfono; una clave legacy jamás puede adjuntarse como sesión principal
  del hogar) y buscarse el código fresco ellas mismas. **Revoke old
  phones** es el corte duro: sin clave legacy, `ek` fresco, todos los QR
  antiguos dejan de funcionar.
- Residual: una CA raíz hostil en un dispositivo rompe la *verificación* TLS
  (la capa E2E aguanta); un hub en `ws://` pelado conserva el cifrado E2E
  pero filtra metadatos — prefiere dominios TLS.

## Lado del hogar + lado del cliente

- **Core del hogar** (`server/src/services/hubSession.js`): WS saliente
  persistente con backoff de reconexión; las tramas que llegan por el túnel
  se reescriben contra `http://127.0.0.1:<port>/api/v1/…`, así que
  JWT/roles/scopes/auditoría se aplican en local exactamente como en la
  LAN. Se configura en la pantalla **Admin → Remote access**: URL del hub,
  clave pública del hub + token de admin (pegados una vez por hub desde la
  consola del VPS), luego con un clic **Register / get pair key** (el hub
  verifica el token antes de enviar nada). El id del hogar se asigna en el
  primer emparejamiento; "Rotate pair key" vuelve a lanzar la llamada
  firmada en cualquier momento (la clave anterior sigue viva en el hub
  como gracia legacy); "Revoke old phones" es el corte duro (sin clave
  legacy, clave E2E fresca).
- **Panel de administración**: página Remote access — estado, el código QR
  de conexión, credenciales del hub, registrar/rotar, copiar cadena.
- **Cliente Flutter** ([client.md](client.md)): la pantalla de ajustes gana
  una opción **Scan QR code** (`barcode_scan2`, plataformas móviles) más
  un campo de pegado manual `holai://...` como fallback web. Un perfil
  conectado por hub se comporta exactamente igual que un perfil LAN: cada
  llamada API viaja de forma transparente por el transporte del túnel.

## Pruebas

`hub/tests/e2e.js` demuestra el ciclo completo: emparejamiento → acoplado →
túnel → reinicio del hub + persistencia → rotación de claves + revocación +
tramas push.
