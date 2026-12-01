# esphome — aprovisionamiento de dispositivos desde el navegador

Incorporar hardware ESP nuevo al hogar debe ser posible **sin SSH ni línea
de comandos**: el usuario compila/flashea su placa ESP y la conecta como un
dispositivo de primera clase. El plugin esphome es el ejemplo de referencia
de un plugin que no es código del core y que trae su propia página de
administración.

## Instalación

- Selecciona el plugin en el instalador; la página de administración queda
  disponible en `#/pui/esphome` de inmediato.
- Opcional: el **servicio de compilación local** (~+2 GB — CLI de esphome o
  el contenedor ligero `esphome-build`):

  ```sh
  docker compose --profile flash up -d
  ```

  o pon `ESPHOME_CMD` (pantalla de variables de env) apuntando a un CLI de
  esphome instalado en local (`pip install esphome`). Sin nada de esto
  configurado, el botón "Compile & flash" se explica por sí mismo.

## Qué contiene el plugin

- **Configuraciones predefinidas** — configs YAML listas para flashear para
  roles holai populares (satélite de voz, luz de relé, sensor de clima).
  Cada preset tiene nombre, descripción y el código YAML; los presets son de
  solo lectura.
- Pantalla de **biblioteca de configuraciones**:
  1. Elige una configuración predefinida (o custom) — ve el código + descripción.
  2. **Editar** — abrir una config *predefinida* para editar siempre crea
     una **copia nueva** (entrada custom); las configs *custom* se editan en
     el sitio.
  3. **Borrar** configuraciones custom (los presets no se pueden borrar).
  4. **Descargar** el YAML como archivo.
  5. **Instalar en un dispositivo** — ver abajo.
- Las configuraciones custom se guardan en la **base central** (fila
  `plugin-esphome-configs` vía `ctx.sqlStore`, sobrevive a las
  actualizaciones del plugin), nunca dentro de la carpeta del plugin.

## Instalación en un dispositivo

La UI del plugin muestra **dos botones de instalación** por configuración;
ambos mantienen el "mínimo de acciones del usuario" — todo ocurre en el
navegador desde el dashboard:

| Botón | Requisito | Cómo funciona |
|--------|-------------|--------------|
| **Install via ESPHome Web** (por defecto) | ninguno (navegador + internet) | Abre el servicio de flasheo alojado web.esphome.io — conecta el dispositivo por USB, Web Serial lo flashea |
| **Compile & flash** (opcional) | un compilador configurado vía variables de env | El plugin compila **en el servidor**, sirve los artefactos con un manifest de ESP Web Tools y la página muestra el asistente de flasheo nativo |

El backend de compilación directa es deliberadamente opcional (el toolchain
de esphome es una descarga de ~2 GB que se usa con poca frecuencia).

Endpoints de compilación (solo admin): `POST /api/v1/plugins/esphome/build/:id`,
`GET /api/v1/plugins/esphome/build/:id/manifest` (manifest de ESP Web Tools),
`GET .../parts/:file` — los artefactos se copian al directorio de datos del
plugin, de modo que durante el flasheo el navegador solo habla con el core.

## Alcance y seguridad

- El plugin nunca habla con un dispositivo real por sí mismo; el
  **navegador** es el flasheador (Web Serial). Sin operaciones peligrosas
  desde el lado del servidor.
- Las rutas de escritura/borrado de configs requieren `admin`; la parte del
  tool de voz solo puede leer (el agente puede responder "qué configs de
  dispositivos tenemos").
