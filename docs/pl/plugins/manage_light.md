# manage_light — oświetlenie pomieszczeń

Minimalny plugin wzorcowy: narzędzie głos/tekst bez tras, UI ani
sidecarów. Jedno narzędzie, dwie akcje, przełączane pomieszczenia.

## Instalacja

Włączany/wyłączany z ekranu Plugins. Instalator pokazuje go jako
opcję 4 (po esphome, google_docs, cameras). Przełączanie świateł mapuje się
na to, co stanowi zaplecze gospodarstwa — dołączona implementacja wywołuje
zewnętrzne CLI (np. narzędzie zigbee/Light house), więc stos usług nie jest wymagany.

## Użycie

Przykłady głosowe:

- "turn on the lights in the kitchen"
- "Zgaś światło w sypialni"

Bezpośrednie API:

```text
POST /api/v1/tools/manage_light {"room": "kitchen", "action": "off"}
```

| parametr | wartości |
|---|---|
| `room` | nazwa pomieszczenia skonfigurowana w gospodarstwie („kitchen”, „bedroom”, …) |
| `action` | `on` / `off` |

Przykład manifestu używany w dokumentacjach i promptach agenta pokazuje
ten plugin — demonstruje on:

- minimalny `manifest.json` z enumem `action`
  ([../plugins-api.md](../plugins-api.md));
- kształtowanie wyniku `{success, message, data}`, cytowane przez agenta głosem;
- integrację child_process dla programów zewnętrznych (`exec`/`spawn`);
- zakres `devices:lights:write`, `minRole: user`
  ([../architecture.md](../architecture.md)).

## Rozwiązywanie problemów

- Narzędzie nieoferowane przez agenta → sprawdź, czy plugin jest włączony i
  czy rola użytkownika spełnia `minRole`; zaostrz opis manifestu, jeśli dopasowanie jest słabe.
- Światła nie reagują → zewnętrzny program skonfigurowany w pluginie
  musi istnieć w PATH kontenera rdzenia; przetestuj dokładne wywołanie ręcznie
  (`exec` loguje na stdout kontenera rdzenia).
