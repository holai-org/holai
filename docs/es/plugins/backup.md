# backup — copias zip para recuperación ante desastres y su deshacer

El cinturón de seguridad de toda la instalación holai: el plugin empaqueta
**un único zip** con la configuración completa — solo la instantánea de la
base SQLite, que ahora contiene todo (usuarios, ajustes, variables de
entorno, selección/bloqueo de plugins, la tabla `config` y el estado de
cada plugin), de forma que una instalación nueva en hardware nuevo vuelva a
ser el mismo hogar tras la restauración. Si la caja muere, el zip está en
Google Drive (por defecto) o en FTP/S3.

El plugin es solo para administradores (ámbito admin); todo se gestiona en
la página del plugin «Backup & restore».

## Qué va dentro del zip

```
manifest.json          app "holai", kind "backup", createdAt, dbBytes
db/holai.db            instantánea consistente de SQLite (WAL) con todo el estado
files/<plugin>/…       las carpetas que un plugin DECLARA para la copia
```

Todo el estado persistente de holai vive en `data/` (ver
[../architecture.md](../architecture.md)); el estado de cada plugin son
filas de la base central (`ctx.sqlStore`), no archivos separados. Por eso
el zip más una instalación nueva es el hogar completo: usuarios, accesos,
voces, plugins, sus cuentas conectadas y sus ajustes. Además, la copia
lleva cada carpeta que el manifest de un plugin declara como
`backup.include` (p. ej. la [bodega de Obsidian](obsidian.md) — archivos
md editables por el usuario que viven solo en el sistema de archivos). La
casilla **«Incluir las carpetas de datos de los plugins»** de la página
del plugin (activada por defecto) decide si estas carpetas viajan en la
copia. Límites: un solo archivo 12 MB, 192 MB por copia, los adjuntos
mayores se saltan. Una restauración intercambia exactamente los
directorios declarados; los plugins sin declaración conservan sus
archivos actuales.

- Los medios (`data/audio`, clips de cámaras en su propio volumen, voz de
  las respuestas) **no** se incluyen — son regenerables, no son configuración.
- El zip contiene **secretos** (tokens, claves API del almacén env) —
  guárdalo solo en la nube conectada, no lo envíes por correo.

## Programación y retención

Periodicidad (página del plugin, también por voz a través del agente):

| modo | significado |
|---|---|
| `change` | una copia tras cada cambio de ajustes — se vigila la huella mtime de la db; una pausa de 5 minutos colapsa ráfagas de ediciones en una sola copia |
| `daily` | una vez al día (por defecto) |
| `weekly` | una vez cada 7 días |
| `off` | solo el botón «Crear copia ahora» / la herramienta del agente |

**Retención** (por defecto **3**): se conservan las últimas N copias — tanto
como zips locales (`data/plugin-data/backup/backups/`) como en cada destino
en la nube; las antiguas se eliminan automáticamente. La lista de la página
es un **registro de ejecuciones** (las últimas 50), no el conjunto de copias
guardadas: las filas cuyo zip fue eliminado por la retención permanecen en
él, atenuadas y marcadas «eliminado por la retención», sin descarga/aplicar,
y esa fila se puede borrar con Eliminar como cualquier otra.

## Destinos de almacenamiento (Google Drive por defecto)

- **Google Drive** (por defecto, expandido): el mismo OAuth de un botón que
  el resto de plugins de Google — pulsa *Conectar*, consiente en la ventana
  emergente, listo. Necesita `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` en
  la pantalla de variables deEntorno y el redirect registrado
  `/api/v1/oauth/google/callback` (ver [../agent-and-language.md](../agent-and-language.md)).
  Las cargas van a una carpeta de Drive (nombre configurable, por defecto
  `holai backups`, se crea si falta). Se pueden conectar varias cuentas; la
  primera es la que sube.
- **FTP** (plegado por defecto): host, puerto, usuario, contraseña y un
  directorio opcional. FTP plano sobre TCP (sin FTPS), modo pasivo.
- **S3** (plegado por defecto): endpoint, región, bucket, access key,
  secret key, prefijo. Funciona con AWS y cualquier almacenamiento
  compatible con S3 (MinIO, B2, Scaleway …), firma V4.

Cada copia se sube a **todos** los destinos configurados a la vez (una caída
de hardware puede arrastrar también la red — más de un destino es seguro
barato), además de la copia local en la propia caja.

## Restauración

1. **Sube** el zip en la página del plugin (o arrástralo) — el plugin lee el
   manifest, valida la db y muestra un resumen: fecha de la copia, tamaño de
   la db y la lista de plugins del manifest.
2. **Aplicar** — tras un diálogo de confirmación, porque aplicar borra la
   configuración actual (el texto de confirmación lo dice explícitamente;
   no hay que teclear nada, basta pulsar). Antes del borrado el plugin crea
   automáticamente una **copia de seguridad** del estado actual, por lo que
   la aplicación siempre es reversible.
3. **Reinicia** el núcleo (la página lo avisa) — el archivo de la db se
   intercambia en disco (`holai.db.pending` lo consume el núcleo antes de
   la primera conexión) y el nuevo proceso carga los usuarios/ajustes
   restaurados. Tras cualquier reinicio de docker/núcleo el hogar
   restaurado está vivo (los datos de acceso vuelven de la copia —
   incluida la contraseña de admin válida cuando se creó el zip).
4. **Deshacer** — mientras exista la copia de seguridad, «Deshacer última
   restauración» vuelve a aplicar el estado previo (con su propia
   confirmación y reinicio).

Instalación nueva sin ninguna instancia previa: instala holai, entra,
habilita el plugin backup, sube el zip, confirma, reinicia. Hecho.

## Herramientas del agente (POST /api/v1/tools/backup, rol admin)

| action | qué |
|---|---|
| `status` | programación actual, retención, destinos, último backup (cuándo, tamaño, a dónde fue), última restauración |
| `run` | crear una copia ahora (igual que el botón) |

La restauración **no tiene** herramienta de agente a propósito — borrar el
hogar por voz es una operación solo de UI, con confirmación.

## Solución de problemas

- El botón Conectar avisa de credenciales ausentes → pon primero
  `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` (pantalla de variables de
  entorno).
- «no hay destino de almacenamiento configurado» → conecta una cuenta de
  Drive (o rellena FTP/S3); las copias locales se generan igualmente sin
  ningún destino.
- La restauración rechaza el zip → debe ser una copia holai (manifest con
  `app: "holai"`, `kind: "backup"`) y contener `db/holai.db`.
- Tras una aplicación todo va raro → usa «Deshacer última restauración»
  (recupera exactamente el estado previo a la aplicación) o sube un zip más
  antiguo desde la nube.
