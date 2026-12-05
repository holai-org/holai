# Marketplace de plugins (npm)

Los plugins se distribuyen como paquetes npm normales; el descubrimiento, la
instalación y las actualizaciones pasan por el registro público de npm — no
hace falta ninguna infraestructura de paquetes personalizada. El contrato
para desarrolladores (manifest, ctx, rutas, UI) es
[plugins-api.md](plugins-api.md); esta página cubre la distribución y el
ciclo de vida. El contrato para desarrolladores (manifest, ctx, rutas, UI)
es [plugins-api.md](plugins-api.md).

## Convenciones de paquetes

- **Nombres**: los plugins oficiales usan el scope de npm controlado por la organización `@holai-org/plugin-<name>`;
  los de la comunidad, `holai-plugin-<name>`. Ambos deben incluir
  `"keywords": ["holai-plugin"]` en `package.json` para que la búsqueda
  los descubra.
- **Contenido**: el paquete es exactamente la carpeta del plugin —
  `manifest.json`, `index.js`, `migrations/` opcional, `ui/`. La `version`
  del paquete npm debe coincidir con la `version` de `manifest.json`
  (se comprueba durante la validación). El código del módulo nunca hace
  `require()` de internals del core — todo lo que ofrece el runtime llega a
  través de la API de alojamiento `ctx`
  ([plugins-api.md](plugins-api.md)); las dependencias npm propias se listan
  en el `package.json` del paquete y se instalan con él.
- **Lock file**: `server/plugins/plugins.lock.json` registra cada paquete
  instalado: nombre, versión resuelta, URL de origen, checksum, fecha de
  instalación — el equivalente a `package-lock.json` en versión plugins.
  El rollback lee las entradas anteriores de él.

## Descubrimiento

El dashboard consulta el registro npm a través del core (el navegador nunca
habla directamente con internet):

```text
Marketplace search box → GET /api/v1/registry/search?q=light
    → core calls https://registry.npmjs.org/-/v1/search?text=keywords:holai-plugin+light
    → normalized results
```

Cada tarjeta de resultado muestra: nombre del paquete, descripción, última
versión, autor/publicador, descargas semanales, fecha de última
publicación, enlace al repo — y una **vista previa de permisos** (los
scopes que el plugin declara), obtenida de los metadatos del paquete antes
de que se instale nada.

## Flujo de instalación y actualización

Tanto la instalación como la actualización reutilizan el ciclo de vida
escalonado — npm es simplemente otra fuente que alimenta `.staging`:

1. **Fetch** — el core ejecuta `npm pack <pkg>@<version>` (tarball dentro de
   `.staging/`, nunca una instalación global).
2. **Verify & validate** — checksum contra el lock file / el campo integrity
   del registro, comprobación del esquema del manifest, comprobación de
   sincronía de versiones.
3. **Prompt de permisos** — la primera instalación muestra los scopes
   solicitados para aprobación del admin; en las actualizaciones se muestra
   un **diff de permisos** si la nueva versión solicita más scopes.
4. **Migrate → swap → health check** — idéntico a una actualización local;
   la versión antigua aterriza en `.versions/`.
5. **Registro** — el tool queda disponible para el Agent (filtrado por rol);
   el lock file se actualiza.

**Comprobaciones de actualización y notificaciones**: un trabajo periódico
(cada 6 h; los mismos datos a demanda vía `GET /api/v1/plugins/updates`)
compara las versiones bloqueadas con las últimas del registro y publica un
evento `update.available` por cada versión nueva — UNA vez por versión,
para que los móviles y el dashboard reciban el aviso sin spam. Nada se
instala automáticamente: el usuario abre el marketplace y pulsa
**Actualizar** él mismo; el flujo staged (con su diálogo de aprobación de
scopes) corre como siempre. Política semver: `PATCH`/`MINOR` se ofrecen con
un clic; `MAJOR` se marcan con una insignia y requieren confirmación
explícita.

**Plugins incluidos** (empaquetados dentro de la imagen del core) no
tienen paquete npm: nunca aparecen en la lista de actualizaciones y se
actualizan junto con el core — la pantalla de Plugins los marca como
incluidos, y Revertir solo aparece cuando hay una versión anterior
realmente almacenada.

## Verificación de plugins y confianza

npm es abierto — cualquiera puede publicar un paquete `holai-plugin-*`. La
casa debe distinguir la distribución controlada de todo lo demás:

| nivel | significado | puerta |
|---|---|---|
| **oficial** | el paquete vive en el **scope de npm controlado por la organización** `@holai-org/…` — solo miembros de holai-org con permisos de publicación pueden poner ahí nada, así que la organización controla qué se distribuye con su nombre | instalación normal (diálogo de aprobación de scopes como siempre) |
| **aprobado** | un paquete de la comunidad que la organización revisó y añadió a la lista curada `approved-plugins.json` del repositorio `holai-org/holai` (se descarga con caché de 24 h; feed inaccesible = NO aprobado — defecto honesto) | instalación normal |
| **no verificado** | todo lo demás | instalar (y la primera actualización) exige un reconocimiento explícito de **«instalo bajo mi propio riesgo»** (`acknowledgeRisk=true`); el reconocimiento queda en el lock, así que las actualizaciones siguientes del mismo paquete no vuelven a preguntar, pero cada actualización sigue el flujo staged completo con su diff de permisos |

