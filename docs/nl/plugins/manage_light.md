# manage_light — kamerverlichting

De minimale referentieplugin: een voice/text-tool zonder routes, UI of
sidecars. Eén tool, twee acties, schakelbare kamers.

## Installatie

In-/uitschakelen vanaf het Plugins-scherm. Het installatieprogramma legt
hem bloot als optie 4 (na esphome, google_docs, cameras). Schakelen van
lampen mapt op wat het huishoudelijke backend ook is — de meegeleverde
implementatie schaalt uit naar een externe CLI (bijv. een zigbee/Light
house-tool), dus er is geen servicestack nodig.

## Gebruik

Voice-voorbeelden:

- "turn on the lights in the kitchen"
- "Doe de slaapkamerlamp uit"

Directe API:

```text
POST /api/v1/tools/manage_light {"room": "kitchen", "action": "off"}
```

| parameter | waarden |
|---|---|
| `room` | naam van de kamer zoals geconfigureerd in het huishouden ("kitchen", "bedroom", …) |
| `action` | `on` / `off` |

Het manifest-voorbeeld dat in de documentatie en de agent-prompts wordt
gebruikt, is deze plugin — hij demonstreert:

- een minimale `manifest.json` met een `action`-enum
  ([../plugins-api.md](../plugins-api.md));
- het vormgeven van `{success, message, data}` die de agent per voice
  quoteet;
- child_process-integratie voor uitvoerbare bestanden van derden
  (`exec`/`spawn`);
- scope `devices:lights:write`, `minRole: user`
  ([../architecture.md](../architecture.md)).

## Troubleshooting

- Tool niet door de agent aangeboden → controleer of de plugin is
  ingeschakeld en of de rol van de gebruiker voldoet aan `minRole`;
  maak de manifest-omschrijving scherper als de matching tegenzit.
- Lampen reageren niet → het externe uitvoerbare bestand dat in de plugin
  is geconfigureerd, moet in de PATH van de core-container bestaan; test de
  exacte aanroep handmatig (`exec` logt naar de stdout van de
  core-container).
