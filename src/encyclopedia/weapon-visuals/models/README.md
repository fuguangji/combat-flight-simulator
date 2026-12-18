# Editable missile visual assets

Save the JSON exported by the missile appearance editor in this directory as:

`<weapon-id>.json`

For example:

`src/encyclopedia/weapon-visuals/models/stellarine17.json`

The file must be the complete `missile-visual v1` envelope emitted by the editor:

```json
{
  "kind": "missile-visual",
  "version": 1,
  "id": "stellarine17",
  "visual": {
    "version": 2,
    "name": "Stellarine-17",
    "components": [{ "id": "missile-root", "name": "外觀主體" }],
    "parts": []
  }
}
```

Keep the `id` equal to the equipment ID in `src/combat/weapons.json`. The sibling file
`src/encyclopedia/weapon-visuals/<id>.json` is a separate art-direction/palette preset;
do not overwrite it with the editor export.

When a matching model file exists, the shared encyclopedia and loadout model factory uses
this editable visual asset instead of the procedural fallback. Without one, it keeps using
the procedural model. All contents in this directory are appearance-only: mesh geometry,
materials, component hierarchy, cosmetic animation, and optional stylized exhaust visuals.
