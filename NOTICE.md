# Notice

## Origin and license

ComfyUI-FilmHouse is derived from **Orion4D_FXMax** by Philippe Joye
(<https://github.com/orion4d/Orion4D_FXMax>, MIT License). The work began from that project's last
commit, `7048e84`, of 2026-06-09, and has been reworked since: new processing engines, a redesigned
built-in editor and a new test suite.

[LICENSE](LICENSE) keeps the original copyright line and permission notice unchanged and adds the
copyright line of this work below the original one; the permission notice covers both.

## Upgrading from the upstream package

ComfyUI-FilmHouse uses its own names for every node, route and folder, so it installs next to the
upstream package without a clash. Workflows saved with the upstream package are **not converted**. They open with the usual "missing nodes" report, and you replace
each missing node by hand. Nothing is lost: inputs, outputs and widget names are unchanged, so the links
reconnect one for one.

### Node names

| Old node ID | New node ID | New display name |
| --- | --- | --- |
| `Orion4D_FXMax` | `FilmHouse_Sharpness` | FilmHouse · Sharpness |
| `Orion4D_FXMax_Clarity` | `FilmHouse_Clarity` | FilmHouse · Clarity |
| `Orion4D_FXMax_Texture` | `FilmHouse_Texture` | FilmHouse · Texture |
| `Orion4D_FXMax_SmartSharpen` | `FilmHouse_SmartSharpen` | FilmHouse · Smart Sharpen |
| `Orion4D_FXMax_UnsharpMask` | `FilmHouse_UnsharpMask` | FilmHouse · Unsharp Mask |
| `Orion4D_FXMax_HighPass` | `FilmHouse_HighPass` | FilmHouse · High Pass |
| `Orion4D_FXMax_ChannelMixer` | `FilmHouse_ChannelMixer` | FilmHouse · Channel Mixer |
| `Orion4D_FXMax_ColorBalance` | `FilmHouse_ColorBalance` | FilmHouse · Color Balance |
| `Orion4D_FXMax_CSSFilters` | `FilmHouse_CSSFilters` | FilmHouse · CSS Filters |
| `Orion4D_FXMax_DCTLToneMapper` | `FilmHouse_DCTLToneMapper` | FilmHouse · DCTL Tone Mapper |
| `Orion4D_FXMax_HSL` | `FilmHouse_HSL` | FilmHouse · HSL |
| `Orion4D_FXMax_Matrix3x3` | `FilmHouse_Matrix3x3` | FilmHouse · Matrix 3x3 |
| `Orion4D_FXMax_PhotoFilter` | `FilmHouse_PhotoFilter` | FilmHouse · Photo Filter |
| `Orion4D_FXMax_Vibrance` | `FilmHouse_Vibrance` | FilmHouse · Vibrance |
| `Orion4D_FXMax_Curves` | `FilmHouse_Curves` | FilmHouse · Curves |
| `Orion4D_FXMax_FilmGrain` | `FilmHouse_FilmGrain` | FilmHouse · Film Grain |

To replace a node: add the new node from the table, connect its inputs and outputs as before, delete the
missing one, and choose the preset again. Settings are not carried over, because the saved settings of a
node belong to its old type.

### API-format prompts

A prompt saved in API format names each node by its `class_type`. Replace every old node ID by its new
one, using the table above. A prompt that still names an old ID is refused: ComfyUI reports that the node
was not found.

### Presets

Your own presets are never moved or deleted. An upstream install keeps its presets as `.json` files in the
`presets/` folders of its own package folder. Copy the files you want into the matching folders of
`<ComfyUI user directory>/default/filmhouse/presets/`, which has one folder per node type. The upstream
Sharpness folder, `Sharpness_SharpnessMax`, is `Sharpness_Sharpness` here.

A preset file is plain JSON of settings, so a copied file works as it is.

### Going back

Installing ComfyUI-FilmHouse changes no other node pack and rewrites no workflow. It adds its own package
folder to `custom_nodes` and, on first use, its preset folder in the ComfyUI user directory
(`default/filmhouse/`, with a copy of the bundled presets and a small marker file). To go back, disable or
remove the ComfyUI-FilmHouse folder from `custom_nodes`, and keep or reinstall the package you used before.
The preset folder and your presets stay where they are until you delete them. The workflows you saved with
the upstream package open as they did, because ComfyUI-FilmHouse never rewrote them.
