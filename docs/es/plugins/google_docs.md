# google_docs — el agente escribe en Google Docs & Sheets

El agente puede **almacenar datos en la(s) cuenta(s) de Google del
usuario** — p. ej. "guarda esta factura en mi hoja de cálculo" (el chat
alimenta receipts/fotos/voz a docs/sheets). Un plugin, un tool:
`google_docs` con un conmutador `action`.

## Instalación

- Selecciona el plugin en el instalador, o actívalo desde la pantalla
  Plugins.
- Crea un proyecto de Google Cloud con las APIs de **Docs, Sheets y Drive**
  activadas; crea credenciales OAuth de consentimiento (tipo *Web
  application*; la pantalla de consentimiento se queda por defecto en modo
  *test* y solo deja entrar las cuentas que el admin añada explícitamente
  como test users).
- Pon `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` en la pantalla de
  variables de env.
- Registra **el ÚNICO URI de redirect compartido para TODOS los plugins de
  Google de holai**:

  ```text
  GET /api/v1/oauth/google/callback?state=<plugin>:<nonce>
  ```

  p. ej. `http://<home>:8080/api/v1/oauth/google/callback`. La ruta del core
  se reparte según el prefijo del plugin del `state` de nonce de un solo uso
  hacia la callback del plugin propietario — el mismo cliente OAuth funciona
  entonces para todos los plugins de Google (Documents/Sheets, Cameras, …).
  Las rutas legadas por plugin (`…/plugins/<name>/oauth/callback`) siguen
  existiendo como alias.

## Conexión de cuentas (página de administración `#/pui/google_docs`)

- La página muestra un botón **Connect Google** por cuenta con una etiqueta
  opcional ("personal", "work", "bills") — la etiqueta nombra la cuenta.
- Clic → el consentimiento de Google se abre en un **popup**; la página de
  callback avisa al abridor (`postMessage 'holai-oauth-done'`), se cierra a
  sí misma y la lista de cuentas se refresca automáticamente. **Solo popup**:
  si el navegador bloquea el popup, la página muestra una pista ("allow
  popups") en vez de navegar fuera de sí misma — la página de administración
  nunca abandona el dashboard.
- Los tokens incluyen un `refresh_token`
  (`access_type=offline&prompt=consent`); los access tokens se refrescan
  silenciosamente por el plugin, nunca se muestran a los clientes.
- Las cuentas se guardan en la base SQLite central (fila
  `plugin-google_docs-accounts` vía `ctx.sqlStore`, sobrevive a las
  actualizaciones del plugin). Cada cuenta
  responde por su **nombre** (etiqueta o email, sin distinguir
  mayúsculas); la primera conectada es la por defecto.
- Varias cuentas: repite el flujo con (o sin) otra etiqueta.

## Acciones del tool

`POST /api/v1/tools/google_docs { action, … }` (rol user; auditado):

| action | params | qué ocurre |
|--------|--------|--------------|
| `accounts` | — | cuentas conectadas (etiquetas/email) entre las que el agente puede elegir |
| `save` | `text`, `title`, `account?` | añade un bloque de texto con fecha a un Google Doc (creado por nombre si falta; la entrada más nueva arriba) |
| `record` | `title`, `values`, `account?` | añade una fila a un Google Sheet (creada por nombre si falta; las claves de `values` se convierten en columnas; las hojas creadas reciben una fila de cabecera) |

- Los ids explícitos `docs/x` o `sheets/d<id>` saltan directos a un destino
  conocido.
- Sin una cuenta conectada/autorizada, el tool falla con una cadena `error`
  clara y de palabras humanas (los plugins nunca lanzan errores en crudo).
- La función de [dictado](../api.md) viaja por este tool en el lado del servidor: la transcripción de una grabación de voz larga se entrega mediante la acción `save` (título por defecto "holai notes") cuando el usuario dicta a un documento.

## Ejemplo: factura escaneada

El agente le pide al LLM de visión que lea la foto (la ruta `chat` ya adjunta
una nota estructurada "the user attached an image bill.jpg"), extrae
comercio/total/fecha y llama a `google_docs { action: "record", title:
"bills-2026", values: { vendor: …, total: …, date: … } }` — la fila aterriza
en el Google Sheet por defecto de la cuenta. Cualquier proveedor que rellene
`values` desde el contexto del chat sirve.

## Detalles de almacenamiento

Los destinos y los tokens viven solo en la base SQLite central
(`ctx.sqlStore`, fila `plugin-google_docs-accounts`). El plugin cameras reutiliza exactamente la misma lógica
del botón Connect para su destino de clips de Drive
([plugins/cameras.md](cameras.md)).
