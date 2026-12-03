# 🎨 PortraitForge

**Re-style a whole game's character portraits with Stable Diffusion — and ship them as an HD texture pack.**

PortraitForge drives a local [ComfyUI](https://github.com/comfyanonymous/ComfyUI) (SDXL img2img + ControlNet) to regenerate every character portrait of a game in the art styles of your choice, then helps you *curate* the results: compare, select, and export straight into a texture-replacement pack. Built for retro-game HD packs (PSX-era portraits → 1024px art), usable for any folder of portraits.

![PortraitForge](docs/screenshot.png)
*Shown with user-configured styles on a Xenogears HD pack — game art © its owners; no game assets are included in this repository.*

## Features

**Generation**
- SDXL **img2img + ControlNet union** keeps each character's pose and silhouette while fully changing the art style.
- **Styles are plain JSON** (`styles.example.json` ships with 8 generic styles — manga 90s, ligne claire, watercolor, comics…). Add your own LoRAs and prompts in your local `styles.json`.
- **Auto-tagging** (WD ViT tagger, ONNX, CPU): hair/eye color, glasses, helmets… are detected per character and injected into every prompt, so a blond stays blond in every style. Per-character sex/custom tags.
- **Transparent portraits handled end to end**: ISNet-anime matting removes the white halo around regenerated characters; output keeps clean alpha.
- **Any aspect ratio**: full-body sprites generate at their native ratio (long side = your resolution setting), never squashed to a square.
- **Per-image framing**: each texture is auto-detected as *bust*, *three-quarter* (cut below the knees) or *full body* (opaque-area shape + tagger) and prompted accordingly — overridable per character, with an optional per-game prompt suffix.
- **Per-image outline**: *strict* keeps the result inside the original silhouette (assembled sprites), *margin* allows a slight overflow, *free* keeps the whole new drawing anywhere inside the texture frame (illustrations whose proportions change with the style). Set per character in the Qualification tab, with a per-game default and a one-off override when regenerating.
- **Character qualification tab**: sex, framing, gaze (camera / ahead / free text) and outline per character, plus editable auto tags — with a live preview of the exact prompt sent for each generation.
- Generation **queue with live progress and ETA**, FIFO order, priority button, **persistent across crashes**, and a **ComfyUI watchdog** that relaunches the backend if it dies.
- Every PNG stores its **full generation parameters** — one click re-runs any image with its exact settings (or tweaked).

**Curation**
- Matrix views (characters × styles), per-style browsing, a **global pick** per character, completion tracking and a "to do" filter.
- **Filters** combine across every view: sex, "to do", "with images", a name search (e.g. `Kisaragi`) and, for games whose toolkit tells where textures come from, the image kind (portraits / sprites / illustrations). Bulk "generate missing" and "generate X of each" only target the filtered characters.
- Artist columns sorted by name or in a custom drag-and-drop order (Options > Artists).
- Zoomable comparison lightbox with dense A/B/C/D mode, background switcher, keyboard-driven triage.
- **Undo-able deletes** (trash + Ctrl+Z), custom drag-and-drop ordering, multi-game support.
- **Export**: selected images are resized to each original texture's exact size and installed into your texture pack folder, with automatic backup of the pack's originals.

## Requirements

- Windows, Python 3.10+ (only **Pillow** is required for the app; `onnxruntime` + `numpy` for auto-tagging/matting, downloaded models fetch on first use)
- A working **ComfyUI** install with: an SDXL checkpoint (or two — Pony-style and Illustrious-style defaults are referenced in the config) and `controlnet-union-sdxl-promax`

## Quick start

```bash
git clone https://github.com/hypedigger/PortraitForge.git
cd PortraitForge
powershell -ExecutionPolicy Bypass -File install.ps1
```

(or manually: `pip install -r requirements.txt`)

1. Edit `launch_config.json` so `python` and `comfy_main` point at your ComfyUI install.
2. Put your game's original portraits (PNG) in `<work_dir>/_originals/` — the app asks for the work directory on first run (🎮 button).
3. Run `launch.ps1` (starts ComfyUI headless + the app) or `python app.py`, then open **http://127.0.0.1:8777**.
4. Pick a style → *Générer les manquants* → triage → *Exporter*.

Your personal files (`styles.json`, `app_settings.json`, `games.json`, generated images) stay local and are never committed.

## Games that are not a flat texture pack (external exporter)

Some emulators have no texture-replacement folder: the textures live inside the game's own archives
and a mod has to be rebuilt. PortraitForge supports this through an **external exporter** declared on the
game in `games.json` (edit the file by hand, the 🎮 dialog only knows flat packs):

```json
{
 "id": "sentinels13", "name": "13 Sentinels: Aegis Rim (Switch)",
 "work_dir": "D:\\mods\\13sentinels\\pf_work", "pack_dir": "",
 "exporter": {"type": "cpk_mod",
              "toolkit_dir": "D:\\mods\\13sentinels_texmod",
              "export_dir":  "D:\\mods\\13sentinels_texmod\\export",
              "import_dir":  "D:\\mods\\13sentinels_texmod\\import",
              "load_dir":    "%APPDATA%\\eden\\load",
              "mod_name":    "My 13S textures",
              "texconv":     ""}
}
```

With a `cpk_mod` exporter, *Exporter* and *Restaurer les portraits d'origine* no longer copy files into a
pack folder: each chosen image is resized to its texture's exact size, dropped into the toolkit's `import/`
folder at the path recorded for that texture, and the toolkit's `import_mod.py` rebuilds the game archive as a
LayeredFS mod (Eden / Ryujinx / Atmosphère). The rebuild can take a few minutes: a waiting overlay shows the
current phase (images, poses split back into the textures, mod rebuild), the toolkit's last output line and
the elapsed time (`/api/export_progress`); the last lines are shown in the browser console if it fails.
A portrait set to 🚫 (nothing sent) is not only skipped: anything previously installed for it is removed from
the mod at the next export. Textures that the game stores several times (language archives) are all
updated at once. The destination of such a game is the mod folder (`<load_dir>\<title id>\<mod_name>\romfs`):
it is shown on the game card and in *Options → Chemins*, where the emulator's `load` folder and the mod name
can be changed (an already built mod is moved along); *📂 Pack* opens it.

The work directory is produced by the toolkit (`make_workdir.py`): `_originals/` holds flat copies of the
textures you want to restyle and `_originals/_sources.json` maps each file back to the archive. The toolkit
for *13 Sentinels: Aegis Rim* (Switch) is a separate project (NSP → CPK → FTEX/BC7 textures → PNG and back).

**Regions.** A `"type": "region"` source is a sprite cut out of a larger texture (toolkit's
`make_region_workdir.py`). The original is the sprite padded to a square; on export the chosen image is
cropped and pasted back at the sprite's rectangle, alpha kept, and several regions of one texture accumulate.
Sprites that only make sense in context (the mouth and eye variants of 13 Sentinels' cockpit portraits) are
better handled as poses rendered from the game's layout file (toolkit's `make_cockpit_workdir.py`).

**Character poses.** The same exporter also accepts *pose* sources (entries with `"type": "pose"` in
`_originals/_sources.json`, produced by the toolkit's `make_pose_workdir.py`): the original is a rendered pose of an
animated character, padded to a square. On export the chosen image is cropped back to the pose and stored as
`<pose>_mod.png`; the rebuild then splits every modified pose of that character back into its texture atlases
(cumulatively, through the toolkit's `restyle_chain.py`) before rebuilding the mod. Pick a dozen or two poses per
character: a single pose only covers the pieces visible in it.

**Assembled illustrations (meshes).** A `"type": "mesh"` source (toolkit's `make_mesh_workdir.py`) is an
illustration whose texture holds scattered pieces put together by a small 2.5D mesh (13 Sentinels'
`CharacterStand` character sheets). The original is the assembled render, padded to a square; on export the
chosen image is cropped back and the rebuild writes every visible triangle back into the texture (toolkit's
`fmd.py split`, original alpha kept).

Optional per-game key `"portrait_filter": "any"` lists non-square textures too (they are squashed to a
square for generation and restored to their size on export).

Run a second instance on another port with `python app.py --port 8790`.

## Notes

- The UI is currently in French; contributions welcome.
- Style presets are deliberately **generic** (medium/era descriptors, no artist names). What you put in your own `styles.json` is up to you.
- This tool generates images from textures you supply. Respect the rights of game and artwork owners when distributing packs.

## Support

If PortraitForge powers your texture pack:

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/hypedigger)

Inside the app, a small **☕ Support** link sits at the bottom of the Options panel and of the keyboard-shortcuts help. A gentle reminder also pops up on the 10th launch and then every 100 launches; tick "Don't ask me again" to turn it off for good (stored as `support_optout` in `app_settings.json`, next to the `usage_count` launch counter).

## License

[MIT](LICENSE)
