# Panel de administración

SPA web servida por el core en `/admin` (Vite + Svelte 5 runes + Tailwind
v4; el código fuente vive en `server/dashboard` y el bundle compilado se
hornea en la imagen del core). La visibilidad de las pantallas depende del
rol del usuario — solo `admin` ve el conjunto completo.

```text
Login
└── Overview
    ├── Plugins ── Plugin detail
    ├── Marketplace (npm)
    ├── Voice console
    ├── Users & roles
    ├── AI provider
    ├── Env variables
    ├── Software updates (admin)
    ├── Remote access
    └── Audit log
```

1. **Login** — usuario/contraseña → JWT; el rol determina las pantallas
   visibles y los tools disponibles. Una sesión caducada se gestiona en
   CUALQUIER petición, pero un único 401 no expulsa al usuario por sí solo:
   la app antes vuelve a pedir `/auth/me` con el mismo token — solo una
   sesión realmente muerta cierra la sesión, aterriza en la pantalla de
   inicio y muestra un aviso de «sesión caducada» que nombra la petición
   que la terminó — ninguna página se queda cargando sin fin.
2. **Dashboard** — una cuadrícula de widgets sobre una disposición de 4
   columnas (2 en móviles, los widgets anchos se ajustan a la retícula más
   estrecha). Encima de la cuadrícula queda fija una **barra de sistema**
   (puntos de salud pulsantes de núcleo / STT / TTS — el pulso es cosmético,
   la comprobación va con el refresco de 30 s —, plugins activados y el
   proveedor de IA activo se alinean a la derecha sin puntos: contadores,
   no estados vivos). Cada **plugin puede ofrecer widgets** (declarados en su
   manifest — ver [plugins-api.md](plugins-api.md), "Dashboard widgets"):
   cameras muestra la última instantánea de movimiento, Tuya combina
   interruptores rápidos con **gráficas de sensores** — un sparkline de 24 h
   por lectura (temperatura, voltaje, corriente, potencia, energía,
   humedad, iluminancia, batería) con el valor actual y una marca ↑/↓ contra
   la media de 24 h — y, vía un hook en tiempo de ejecución, una **tarjeta
   de gráficas por dispositivo** (se añade desde el selector, mismas
   gráficas más un interruptor), scenarios botones de ejecución rápida,
   Orbit el tiempo
   actual, backup la antigüedad de la última copia; el núcleo aporta
   también una tarjeta de eventos en vivo. Cada usuario organiza su propio
   panel: **Edit layout** activa el modo de arrastrar y soltar (basado en
   pointer events, funciona en táctil) — arrastrar una tarjeta la mueve en
   el flujo, el botón de tamaño cicla su área dentro del min/max declarado
   por el plugin (1×1, 2×1, 1×2, 2×2 …), ✕ la retira y la adición va a
   través de un selector de widgets aún no colocados; Save guarda la
   disposición por usuario, Cancel la revierte. Cada tarjeta también tiene
   un botón ⚙ solo en las tarjetas de widgets que declaran ajustes (ver
   [plugins-api.md](plugins-api.md), "Widget settings"): se abre un modal
   con sus propias opciones — la vista general de Tuya filtra solo
   conectados frente a todos los dispositivos más una lista de casillas por
   dispositivo, la tarjeta del dispositivo elige el periodo de la gráfica
   (24 h / 7 d / 30 d) y los parámetros graficados. La vista general de
   Tuya es solo interruptores y las tarjetas de dispositivo son solo
   gráficas; su selector de ajustes lista solo dispositivos con
   interruptor, y activar un interruptor desde la tarjeta pide primero una
   confirmación ✓/✕ (auto-cancelada a los pocos segundos); el mismo widget
   puede colocarse varias veces con ajustes
   distintos — dos tarjetas de un dispositivo, una para temperatura y otra
   para humedad.
