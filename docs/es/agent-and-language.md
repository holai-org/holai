# El agente y el idioma de respuesta

## Proveedores de IA

La capa del Agent mapea una petición a `{tool, args, reply}`. Se configura en
el dashboard (pantalla de proveedor de IA) y se guarda en el almacén de
ajustes:

- **mock matcher** (valor por defecto de una instancia nueva) —
  correspondencia por palabras clave determinista, sin red; tool principal
  para desarrollo local y tests de CI.
- **Ollama local** — el propio contenedor del plugin ollama o un endpoint
  externo de Ollama / Llama.cpp; ver [plugins/ollama.md](plugins/ollama.md).
- **LLM en la nube** — OpenAI / Anthropic / OpenRouter.
  Las claves se introducen directamente en la pantalla de proveedor de IA
  (se enmascaran al guardar). Se pueden conservar varios proveedores a la
  vez — cada uno con su propio modelo, base URL y clave; el proveedor
  seleccionado es el predeterminado que responde a las peticiones, y el
  fallback usa su propia entrada guardada.
  OpenRouter es compatible con OpenAI — base URL por defecto
  https://openrouter.ai/api/v1, los ids de modelo se ven como
  "openai/gpt-4o-mini".
  Una mención INLINE es de un solo uso: «pregunta … Responde con
  openrouter» usa el proveedor nombrado SOLO para esta petición — la
  directiva se elimina de la pregunta y no se guarda nada; los
  proveedores no configurados se ignoran.
- **anulación dinámica por usuario** — el comando de voz «responde con
  openrouter» cambia QUÉ proveedor responde para ESTE usuario hasta que
  «usa el proveedor predeterminado» lo restablezca; el valor por defecto
  del dashboard queda intacto. El proveedor destino debe estar
  configurado en la pantalla de proveedor de IA (uno no configurado se
  rechaza, con mensaje localizado); la confirmación se pronuncia en el
  idioma actual.
- **proveedor fallback** — se usa cuando el principal no responde.

El agente solo recibe los tools que el rol del usuario actual permite
(ver [architecture.md](architecture.md) → flujo de aplicación).

## El fallback de chat

Un plugin puede exportar `chat(text, ctx)` — el PRIMER plugin activado que
lo haga se convierte en el fallback conversacional: responde toda petición
que no encaje con ningún tool (y todo caso en el que el proveedor LLM
configurado haya fallado). El plugin ollama es la implementación de
referencia. Devuelve `{reply, model?}` o `null` para declinar. Las
respuestas correctas de un proveedor REAL nunca se sustituyen — el fallback
solo rellena el hueco. Si el modelo del fallback también está caído, la
frase localizada de "no hay tool que encaje" queda como última línea de
defensa.

## Idioma de respuesta (i18n)

Todo texto que el core DEVUELVE a una persona — la respuesta del agente, las
frases de servicio ("Done", "Sorry: …") y el audio hablado — llega en el
idioma de la pregunta (`server/src/core/i18n.js`):

- la petición puede llevar un `language` explícito (BCP-47, "de"); si no, el
  idioma se detecta del propio texto de la pregunta (heurísticas de
  escritura: cirílico→ru; diacríticos y palabras de parada de
  español/alemán/polaco; inglés por defecto) — una pregunta de texto en
  ruso NO necesita parámetro de idioma para ser respondida en ruso con la
  voz piper russian-match;
- `t(lang, key, vars)` — catálogo de idioma → catálogo "en" → la propia
  clave. Claves incluidas: `DID_NOT_UNDERSTAND`, `NO_TOOL`, `DONE`,
  `SORRY_ERROR`, `TOOL_FAILED` (en, ru, es, de, pl, fr, nl — un idioma nuevo se
  añade como un bloque de catálogo nuevo; `server/tests/i18n.js` vela por
  la detección y los fallbacks);
- la voz de la respuesta sigue el MISMO idioma detectado (mapeo de idioma de
  los ajustes de voz);
- las respuestas libres del proveedor LLM se quedan en lo que el modelo
  responda (normalmente el idioma del usuario).

## Contexto de la conversación (preguntas de repetir/continuar)

El paso de decisión se ejecuta siempre con el diálogo reciente como mensajes
previos, de modo que "repeat the last message" / "¿qué dijiste sobre la
caldera?" conservan su contexto, tanto en el pipeline de texto como en el de
voz:

- los clientes de `/chat` llevan su propio historial consigo
  (`{mine, text}` — los últimos ~20 turnos; gana el historial del cliente);
- los clientes de `/voice` solo envían audio — el core mantiene una pequeña
  **memoria rodante por usuario** (últimos 12 intercambios, 6 h, en RAM) y
  recuerda cada intercambio por sí mismo; el prompt de decisión indica
  explícitamente al modelo que los mensajes previos están presentes, para
  que los modelos locales pequeños dejen de alegar que no tienen
  historial;
- el diálogo aplanado hace que los modelos locales pequeños repitan
  respuestas al pie de la letra — una pregunta de seguimiento
  ("¿cuál es la humedad allí?") continúa la misma conversación del tool.

## El comando "cambiar idioma" (idioma de sesión)

Un comando hablado cambia el idioma ACTUAL del pipeline para el usuario:
ES «cambia el idioma a español» — la misma forma de comando existe en cada
uno de los siete idiomas; se aceptan las formas "switch to …", los
nombres/códigos sueltos y «auto» (volver a la detección por grabación). La
correspondencia de triggers vive en `src/core/langCommand.js` (probada).

- Efecto: la preferencia se persiste en la base de datos (por id de
  usuario) — el usuario puede cambiar de idioma tantas veces como quiera.
  Toda petición chat/voice posterior de ese usuario la usa como idioma del
  pipeline: STT recibe la PISTA de idioma (transcripción precisa), las
  cadenas habladas y la voz de TTS la siguen.
- Prioridad: campo `language` explícito de la petición > idioma de sesión
  del usuario > detección por texto > suposición automática del STT.
- La confirmación se dice en el idioma NUEVO («De ahora en adelante
  respondo en español.»); los eventos
  `speech.language` van a los clientes. Nombre de idioma desconocido → la
  frase localizada de "no lo reconoció" y no cambia nada.
- Recomendación para hogares de un solo idioma principal: fija en su lugar
  el idioma del STT en los ajustes de voz ("change language" es mejor para
  hogares que realmente mezclan idiomas).

## i18n del dashboard

La interfaz de administración incluye el mismo conjunto de idiomas (en, ru,
es, de, pl, fr, nl). Las cadenas viven en un archivo,
`dashboard/src/lib/i18n.ts`; el idioma se autodetecta del locale del
navegador, un selector de override está al fondo de la barra lateral y
persiste en `localStorage 'holai_lang'`; las claves inexistentes caen al
inglés. `dashboard/tests/i18n-keys.mjs` garantiza que cada idioma cubra el
MISMO conjunto de claves. Las páginas de plugins incrustan el loader
compartido `src/plugin-ui-i18n.js` — detalles para autores de plugins:
[plugins-api.md](plugins-api.md).
