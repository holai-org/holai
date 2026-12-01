# ollama — el LLM local interno del asistente

Un plugin preconstruido que cierra la mayor carencia de la era de los
matchers por palabras clave: CUALQUIER petición que ningún tool pueda
atender ("¿qué tiempo hace?", charla casual, "cuéntame algo de X") la
responde un modelo LOCAL en lugar de la frase de "lo siento, sin tool".

## Cómo se ejecuta

- El plugin `server/plugins/ollama/` trae su propio `docker-compose.yml`
  (servicio `ollama-local`, imagen ollama/ollama, named volume
  `ollama-local-data`) + un `docker-compose.gpu.yml` hermano (reserva de
  GPU). El instalador los fusiona en la pila
  ([deployment.md](../deployment.md)) — sin socket de docker, sin SDKs en el
  host, nada extra que configurar.
- Un core bare-metal arranca el mismo archivo por sí mismo
  (`docker compose -f plugins/ollama/docker-compose.yml up -d` a través del
  CLI de docker; el core contenedorizado nunca lanza docker).
- Los modelos se descargan a través de la API de Ollama (pull con progreso) y
  SE QUEDAN en el volumen — reinicio/actualización/reinstalación del plugin
  nunca vuelve a descargar (el estado vive en la base central vía
  `ctx.sqlStore`, los modelos en el volumen de docker).
- Orden de descubrimiento de la URL (gana el primero que responda, se
  persiste): URL persistida → `OLLAMA_URL` (almacén de env / process env) →
  `http://ollama-local:11434` → `http://host.docker.internal:11434` →
  `http://localhost:11434`. Sin servidor → degrada con una pista exacta de
  cómo arrancarlo (endpoint de estado + mensaje del tool); los demás tools
  siguen funcionando.

## Configuración

1. Instala el plugin (el instalador lo lista; o actívalo en la pantalla
   Plugins).
2. Arranca el contenedor de modelos: la página dashboard del plugin ofrece
   el progreso de descarga; en el despliegue compose ejecuta
   `docker compose -f server/plugins/ollama/docker-compose.yml up -d` una vez.
3. El modelo por defecto `qwen3:1.7b` se autoinstala en la primera pregunta.
4. Opcional: cambia el proveedor de IA a Ollama en la pantalla AI provider,
   o conserva el proveedor y deja que el tool sea solo un LLM comandable.

## Página de administración (`#/pui/ollama`)

Estado (URL en uso, modelo por defecto, disponibilidad), el menú de modelos
(modelos instalados + sugerencias + por defecto), descargas asíncronas de
modelos con progreso (eventos `ollama.pull`; la UI hace polling).

## Tool + fallback

`POST /api/v1/tools/ollama`:

| action | args | qué hace |
|---|---|---|
| `ask` | `prompt` | envía el prompt, devuelve la respuesta del modelo (la primera pregunta autoinstala el modelo por defecto) |
| `models` | — | modelos instalados + sugerencias + por defecto |
| `install` | `model` | inicia una descarga (asíncrona; eventos de progreso) |
| `set` | `model` | hace del modelo el por defecto (autoinstalándolo si falta) |

Modelos disponibles (TODOS instalables; menú en el setup + página de
administración): `qwen3:1.7b` (por defecto), `gemma3:1b`, `llama3.2:1b`,
`llama3.2:3b`, `qwen3:0.6b`, `tinyllama`, o CUALQUIER otro tag de
ollama.com. Cada petición lleva un prompt de idioma ("answer in the
language the user wrote in") — el modelo elige; el TTS sigue el idioma de
la pregunta (ver
[../agent-and-language.md](../agent-and-language.md)).

## Como fallback conversacional

El plugin exporta `chat(text, ctx)` y se registra como FALLBACK: el decide
del agente lo llama exactamente cuando (a) el mock matcher no encontró
tool, o (b) el proveedor LLM configurado lanzó un error. Las respuestas
correctas de un proveedor REAL nunca se sustituyen. Si el modelo del
fallback también está caído, la frase localizada de "no hay tool que
encaje" queda como última línea de defensa.

Cuando el plugin [orbit](orbit.md) está instalado, el fallback TAMBIÉN recibe
en cada turno una línea compacta de datos (lugar de la casa, hora local,
tiempo actual, próximos festivos, cumpleaños cercanos, alarmas fijadas) —
cacheada dentro de orbit 10 minutos — de modo que las preguntas sobre el
tiempo/hora/festivos se responden con datos reales sin salto de herramienta.

## Pruebas

`server/tests/ollama.js` (servidor ollama falso; install→ask→set + decides
del agente). La integración GPU/docker-compose la valida el doctor
([../getting-started.md](../getting-started.md)) en lugar de unit tests.
