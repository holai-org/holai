# manage_light — iluminación de habitaciones

El plugin de referencia mínimo: un tool de voz/texto sin rutas, UI ni
sidecars. Un tool, dos acciones, habitaciones conmutables.

## Instalación

Activar/desactivar desde la pantalla Plugins. El instalador lo muestra como
la opción 4 (tras esphome, google_docs, cameras). El conmutado de luces se
mapea a cualquiera que sea el backend del hogar — la implementación incluida
reparte el trabajo a un CLI externo (p. ej. una herramienta
zigbee/Light house), así que no se requiere ninguna pila de servicios.

## Uso

Ejemplos de voz:

- "turn on the lights in the kitchen"
- "Apaga la luz del dormitorio"

API directa:

```text
POST /api/v1/tools/manage_light {"room": "kitchen", "action": "off"}
```

| parámetro | valores |
|---|---|
| `room` | nombre de la habitación tal como está configurado en el hogar ("kitchen", "bedroom", …) |
| `action` | `on` / `off` |

El ejemplo de manifest usado en la documentación y en los prompts del agente
es este plugin — demuestra:

- un `manifest.json` mínimo con un enum `action`
  ([../plugins-api.md](../plugins-api.md));
- el conformado del resultado `{success, message, data}` que el agente cita
  por voz;
- integración child_process para ejecutables de terceros (`exec`/`spawn`);
- scope `devices:lights:write`, `minRole: user`
  ([../architecture.md](../architecture.md)).

## Resolución de problemas

- El agente no ofrece el tool → comprueba que el plugin esté activado y que
  el rol del usuario satisfaga el `minRole`; afila la descripción del
  manifest si el matching es pobre.
- Las luces no reaccionan → el ejecutable externo configurado en el plugin
  debe existir en el PATH del contenedor del core; prueba la llamada exacta
  a mano (los logs de `exec` van al stdout del contenedor del core).