El dashboard pone una insignia en cada resultado de búsqueda y fila de
actualización (oficial / aprobado / no verificado), y el flujo no
verificado muestra un diálogo que explica exactamente por qué el paquete
no es de confianza y qué acceso ganaría. Cada entrada de auditoría de
instalación/actualización guarda el nivel de confianza del paquete y si se
reconoció el riesgo. Niveles configurables para forks: `HOLO_OFFICIAL_SCOPE`,
`HOLO_APPROVED_URL`.

## Versionado y migraciones

Todo `manifest.json` lleva un campo `version` (semver). Los plugins poseen
su estado persistente (configuración, cachés, mapas de dispositivos) en
`ctx.dataDir`; los cambios de formato entre versiones se envían como
scripts numerados `migrations/` con `up(state)` / `down(state)`:

```javascript
// migrations/002_add_schedules.js
module.exports = {
  up(state)   { state.schedules = []; return state; },
  down(state) { delete state.schedules; return state; }
};
```

- El Plugin Manager lleva la cuenta de los números de migración aplicados
  en `.plugin-state.json` y ejecuta solo los pendientes, en orden, antes de
  la activación.
- Si una migración falla, la actualización aborta, `down` se aplica a los
  pasos ya migrados y la versión anterior del plugin sigue activa — el
  hogar inteligente nunca acaba con un plugin migrado a medias.
- Las migraciones `down` hacen que el rollback sea seguro incluso tras
  cambios en los datos.

### Ciclo de vida de intercambio firmado (escalonado, nunca in-place)

1. **Stage** — la nueva versión se descarga/desempaqueta en
   `plugins/.staging/<name>/` mientras la antigua sigue funcionando.
2. **Validate** — comprobación del esquema del manifest; diff estático de
   permisos: si la nueva versión solicita *más* scopes que antes, la
   actualización exige aprobación explícita del admin (la escalada de
   permisos nunca es silenciosa).
3. **Migrate** — las migraciones pendientes se ejecutan sobre una copia de
   seguridad del estado del plugin.
4. **Swap** — renombrado atómico: carpeta actual →
   `plugins/.versions/<name>/<old-version>/`, staging → activo. El Plugin
   Manager recarga en caliente la instancia y vuelve a registrar el esquema
   del tool sin reiniciar el servidor.
5. **Health check** — se llama al hook opcional `health()` de `index.js`;
   si falla en N segundos, rollback automático a la versión previa.

```text
staging → validate → migrate → atomic swap → health check
              ↓ (any failure)              ↓ (unhealthy)
              ←←←←←←← rollback ←←←←←←←←←←←←
```

## Los parches locales ganan a los paquetes npm (flujo del desarrollador)

Dos cosas deben funcionar A LA VEZ en una instancia: **desarrollar** (el
autor de un plugin escribe/prueba directamente en la carpeta `plugins/` y
publica esa misma carpeta en npm cuando está listo) y **parchear** (un
admin edita a mano un plugin empaquetado para corregir un bug antes de que
el mantenedor lo publique).

Por lo tanto: **la carpeta del plugin en disco tiene mayor prioridad que
cualquier paquete npm.** La mecánica del marketplace registra los checksums
de cada archivo que posee el PAQUETE (`manifest.json`, `index.js`,
`package.json`, `migrations/*`) en `plugins.lock.json` en el momento de
instalar/actualizar:

- un "comprobar actualizaciones / apply-update" ejecuta primero la
  comprobación de parches; cuando los archivos activos ya no coinciden con
  los checksums del lock, la actualización se rechaza (HTTP 409, nombrando
  los archivos cambiados) — el parche del usuario nunca se pierde en
  silencio;
- sobrescribir a propósito es una decisión explícita del admin: repetir la
  llamada con `force: true` (se publica como un evento `patch.discard`);
- una carpeta que nunca vino de npm no tiene checksums en el lock y jamás
  se ve afectada.

Por eso coexisten el desarrollo local y la distribución publicada en npm:
desarrolla en `plugins/`, publica en npm, sigue parcheando en local — las
actualizaciones nunca pierden tu trabajo en silencio.

## La selección de plugins sobrevive a los reinicios

Activado/desactivado forma parte de la instalación, no del ciclo de vida de
un proceso: el PluginManager lo guarda en el almacén de la base de datos
("entrada ausente = activado"), escrita por las rutas enable/disable. Por
tanto los reinicios, las reconstrucciones de contenedores y el modo repair
del instalador conservan qué plugins usa de verdad el hogar; el valor por
defecto de una instalación nueva sigue al instalador — activa solo los
plugins elegidos y todo lo demás queda desactivado (entradas explícitas
`false`).

## CLI opcional (servidores headless)

Habla con la misma API con un token de admin (esbozo del formato):

```text
holai plugin list --outdated
holai plugin install @holai-org/plugin-light
holai plugin update --all
holai plugin rollback manage_light
```

## Pantalla del dashboard

La pantalla **Marketplace** tiene dos pestañas:

- **Browse** — cuadro de búsqueda + tarjetas de resultados; insignia
  "Installed" en los paquetes presentes; instalar abre un diálogo con la
  vista previa de permisos y la versión destino.
- **Updates** — actualizaciones pendientes con versión antigua → nueva,
  enlace al changelog y diff de permisos; un clic para `PATCH`/`MINOR`,
  diálogo de confirmación para `MAJOR`. Muestra la etapa de cada
  actualización (migrate → swap → health check) como una barra de progreso,
  igual que la pantalla Plugins.
