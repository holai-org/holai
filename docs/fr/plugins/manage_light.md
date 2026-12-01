# manage_light — éclairage des pièces

Le plugin de référence minimal : un tool voix/texte sans routes, UI ni
sidecars. Un tool, deux actions, pièces commutables.

## Installation

Activé/désactivé depuis l'écran Plugins. L'installateur le propose comme
option 4 (après esphome, google_docs, cameras). La commutation de la
lumière mappe vers ce qu'est le backend du foyer — l'implémentation
bundlée délègue à un CLI externe (p. ex. un tool zigbee/Light house),
aucune pile de services n'est donc requise.

## Utilisation

Exemples de voix :

- "turn on the lights in the kitchen"
- "Éteins la lumière de la chambre"

API directe :

```text
POST /api/v1/tools/manage_light {"room": "kitchen", "action": "off"}
```

| paramètre | valeurs |
|---|---|
| `room` | nom de la pièce tel que configuré dans le foyer (« kitchen », « bedroom », …) |
| `action` | `on` / `off` |

L'exemple de manifest utilisé dans la documentation et dans les prompts
de l'agent est ce plugin — il démontre :

- un `manifest.json` minimal avec un enum `action`
  ([../plugins-api.md](../plugins-api.md)) ;
- la mise en forme `{success, message, data}` du résultat que l'agent
  cite par la voix ;
- l'intégration child_process pour des exécutables tiers
  (`exec`/`spawn`) ;
- le scope `devices:lights:write`, `minRole: user`
  ([../architecture.md](../architecture.md)).

## Résolution des problèmes

- Tool non proposé par l'agent → vérifiez que le plugin est activé et que
  le rôle de l'utilisateur satisfait `minRole` ; aiguisez la description
  du manifest si la correspondance est mauvaise.
- Les lumières ne réagissent pas → l'exécutable externe configuré dans le
  plugin doit exister dans le PATH du conteneur du core ; testez l'appel
  exact à la main (`exec` journalise sur le stdout du conteneur du core).
