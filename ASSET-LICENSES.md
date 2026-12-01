# Audio asset licences

The runtime engine ambience currently streams these effects from SFXMint. The source pages identify each file as **CC0 1.0**, including commercial use and modification without required attribution.

| Runtime use | Asset | Source page | Direct audio |
|---|---|---|---|
| Continuous jet-engine loop | Running Jet Engine 02 | https://sfxmint.com/sounds/jet-engine-02 | https://sfxmint.com/dl/jet-engine-02.wav |
| Engine spool-up cue | Turbine Spin-Up Jet Engine 03 | https://sfxmint.com/sounds/jet-engine-03 | https://sfxmint.com/dl/jet-engine-03.mp3 |
| Afterburner transition cue | Afterburner Jet Engine 01 | https://sfxmint.com/sounds/jet-engine-01 | https://sfxmint.com/dl/jet-engine-01.mp3 |

## Licence

- Licence: [Creative Commons CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/)
- Commercial use: permitted by the source-page licence statements.
- Modification and redistribution: permitted.
- Attribution: not required; source links are retained here for provenance.

## Hosting note

These files are currently loaded from the source host rather than vendored into this repository. This keeps the repository lightweight, but runtime playback depends on the host remaining available. Before a public release, consider downloading the exact CC0 files into a local `public/audio/` directory and retaining this licence record alongside them.

## Procedural environmental audio

The coastline surf, airport-ground urban ambience, aircraft sonic-boom cue and collision/landing transients are synthesized at runtime with the Web Audio API. They do not use third-party audio files. Spatial levels are based on terrain water/shore proximity, runway-facility distance and altitude; the canopy applies additional attenuation and low-pass filtering. The current world does not yet contain authored city districts, so the urban ambience is localized around airport facility zones rather than a dedicated city street network.

## Procedural combat and cockpit audio

`src/ui/combatAudio.ts` synthesizes all weapon and cockpit cues at runtime with the Web Audio API (oscillators and filtered noise): missile launch and motor, radar lock tone, cannon fire, bullet/missile hits, target explosions, weapon-denied buzz, landing-gear and canopy actuation, weapon/contact selection, autopilot engage/disconnect and UI button clicks. No third-party audio files are used.