3. **Plugins** — tabla (nombre, versión, activado, scopes, `minRole`) con
   activar/desactivar, actualizar y rollback. El flujo de actualización
   muestra un **diálogo de diff de permisos** ("la nueva versión solicita
   `system:exec` — ¿aprobar?") y una barra de progreso para las etapas
   migrate → swap → health-check.
4. **Plugin detail** — visor del manifest, historial de versiones, estado de
   migraciones, traza de auditoría por plugin.
5. **Marketplace (npm)** — buscar, instalar y actualizar plugins desde el
   registro npm; cada fila lleva su insignia de confianza (oficial = scope
   npm de la organización, aprobado = lista vetada por la organización, no
   verificado = confirmación explícita bajo propio riesgo); ver
   [marketplace.md](marketplace.md).
6. **Voice console** — grabar desde el micrófono del navegador → envía el
   `.wav` a `/voice`, reproduce la respuesta TTS; muestra transcripción +
   tool elegido + args. La pantalla principal para depurar el
   emparejamiento de tools del agente.
7. **Users & roles** — miembros del hogar, desplegable de rol
   (admin/user/guest/kid), restricciones por horario para los niños,
   enrolamiento de perfiles de voz para el reconocimiento del hablante.
8. **AI provider** — cambio de proveedor (mock / Ollama local / Llama.cpp /
   OpenAI / Anthropic / OpenRouter), selección de modelo, temperatura, proveedor de
   fallback.
   Each provider keeps its own settings (model, base URL, key); the
   selected one is the default that answers requests.
9. **Env variables** — lista de claves con valores enmascarados; los
   secretos se pueden sobrescribir pero nunca volver a verse tras guardar.
10. **Actualizaciones de software** (admin) — versión actual, canal stable/unstable, «buscar actualizaciones», el release disponible con sus notas y el flujo confirmado de **Actualizar ahora** (instantánea de la base → actualizador del host → comprobación de salud, progreso en vivo) más **Revertir** con un clic — las actualizaciones ocurren solo aquí; en modo manual la página apunta a la documentación en su lugar. Detalles en [deployment.md](deployment.md) → «Actualizaciones de software y reversión».
11. **Remote access** — estado del túnel del hub, código QR de conexión
    (codificado como `holai://connect?hub=…&home=…&key=…&ek=…`),
    credenciales del hub, registrar / rotar la clave de emparejamiento; ver
    [hub.md](hub.md). La rotación mantiene viva la clave de emparejamiento anterior como gracia legacy — los teléfonos con un código antiguo siguen funcionando y se actualizan solos; la revocación («revoke old phones») es el corte duro, todos los códigos antiguos dejan de funcionar.
12. **Audit log** — tabla filtrable: quién, cuándo, qué tool, args,
    resultado; exportación CSV. La columna Result muestra la respuesta
    guardada — el resultado del tool, la respuesta del agente o el JSON
    de la ruta del plugin (texto completo en el tooltip); el CSV lleva
    también una columna result.
    Una casilla sobre el campo del tool lo conmuta entre «solo» y
    «ocultar» (marcada — mostrar solo ese tool, desmarcada — esconder sus
    entradas).
   Every chat/voice request also logs the AGENT step as tool "agent":
   which provider decided and answered (e.g. "openrouter/nvidia/…" —
   external LLM usage is visible here), the question, the language and
   the tool it called — plus the answer that came back.
13. **Prioridades de eventos** — las etiquetas de eventos de la casa: una regla coincide por tipo, fuente y/o fragmento de texto y asigna `moderate` (una notificación en los móviles — p. ej. una persona en la cámara) o `alarm` (los móviles suenan una sirena incluso en segundo plano, el altavoz lee el mensaje — fuego, gas, agua). Los eventos solo ocurren en el futuro, así que las reglas son manuales; una lista de «eventos recientes» (desde el reinicio) permite marcar un evento pasado para prellenar una regla; la lista es filtrable (tipo, fuente, prioridad, búsqueda libre por texto y parámetros) y muestra los parámetros de cada evento — una fila `tool.call` revela qué herramienta se ejecutó, por quién y con qué resultado. Gana la primera coincidencia, sin regla es normal; los eventos moderate/alarm también van al registro de auditoría como tool `events`.
14. **Permisos de IA** (admin) — qué puede usar la IA por su cuenta, por usuario
    ([architecture.md](architecture.md) «Permisos de IA y consentimiento»): tres modos por sujeto —
    `permitir siempre`, `preguntar cada vez` (por defecto: un diálogo en la app /
    un sí-no hablado en el altavoz) y `denegar`. La página lista los servicios de IA
    externos, las acciones de control de cada herramienta y los dispositivos tuya;
    una solicitud pendiente también se puede confirmar indirectamente aquí — el botón
    «Siempre» del diálogo de la app escribe en el mismo almacén. Los cambios de modo caen en la auditoría.
15. **Páginas de plugins** — todo plugin instalado con un bloque `ui` en su
    manifest obtiene automáticamente un elemento de navegación y se renderiza
    dentro del dashboard en `#/pui/<plugin-name>`; las herramientas de la
    comunidad con interfaz de configuración se comportan por tanto como
    pantallas de primera clase (contrato de página:
    [plugins-api.md](plugins-api.md)).

## i18n del dashboard

La interfaz incluye en/ru/es/de/pl/fr/nl. Las cadenas viven en un archivo
(`dashboard/src/lib/i18n.ts`); el idioma se autodetecta del locale del
navegador, un selector de override está al fondo de la barra lateral y
persiste en `localStorage 'holai_lang'`; las claves inexistentes caen al
inglés (nunca texto vacío). `dashboard/tests/i18n-keys.mjs` garantiza que
cada idioma cubra el MISMO conjunto de claves. Cambiar el idioma actualiza
en vivo las páginas de plugins abiertas (evento de storage, sin recargar).
Un interruptor de sol/luna junto al selector de idioma cambia el tema común
en blanco y negro — el negro es el valor por defecto, la elección persiste
en el navegador (localStorage) y las páginas de plugins también la siguen.

## Notas de desarrollo

- Modo dev: `npm run dev` en `server/dashboard` (Vite hace proxy de `/api` +
  WS al puerto 8080).
- Un cambio de estilo de componentes no aparece en `/admin` hasta ejecutar
  `npm run build` en `server/dashboard` y reiniciar/reconstruir el core.
- Convenciones: Svelte 5 runes (`$state`, `$derived`) — no reactividad
  legacy con `let`; primitivas estilo shadcn en `src/lib/ui/*.svelte`; todo
  el HTTP via `src/lib/api.ts` (JWT del auth store).
