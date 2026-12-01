# manage_light — Raumbeleuchtung

Das minimalistische Referenz-Plugin: ein Voice-/Text-Tool ohne Routen, UI
oder Sidecars. Ein Tool, zwei Aktionen, schaltbare Räume.

## Installation

Aktiviert/Deaktiviert aus dem Plugins-Screen. Der Installer listet es als
Option 4 (nach esphome, google_docs, cameras). Das Licht-Schalten mappt auf
was auch immer das Backend des Haushalts ist — die mitgelieferte
Implementierung ruft eine externe CLI auf (z. B. ein zigbee/Light house
Tool), so dass kein Service-Stack nötig ist.

## Verwendung

Voice-Beispiele:

- "turn on the lights in the kitchen"
- "Mach das Licht im Schlafzimmer aus"

Direkte API:

```text
POST /api/v1/tools/manage_light {"room": "kitchen", "action": "off"}
```

| Parameter | Werte |
|---|---|
| `room` | Raumname, wie im Haushalt konfiguriert („kitchen", „bedroom", …) |
| `action` | `on` / `off` |

Das Manifest-Beispiel, das in der Dokumentation und den Agent-Prompts
genutzt wird, ist dieses Plugin — es demonstriert:

- eine minimale `manifest.json` mit einem `action`-Enum
  ([../plugins-api.md](../plugins-api.md));
- die `{success, message, data}`-Ergebnisform, die der Agent per Stimme
  zitiert;
- child_process-Integration für externe Programme (`exec`/`spawn`);
- Scope `devices:lights:write`, `minRole: user`
  ([../architecture.md](../architecture.md)).

## Fehlerbehebung

- Das Tool wird dem Agent nicht angeboten → prüfe, dass das Plugin
  aktiviert ist und die Rolle des Nutzers `minRole` erfüllt; schärfe die
  Manifest-Beschreibung, wenn das Matching schwach ist.
- Die Lichter reagieren nicht → das im Plugin konfigurierte externe
  Programm muss im PATH des Core-Containers existieren; teste den exakten
  Aufruf von Hand (`exec` loggt auf den stdout des Core-Containers).
