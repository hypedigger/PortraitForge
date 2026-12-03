# -*- coding: utf-8 -*-
"""Bibliotheque commune : portraits Xenogears -> styles d'artistes via ComfyUI API."""
import io
import json
import mimetypes
import os
import random
import sqlite3
import time
import urllib.request
import urllib.parse
import uuid

from PIL import Image

import exporters

APP_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_PROJECT_DIR = os.path.dirname(APP_DIR)
GAMES_FILE = os.path.join(APP_DIR, "games.json")


def _default_games():
    return {"current": "xenogears",
            "games": [{"id": "xenogears", "name": "Xenogears",
                       "work_dir": DEFAULT_PROJECT_DIR,
                       "pack_dir": os.path.join(
                           os.path.dirname(DEFAULT_PROJECT_DIR),
                           "Xenogears_PW_CD1_HD-texture-replacements")}]}


def load_games():
    if os.path.exists(GAMES_FILE):
        with open(GAMES_FILE, "r", encoding="utf-8") as f:
            return json.load(f)
    g = _default_games()
    save_games(g)
    return g


def save_games(g):
    with open(GAMES_FILE, "w", encoding="utf-8") as f:
        json.dump(g, f, indent=1, ensure_ascii=False)


def current_game():
    g = load_games()
    for game in g["games"]:
        if game["id"] == g.get("current"):
            return game
    return g["games"][0]


def game_destination(game):
    """Ou vont les images exportees : le pack de textures, ou le dossier du mod
    pour un jeu a exporteur externe (cle "exporter" de games.json)."""
    ext = exporters.get_exporter(game)
    if ext is not None:
        return ext.destination
    return game.get("pack_dir") or ""


def set_game(game):
    """Pointe toute la bibliotheque sur un jeu (repertoires + fichiers d'etat).

    Le repertoire de travail doit contenir _originals\\ ; l'etat (selections,
    sexes, tags...) vit dans <work_dir>\\_appdata\\.
    """
    global PROJECT_DIR, ORIGINALS_DIR, STYLIZED_DIR, EXPORT_DIR, PACK_DIR, \
        PACK_BACKUP_DIR, SELECTIONS_FILE, EXCLUDED_FILE, META_FILE, \
        TAGS_FILE, FINAL_FILE, ORDER_FILE, WORDS_FILE, STATE_DB, \
        EXPORTER, PORTRAIT_FILTER
    PROJECT_DIR = game["work_dir"]
    ORIGINALS_DIR = os.path.join(PROJECT_DIR, "_originals")
    STYLIZED_DIR = os.path.join(PROJECT_DIR, "stylized")
    EXPORT_DIR = os.path.join(PROJECT_DIR, "_selected")
    PACK_DIR = game.get("pack_dir") or ""
    PACK_BACKUP_DIR = os.path.join(PROJECT_DIR, "_pack_backup")
    state = os.path.join(PROJECT_DIR, "_appdata")
    try:
        os.makedirs(state, exist_ok=True)
    except OSError:
        pass
    SELECTIONS_FILE = os.path.join(state, "selections.json")
    EXCLUDED_FILE = os.path.join(state, "excluded.json")
    META_FILE = os.path.join(state, "portrait_meta.json")
    TAGS_FILE = os.path.join(state, "portrait_tags.json")
    FINAL_FILE = os.path.join(state, "final_selections.json")
    ORDER_FILE = os.path.join(state, "portrait_order.json")
    WORDS_FILE = os.path.join(state, "portrait_words.json")
    STATE_DB = os.path.join(state, "state.db")
    EXPORTER = exporters.get_exporter(game)  # exporteur externe (mod CPK...) ou None
    PORTRAIT_FILTER = game.get("portrait_filter", "square")  # "any" : textures non carrees aussi


set_game(current_game())


# ------------------------------------------------- etat en SQLite (atomique)
# Chaque domaine d'etat (selections, meta, final...) est un blob JSON dans
# _appdata/state.db : ecritures atomiques (transaction + WAL), un seul fichier,
# plus de JSON corruptible en cas de crash pendant une sauvegarde.
# Exception : portrait_tags.json reste un fichier (ecrit par tagger.py, un
# process externe). Migration automatique des anciens JSON au premier acces
# (l'original est conserve en <nom>.pre-sqlite.bak).

def _state_db():
    con = sqlite3.connect(STATE_DB, timeout=10)
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("CREATE TABLE IF NOT EXISTS state "
                "(name TEXT PRIMARY KEY, v TEXT NOT NULL)")
    return con


def _state_load(name, json_file, default):
    try:
        with _state_db() as con:
            row = con.execute("SELECT v FROM state WHERE name=?",
                              (name,)).fetchone()
        if row is not None:
            return json.loads(row[0])
    except sqlite3.Error:
        pass
    if json_file and os.path.exists(json_file):
        # premiere ouverture : migration de l'ancien fichier JSON
        with open(json_file, "r", encoding="utf-8") as f:
            data = json.load(f)
        _state_save(name, data)
        try:
            os.replace(json_file, json_file + ".pre-sqlite.bak")
        except OSError:
            pass
        return data
    return default


def _state_save(name, data):
    with _state_db() as con:
        con.execute("INSERT INTO state(name, v) VALUES(?, ?) "
                    "ON CONFLICT(name) DO UPDATE SET v=excluded.v",
                    (name, json.dumps(data, ensure_ascii=False)))


COMFY_URL = os.environ.get("COMFY_URL", "http://127.0.0.1:8188")
CONTROLNET_NAME_HINT = "controlnet-union-sdxl-promax"
MIN_PORTRAIT_SIZE = 256  # ignore les textures d'UI (bandeaux, icones)


def load_styles():
    # styles.json est personnel (non versionne) ; a defaut, les styles
    # generiques livres avec l'app (styles.example.json) sont utilises.
    path = os.path.join(APP_DIR, "styles.json")
    if not os.path.exists(path):
        path = os.path.join(APP_DIR, "styles.example.json")
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


APP_SETTINGS_FILE = os.path.join(APP_DIR, "app_settings.json")


def load_app_settings():
    """Reglages globaux de l'app (utilises comme overrides de generation)."""
    try:
        with open(APP_SETTINGS_FILE, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def list_portraits():
    """PNG carres >= MIN_PORTRAIT_SIZE dans _originals (les vrais portraits).

    Tries par date de modification du fichier original : les variantes d'un
    meme personnage (dumpees a la suite) restent groupees.
    """
    items = []
    for name in os.listdir(ORIGINALS_DIR):
        if not name.lower().endswith(".png"):
            continue
        path = os.path.join(ORIGINALS_DIR, name)
        try:
            with Image.open(path) as im:
                w, h = im.size
        except Exception:
            continue
        if min(w, h) >= MIN_PORTRAIT_SIZE and (w == h or PORTRAIT_FILTER == "any"):
            items.append({"name": name, "stem": os.path.splitext(name)[0],
                          "path": path, "width": w, "height": h,
                          "mtime": os.path.getmtime(path)})
    s = load_app_settings()
    mode = s.get("sort_portraits", "date")

    def apply(crit):
        if crit in ("name", "nom"):
            items.sort(key=lambda x: x["name"].lower())
        elif crit == "custom":
            order = {st: i for i, st in enumerate(load_order())}
            items.sort(key=lambda x: order.get(x["stem"], 10**9))
        # 'date' = ordre de base, deja applique

    items.sort(key=lambda x: (x["mtime"], x["name"]))  # base : date de creation
    if mode == "sexe":
        # tri secondaire a l'interieur de chaque groupe de sexe (tris stables)
        apply(s.get("sort_secondary", "date"))
        meta = load_portrait_meta()
        rank = {"male": 0, "female": 1, "other": 2}
        items.sort(key=lambda x: rank.get(
            (meta.get(x["stem"]) or {}).get("sex") or "male", 0))
    else:
        apply(mode)
    return items


# ---------------------------------------------------------------- ComfyUI API

def _get_json(url_path):
    with urllib.request.urlopen(COMFY_URL + url_path, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))


def comfy_alive():
    try:
        _get_json("/system_stats")
        return True
    except Exception:
        return False


def comfy_interrupt():
    """Interrompt la generation en cours dans ComfyUI et vide sa file
    (avant de retenter un job bloque, pour ne pas l'empiler en double)."""
    for path, body in (("/interrupt", b"{}"), ("/queue", b'{"clear": true}')):
        try:
            req = urllib.request.Request(COMFY_URL + path, data=body,
                                         headers={"Content-Type": "application/json"})
            urllib.request.urlopen(req, timeout=10).close()
        except Exception:
            pass


_model_cache = {}


def resolve_model(folder, basename):
    """Retrouve le nom exact (avec sous-dossier) d'un modele pour ComfyUI."""
    if folder not in _model_cache:
        _model_cache[folder] = _get_json("/models/" + folder)
    for full in _model_cache[folder]:
        if os.path.basename(full).lower() == basename.lower():
            return full
    for full in _model_cache[folder]:
        if basename.lower() in full.lower():
            return full
    raise FileNotFoundError("Introuvable dans ComfyUI %s : %s" % (folder, basename))


def upload_image(pil_image, name):
    """Upload une image RGB dans l'input de ComfyUI (multipart)."""
    buf = io.BytesIO()
    pil_image.save(buf, format="PNG")
    data = buf.getvalue()
    boundary = uuid.uuid4().hex
    body = io.BytesIO()
    body.write(("--%s\r\n" % boundary).encode())
    body.write(('Content-Disposition: form-data; name="image"; filename="%s"\r\n' % name).encode())
    body.write(b"Content-Type: image/png\r\n\r\n")
    body.write(data)
    body.write(("\r\n--%s\r\n" % boundary).encode())
    body.write(b'Content-Disposition: form-data; name="overwrite"\r\n\r\ntrue')
    body.write(("\r\n--%s--\r\n" % boundary).encode())
    req = urllib.request.Request(
        COMFY_URL + "/upload/image", data=body.getvalue(),
        headers={"Content-Type": "multipart/form-data; boundary=%s" % boundary})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode("utf-8"))["name"]


def make_lineart(rgb_image):
    """Carte de traits (lignes blanches sur fond noir) calculee localement,
    facon lineart anime — pas besoin de custom node ComfyUI."""
    import numpy as np
    from PIL import ImageFilter
    g = rgb_image.convert("L")
    blur = g.filter(ImageFilter.GaussianBlur(2))
    a = np.asarray(g, dtype=np.int16)
    b = np.asarray(blur, dtype=np.int16)
    diff = np.clip((b - a) * 4, 0, 255).astype(np.uint8)
    return Image.fromarray(diff, "L").convert("RGB")


def build_workflow(cfgset, image_name, seed, control_name=None):
    """Workflow img2img + ControlNet union au format API.

    control_name : image de controle deja uploadee (lineart) ; sinon Canny
    est calcule cote ComfyUI.
    """
    wf = {
        "1": {"class_type": "CheckpointLoaderSimple",
              "inputs": {"ckpt_name": cfgset["checkpoint"]}},
        "2": {"class_type": "LoraLoader",
              "inputs": {"model": ["1", 0], "clip": ["1", 1],
                         "lora_name": cfgset["lora"],
                         "strength_model": cfgset["lora_strength"],
                         "strength_clip": cfgset["lora_strength"]}},
        "3": {"class_type": "CLIPTextEncode",
              "inputs": {"clip": ["2", 1], "text": cfgset["positive"]}},
        "4": {"class_type": "CLIPTextEncode",
              "inputs": {"clip": ["2", 1], "text": cfgset["negative"]}},
        "5": {"class_type": "LoadImage", "inputs": {"image": image_name}},
        "6": {"class_type": "ImageScale",
              "inputs": {"image": ["5", 0], "upscale_method": "lanczos",
                         "width": cfgset.get("width", cfgset["size"]),
                         "height": cfgset.get("height", cfgset["size"]),
                         "crop": "disabled"}},
        "7": {"class_type": "Canny",
              "inputs": {"image": ["6", 0], "low_threshold": 0.25,
                         "high_threshold": 0.6}},
        "8": {"class_type": "ControlNetLoader",
              "inputs": {"control_net_name": cfgset["controlnet"]}},
        "9": {"class_type": "SetUnionControlNetType",
              "inputs": {"control_net": ["8", 0], "type": "canny/lineart/anime_lineart/mlsd"}},
        "10": {"class_type": "ControlNetApplyAdvanced",
               "inputs": {"positive": ["3", 0], "negative": ["4", 0],
                          "control_net": ["9", 0], "image": ["7", 0],
                          "strength": cfgset["cnet_strength"],
                          "start_percent": 0.0,
                          "end_percent": cfgset["cnet_end"],
                          "vae": ["1", 2]}},
        "11": {"class_type": "VAEEncode",
               "inputs": {"pixels": ["6", 0], "vae": ["1", 2]}},
        "12": {"class_type": "KSampler",
               "inputs": {"model": ["2", 0], "positive": ["10", 0],
                          "negative": ["10", 1], "latent_image": ["11", 0],
                          "seed": seed, "steps": cfgset["steps"],
                          "cfg": cfgset["cfg"],
                          "sampler_name": cfgset.get("sampler", "euler_ancestral"),
                          "scheduler": cfgset.get("scheduler", "normal"),
                          "denoise": cfgset["denoise"]}},
        "13": {"class_type": "VAEDecode",
               "inputs": {"samples": ["12", 0], "vae": ["1", 2]}},
        "14": {"class_type": "SaveImage",
               "inputs": {"images": ["13", 0],
                          "filename_prefix": "xenostyle/raw"}},
    }
    if control_name:
        wf["7"] = {"class_type": "LoadImage", "inputs": {"image": control_name}}
    if not cfgset.get("lora"):
        # generation sans LoRA : cabler directement le checkpoint
        del wf["2"]
        wf["3"]["inputs"]["clip"] = ["1", 1]
        wf["4"]["inputs"]["clip"] = ["1", 1]
        wf["12"]["inputs"]["model"] = ["1", 0]
    return wf


def queue_and_wait(workflow, timeout=600):
    payload = json.dumps({"prompt": workflow,
                          "client_id": "xenostyle"}).encode("utf-8")
    req = urllib.request.Request(COMFY_URL + "/prompt", data=payload,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        resp = json.loads(r.read().decode("utf-8"))
    if "prompt_id" not in resp:
        raise RuntimeError("ComfyUI a refuse le workflow: %s" % resp)
    pid = resp["prompt_id"]
    t0 = time.time()
    while time.time() - t0 < timeout:
        time.sleep(1.5)
        hist = _get_json("/history/" + pid)
        if pid in hist:
            entry = hist[pid]
            status = entry.get("status", {})
            if status.get("status_str") == "error":
                msgs = [m for m in status.get("messages", [])
                        if m[0] == "execution_error"]
                raise RuntimeError("Erreur ComfyUI: %s" % json.dumps(msgs)[:2000])
            outputs = entry.get("outputs", {})
            if "14" in outputs and outputs["14"].get("images"):
                return outputs["14"]["images"][0]
    raise TimeoutError("Generation trop longue (%ss)" % timeout)


def fetch_output(imginfo):
    qs = urllib.parse.urlencode({"filename": imginfo["filename"],
                                 "subfolder": imginfo.get("subfolder", ""),
                                 "type": imginfo.get("type", "output")})
    with urllib.request.urlopen(COMFY_URL + "/view?" + qs, timeout=60) as r:
        return Image.open(io.BytesIO(r.read())).convert("RGB")


# ---------------------------------------------------------------- pipeline

def build_cfgset(styles_cfg, style_key, denoise=None):
    d = styles_cfg["defaults"]
    s = styles_cfg["styles"][style_key]
    base = d[s["base"]]
    app_s = load_app_settings()
    checkpoint = s.get("checkpoint") \
        or app_s.get("checkpoint_" + s["base"]) or base["checkpoint"]
    cfgset = {
        "checkpoint": resolve_model("checkpoints", checkpoint),
        "lora": resolve_model("loras", s["lora"]) if s.get("lora") else None,
        "lora_strength": s.get("lora_strength", 0.9),
        "positive": base["prefix"] + s["prompt"]
        + (current_game().get("suffix") or d["suffix"]),
        "negative": base["negative"] + s.get("negative_extra", ""),
        "cfg": s.get("cfg", app_s.get("cfg_" + s["base"]) or base["cfg"]),
        "steps": int(s.get("steps", app_s.get("gen_steps") or d["steps"])),
        "denoise": s.get("denoise", d["denoise"]),
        "cnet_strength": s.get("cnet_strength", d["cnet_strength"]),
        "cnet_end": s.get("cnet_end", d["cnet_end"]),
        "size": int(app_s.get("gen_size") or d["size"]),
        "sampler": app_s.get("gen_sampler") or "euler_ancestral",
        "scheduler": app_s.get("gen_scheduler") or "normal",
        "cnet_type": app_s.get("cnet_type") or "canny",
        "controlnet": resolve_model("controlnet", CONTROLNET_NAME_HINT),
    }
    if denoise is not None:
        cfgset["denoise"] = max(0.0, min(1.0, float(denoise)))
    return cfgset


def apply_boost(cfgset):
    """Reglages 'style renforce' : plus de liberte au LoRA, ControlNet allege."""
    cfgset["denoise"] = max(cfgset["denoise"], 0.75)
    cfgset["cnet_strength"] = min(cfgset["cnet_strength"], 0.35)
    cfgset["cnet_end"] = min(cfgset["cnet_end"], 0.6)
    cfgset["lora_strength"] = min(1.2, cfgset["lora_strength"] + 0.1)
    return cfgset


def unmatte_white(rgb_image, alpha):
    """Applique l'alpha en retirant le halo blanc des bords semi-transparents.

    L'image a ete generee sur fond blanc : sur les pixels semi-transparents,
    C_observe = C_vrai*a + 255*(1-a). On inverse pour retrouver C_vrai.
    """
    import numpy as np
    rgb = np.asarray(rgb_image.convert("RGB"), dtype=np.float32)
    a = np.asarray(alpha, dtype=np.float32)[..., None] / 255.0
    safe_a = np.maximum(a, 0.02)
    unmatted = (rgb - 255.0 * (1.0 - safe_a)) / safe_a
    out = np.where(a > 0.01, unmatted, rgb)
    out = np.clip(out, 0, 255).astype(np.uint8)
    result = Image.fromarray(out, "RGB").convert("RGBA")
    result.putalpha(alpha)
    return result


MATTING_MODEL = os.path.join(APP_DIR, ".matting", "isnetis.onnx")
_matte_sess = None


def anime_matte(rgb_image):
    """Matte du personnage via ISNet-anime (segmentation semantique).

    Comprend ce qui appartient au personnage : cheveux meche par meche,
    lunettes, poches de fond enfermees entre les meches — la ou les
    heuristiques couleur atteignent leurs limites.
    """
    global _matte_sess
    import numpy as np
    if _matte_sess is None:
        import onnxruntime as ort
        _matte_sess = ort.InferenceSession(MATTING_MODEL,
                                           providers=["CPUExecutionProvider"])
    im = rgb_image.convert("RGB")
    w, h = im.size
    if (w, h) != (1024, 1024):
        im = im.resize((1024, 1024), Image.LANCZOS)
    x = np.asarray(im, dtype=np.float32) / 255.0
    x = np.transpose(x, (2, 0, 1))[None]
    m = _matte_sess.run(None, {_matte_sess.get_inputs()[0].name: x})[0][0][0]
    out = Image.fromarray((np.clip(m, 0.0, 1.0) * 255).astype(np.uint8), "L")
    if (w, h) != (1024, 1024):
        out = out.resize((w, h), Image.LANCZOS)
    return out


def refine_alpha(out_image, alpha):
    """Alpha final d'une generation : matte ISNet-anime, limite au masque
    d'origine (l'image ne doit pas deborder de l'empreinte de la texture).
    Retombe sur les heuristiques couleur si le modele est indisponible."""
    try:
        from PIL import ImageChops
        return ImageChops.darker(anime_matte(out_image), alpha)
    except Exception:
        a = strip_border_halo(out_image, alpha)
        return shrink_alpha(a, erode_px=max(1, round(out_image.size[0] / 512)))


MASK_MODES = ("strict", "margin", "free")
MARGIN_FRAC = 0.06  # mode "margin" : debord autorise = 6 % du grand cote


def resolve_mask_mode(mode=None, stem=None):
    """Mode de contour effectif : choix ponctuel (popup), sinon qualification
    du personnage (meta.mask : sprite assemble -> strict, illustration ->
    libre), sinon defaut du jeu, sinon 'strict' (comportement historique)."""
    if mode in MASK_MODES:
        return mode
    if stem:
        m = (load_portrait_meta().get(stem) or {}).get("mask")
        if m in MASK_MODES:
            return m
    g = current_game().get("mask_mode")
    return g if g in MASK_MODES else "strict"


def _dilate(alpha, px):
    """Elargit le masque de px pixels (silhouette d'origine + marge)."""
    import numpy as np
    try:
        from scipy import ndimage
        a = np.asarray(alpha) > 127
        dist = ndimage.distance_transform_edt(~a)
        return Image.fromarray(((dist <= px) * 255).astype(np.uint8), "L")
    except ImportError:
        from PIL import ImageFilter
        out = alpha
        for _ in range(max(1, int(px) // 4)):
            out = out.filter(ImageFilter.MaxFilter(9))
        return out


def _free_alpha_fallback(out_image):
    """Sans modele de detourage : le fond blanc relie au bord de l'image
    devient transparent."""
    import numpy as np
    try:
        from scipy import ndimage
    except ImportError:
        return Image.new("L", out_image.size, 255)
    rgb = np.asarray(out_image.convert("RGB"), dtype=np.float32)
    white = (rgb.mean(axis=2) >= 235) & ((rgb.max(axis=2) - rgb.min(axis=2)) <= 30)
    labels, _ = ndimage.label(white)
    edge = np.unique(np.concatenate([labels[0], labels[-1], labels[:, 0], labels[:, -1]]))
    bg = np.isin(labels, edge[edge > 0])
    return Image.fromarray(((~bg) * 255).astype(np.uint8), "L")


def finalize_alpha(out, alpha, mode, anti_halo=True, stem=None):
    """Transparence finale d'une generation selon le mode de contour :
    - strict : jamais au-dela de la silhouette d'origine (historique) ;
    - margin : silhouette d'origine elargie de MARGIN_FRAC ;
    - free   : detourage du NOUVEAU dessin seul, n'importe ou dans le cadre
               de la texture (taille / ratio d'origine)."""
    mode = resolve_mask_mode(mode, stem)
    if out.size != alpha.size:
        alpha = alpha.resize(out.size, Image.LANCZOS)
    # marge / libre : le detourage du nouveau dessin est indispensable (sinon
    # le fond blanc de l'img2img resterait opaque dans la zone autorisee)
    if mode == "free":
        try:
            a = anime_matte(out)
        except Exception:
            a = _free_alpha_fallback(out)
    elif mode == "margin":
        a = refine_alpha(out, _dilate(alpha, max(4, round(max(out.size) * MARGIN_FRAC))))
    elif anti_halo:
        a = refine_alpha(out, alpha)
    else:
        a = alpha
    if anti_halo or mode != "strict":
        return unmatte_white(out, a)
    out = out.convert("RGBA")
    out.putalpha(a)
    return out


def strip_border_halo(out_image, alpha, max_depth_frac=0.035,
                      lum_min=218, sat_max=48):
    """Retire du masque le fond blanc que le modele a laisse le long du bord.

    Le modele redessine souvent le personnage legerement plus petit que la
    silhouette d'origine : entre son trait et le bord du masque subsiste une
    bande de fond blanc, large de 5 a 25 px selon les endroits — trop
    irreguliere pour une erosion fixe. On retire donc du masque les pixels
    quasi blancs connectes a l'exterieur (flood fill), plafonnes a une
    profondeur de securite pour ne pas manger un vetement ou cheveu blanc.
    Les blancs internes (yeux, reflets) ne touchent pas l'exterieur et
    restent intacts.
    """
    import numpy as np
    try:
        from scipy import ndimage
    except ImportError:
        return alpha
    rgb = np.asarray(out_image.convert("RGB"), dtype=np.float32)
    a = np.asarray(alpha, dtype=np.float32) / 255.0
    lum = rgb.mean(axis=2)
    sat = rgb.max(axis=2) - rgb.min(axis=2)
    outside = a < 0.5
    depth = ndimage.distance_transform_edt(~outside)

    def connected_from_outside(mask):
        labels, _ = ndimage.label(outside | mask)
        touching = np.unique(labels[outside])
        return np.isin(labels, touching) & mask & ~outside

    # passe 1 : bande quasi blanche le long du bord, profondeur plafonnee
    # (protege les cheveux/vetements clairs qui touchent la silhouette)
    whiteish = (lum >= lum_min) & (sat <= sat_max)
    halo = connected_from_outside(whiteish) \
        & (depth <= max(4.0, rgb.shape[0] * max_depth_frac))

    # passe 2 : fond blanc PUR, sans plafond — le modele laisse parfois de
    # larges biseaux de fond au-dela du plafond (typique dans les cheveux).
    # L'ouverture morphologique epargne les structures fines (meches,
    # reflets speculaires) : seules les plages larges sont retirees.
    pure = (lum >= 247) & (sat <= 14)
    wide = connected_from_outside(pure)
    wide = ndimage.binary_opening(wide, structure=np.ones((5, 5)))
    halo |= wide & pure & ~outside

    if not halo.any():
        return alpha
    new_a = np.array(alpha, dtype=np.uint8)
    new_a[halo] = 0
    return Image.fromarray(new_a, "L")


def shrink_alpha(alpha, erode_px=2, feather=1.2):
    """Contracte legerement le masque alpha et adoucit son bord.

    Le modele redessine souvent un fin lisere clair le long de la
    silhouette (fond blanc de l'img2img) : sur ces pixels le masque
    d'origine est 100% opaque et unmatte_white ne peut rien corriger.
    On rentre donc le bord de quelques pixels avant la decoupe.
    """
    from PIL import ImageFilter, ImageChops
    a = alpha.filter(ImageFilter.MinFilter(erode_px * 2 + 1))
    if feather > 0:
        a = a.filter(ImageFilter.GaussianBlur(feather))
    # le flou ne doit pas re-etendre le bord au-dela du masque d'origine
    return ImageChops.darker(a, alpha)


def _fit_dims(w, h, long_side):
    """Dimensions de generation : cote long = long_side, ratio preserve,
    arrondies au multiple de 8 (exigence des latents SDXL)."""
    if w >= h:
        nw = long_side
        nh = max(64, int(round(h * long_side / w / 8)) * 8)
    else:
        nh = long_side
        nw = max(64, int(round(w * long_side / h / 8)) * 8)
    return nw, nh


def prepare_input(portrait_path, size):
    """RGBA -> RGB sur fond blanc, cote long = size, RATIO PRESERVE
    (les sprites en pied ne sont plus ecrases en carre)."""
    with Image.open(portrait_path) as im:
        im = im.convert("RGBA")
        bg = Image.new("RGBA", im.size, (255, 255, 255, 255))
        rgb = Image.alpha_composite(bg, im).convert("RGB")
        alpha = im.getchannel("A")
        w, h = _fit_dims(im.width, im.height, size)
    rgb = rgb.resize((w, h), Image.LANCZOS)
    alpha = alpha.resize((w, h), Image.LANCZOS)
    return rgb, alpha


_SD_SAMPLERS = {("euler_ancestral", "normal"): "Euler a",
                ("euler", "normal"): "Euler",
                ("dpmpp_2m", "karras"): "DPM++ 2M Karras",
                ("dpmpp_2m_sde", "karras"): "DPM++ 2M SDE Karras"}


def save_png_with_params(img, path, cfgset, seed):
    """Sauvegarde le PNG avec les infos de generation au format A1111
    (chunk 'parameters', lisible par WebUI/Forge/Civitai/PNG Info)."""
    from PIL.PngImagePlugin import PngInfo
    lora_part = ""
    if cfgset.get("lora"):
        lname = os.path.splitext(os.path.basename(cfgset["lora"]))[0]
        lora_part = " <lora:%s:%g>" % (lname, cfgset.get("lora_strength", 1.0))
    sampler = _SD_SAMPLERS.get((cfgset.get("sampler", ""), cfgset.get("scheduler", "")),
                               "%s/%s" % (cfgset.get("sampler", "?"), cfgset.get("scheduler", "?")))
    model = os.path.splitext(os.path.basename(cfgset["checkpoint"]))[0]
    params = ("%s%s\nNegative prompt: %s\n"
              "Steps: %d, Sampler: %s, CFG scale: %g, Seed: %d, Size: %dx%d, "
              "Model: %s, Denoising strength: %g, "
              "ControlNet: union-%s (strength %g, end %g)") % (
        cfgset["positive"], lora_part, cfgset["negative"],
        cfgset["steps"], sampler, cfgset["cfg"], seed,
        cfgset.get("width", cfgset["size"]),
        cfgset.get("height", cfgset["size"]), model, cfgset["denoise"],
        cfgset.get("cnet_type", "canny"),
        cfgset.get("cnet_strength", 0), cfgset.get("cnet_end", 0))
    meta = PngInfo()
    meta.add_text("parameters", params)
    img.save(path, pnginfo=meta)


def _dedup_prompt(p):
    """Retire les termes en double d'un prompt (tokens separes par des
    virgules ; premiere occurrence conservee, casse ignoree). Evite le
    double poids quand les tags auto sont aussi dans les mots du popup."""
    seen, out = set(), []
    for tok in p.split(","):
        t = tok.strip()
        if not t:
            continue
        k = t.lower()
        if k in seen:
            continue
        seen.add(k)
        out.append(t)
    return ", ".join(out)


def compose_prompts(cfgset, stem, pos_extra=None, neg_extra=None,
                    auto_tags=True, app_s=None):
    """Compose les prompts FINAUX d'un personnage a partir du prompt de base
    deja dans cfgset (style ou Custom). Utilisee par la generation ET par
    l'apercu du popup : ce qui est affiche est exactement ce qui est envoye.

    auto_tags=False : les tags sont deja dans les mots du popup (regeneration
    pre-remplie) -> ce que l'utilisateur y laisse fait foi."""
    if app_s is None:
        app_s = load_app_settings()
    if pos_extra and pos_extra.strip():
        cfgset["positive"] += ", " + pos_extra.strip()
    if neg_extra and neg_extra.strip():
        cfgset["negative"] += ", " + neg_extra.strip()
    _apply_framing(cfgset, stem)
    _apply_gaze(cfgset, stem)
    _apply_portrait_words(cfgset, stem)
    sex_pos, sex_neg = portrait_prompt_tags(stem)
    head = sex_pos
    if app_s.get("use_auto_tags", True) and auto_tags:
        char_tags = load_portrait_tags().get(stem, "")
        if char_tags:
            head = (head + ", " + char_tags) if head else char_tags
    if head:
        cfgset["positive"] = head + ", " + cfgset["positive"]
    if sex_neg:
        cfgset["negative"] = cfgset["negative"] + ", " + sex_neg
    cfgset["positive"] = _dedup_prompt(cfgset["positive"])
    cfgset["negative"] = _dedup_prompt(cfgset["negative"])
    return cfgset


def prompt_parts(stem, auto_tags=True):
    """Detail par source des mots ajoutes pour un personnage (apercu UI)."""
    app_s = load_app_settings()
    sex_pos, sex_neg = portrait_prompt_tags(stem)
    fr_pos, fr_neg, fr_mode = framing_words(stem)
    w = load_portrait_words().get(stem) or {}
    tags = ""
    if app_s.get("use_auto_tags", True) and auto_tags:
        tags = load_portrait_tags().get(stem, "")
    return {"sex": {"pos": sex_pos, "neg": sex_neg},
            "tags": tags,
            "tags_enabled": bool(app_s.get("use_auto_tags", True)),
            "framing": {"pos": fr_pos, "neg": fr_neg, "mode": fr_mode},
            "gaze": gaze_words(stem),
            "words": {"pos": (w.get("pos") or "").strip(" ,"),
                      "neg": (w.get("neg") or "").strip(" ,")}}


def preview_prompts(style_key, stem, pos_extra="", neg_extra="", auto_tags=True):
    """Prompts finaux qui seraient envoyes pour (style, perso), sans generer."""
    styles_cfg = load_styles()
    if style_key == CUSTOM_KEY:
        cfgset = {"positive": (pos_extra or "").strip()
                  or "portrait, upper body, solo, detailed face",
                  "negative": (neg_extra or "").strip()
                  or "worst quality, low quality, jpeg artifacts, watermark, text"}
        base_pos, base_neg = cfgset["positive"], cfgset["negative"]
        compose_prompts(cfgset, stem)
    else:
        cfgset = build_cfgset(styles_cfg, style_key)
        base_pos, base_neg = cfgset["positive"], cfgset["negative"]
        compose_prompts(cfgset, stem, pos_extra, neg_extra, auto_tags=auto_tags)
    return {"positive": cfgset["positive"], "negative": cfgset["negative"],
            "base_pos": base_pos, "base_neg": base_neg,
            "parts": prompt_parts(stem, auto_tags)}


def generate_variant(styles_cfg, style_key, portrait, seed=None, denoise=None,
                     pos_extra=None, neg_extra=None, boost=False,
                     lora_strength=None, cnet_strength=None, cnet_end=None,
                     checkpoint=None, lora_enabled=True, auto_tags=True,
                     mask_mode=None):
    """Genere une variante stylisee d'un portrait. Retourne le chemin du PNG."""
    if seed is None:
        seed = random.randint(0, 2**31 - 1)
    app_s = load_app_settings()
    cfgset = build_cfgset(styles_cfg, style_key)
    if boost:
        # le boost s'applique AVANT les valeurs explicites : ce que
        # l'utilisateur fixe dans le popup (ou une relance a l'identique)
        # doit toujours primer
        apply_boost(cfgset)
    if denoise is not None:
        cfgset["denoise"] = max(0.0, min(1.0, float(denoise)))
    if checkpoint:
        cfgset["checkpoint"] = resolve_model("checkpoints", checkpoint)
    if not lora_enabled:
        cfgset["lora_strength"] = 0.0
    if lora_strength is not None and not lora_enabled:
        lora_strength = None
    if lora_strength is not None:
        cfgset["lora_strength"] = float(lora_strength)
    if cnet_strength is not None:
        cfgset["cnet_strength"] = float(cnet_strength)
    if cnet_end is not None:
        cfgset["cnet_end"] = float(cnet_end)
    compose_prompts(cfgset, portrait["stem"], pos_extra, neg_extra,
                    auto_tags=auto_tags, app_s=app_s)
    rgb, alpha = prepare_input(portrait["path"], cfgset["size"])
    cfgset["width"], cfgset["height"] = rgb.size
    up_name = upload_image(rgb, "xenostyle_%s.png" % portrait["stem"])
    control_name = None
    if cfgset.get("cnet_type") == "lineart":
        control_name = upload_image(make_lineart(rgb),
                                    "xenostyle_ctrl_%s.png" % portrait["stem"])
    wf = build_workflow(cfgset, up_name, seed, control_name)
    imginfo = queue_and_wait(wf)
    out = fetch_output(imginfo)
    out = finalize_alpha(out, alpha, mask_mode, app_s.get("anti_halo", True),
                         stem=portrait["stem"])
    var_dir = os.path.join(STYLIZED_DIR, style_key, portrait["stem"])
    os.makedirs(var_dir, exist_ok=True)
    out_path = os.path.join(var_dir, "seed_%d.png" % seed)
    v = 2
    while os.path.exists(out_path):
        # meme seed regeneree (params differents) : NE PAS ecraser la variante
        out_path = os.path.join(var_dir, "seed_%d_v%d.png" % (seed, v))
        v += 1
    save_png_with_params(out, out_path, cfgset, seed)
    return out_path


CUSTOM_KEY = "_custom"


def generate_custom(portrait, opts):
    """Generation 'categorie Custom' : checkpoint, LoRA, prompt et parametres
    entierement libres (opts), img2img depuis l'original, une image uploadee
    ou l'image custom selectionnee."""
    stem = portrait["stem"]
    mask_mode = opts.get("mask_mode")
    seed = int(opts.get("seed") or random.randint(0, 2**31 - 1))
    styles_cfg = load_styles()
    d = styles_cfg["defaults"]
    app_s = load_app_settings()
    checkpoint = opts.get("checkpoint") \
        or app_s.get("checkpoint_pony") or d["pony"]["checkpoint"]
    cfgset = {
        "checkpoint": resolve_model("checkpoints", checkpoint),
        "lora": resolve_model("loras", opts["lora"]) if opts.get("lora") else None,
        "lora_strength": float(opts.get("lora_strength") or 0.9),
        "positive": (opts.get("pos") or "").strip()
        or "portrait, upper body, solo, detailed face",
        "negative": (opts.get("neg") or "").strip()
        or "worst quality, low quality, jpeg artifacts, watermark, text",
        "cfg": float(opts.get("cfg") or 6.0),
        "steps": int(opts.get("steps") or app_s.get("gen_steps") or d["steps"]),
        "denoise": float(opts.get("denoise") or 0.7),
        "cnet_strength": float(opts["cnet_strength"]
                               if opts.get("cnet_strength") is not None
                               else d["cnet_strength"]),
        "cnet_end": float(opts["cnet_end"] if opts.get("cnet_end") is not None
                          else d["cnet_end"]),
        "size": int(app_s.get("gen_size") or d["size"]),
        "sampler": app_s.get("gen_sampler") or "euler_ancestral",
        "scheduler": app_s.get("gen_scheduler") or "normal",
        "cnet_type": app_s.get("cnet_type") or "canny",
        "controlnet": resolve_model("controlnet", CONTROLNET_NAME_HINT),
    }
    compose_prompts(cfgset, stem, app_s=app_s)
    # source de l'img2img
    src = opts.get("source")
    src_path = portrait["path"]
    if src and src != "__original__":
        cand = os.path.join(STYLIZED_DIR, CUSTOM_KEY, stem, os.path.basename(src))
        if os.path.exists(cand):
            src_path = cand
    elif not src:
        # auto : image custom selectionnee, sinon la plus recente, sinon original
        files = list_style_variants(CUSTOM_KEY, stem)
        sel = load_selections().get(CUSTOM_KEY + "/" + stem)
        pick = sel if sel in files else (files[-1] if files else None)
        if pick:
            src_path = os.path.join(STYLIZED_DIR, CUSTOM_KEY, stem, pick)
    rgb, alpha = prepare_input(src_path, cfgset["size"])
    cfgset["width"], cfgset["height"] = rgb.size
    up_name = upload_image(rgb, "xenostyle_%s.png" % stem)
    control_name = None
    if cfgset.get("cnet_type") == "lineart":
        control_name = upload_image(make_lineart(rgb),
                                    "xenostyle_ctrl_%s.png" % stem)
    wf = build_workflow(cfgset, up_name, seed, control_name)
    imginfo = queue_and_wait(wf)
    out = fetch_output(imginfo)
    out = finalize_alpha(out, alpha, mask_mode, app_s.get("anti_halo", True),
                         stem=stem)
    var_dir = os.path.join(STYLIZED_DIR, CUSTOM_KEY, stem)
    os.makedirs(var_dir, exist_ok=True)
    out_path = os.path.join(var_dir, "seed_%d.png" % seed)
    v = 2
    while os.path.exists(out_path):
        # meme seed regeneree (params differents) : NE PAS ecraser la variante
        out_path = os.path.join(var_dir, "seed_%d_v%d.png" % (seed, v))
        v += 1
    save_png_with_params(out, out_path, cfgset, seed)
    return out_path


def save_custom_upload(stem, data, name="upload"):
    """Enregistre une image uploadee dans la categorie Custom (convertie en PNG)."""
    im = Image.open(io.BytesIO(data)).convert("RGBA")
    vdir = os.path.join(STYLIZED_DIR, CUSTOM_KEY, stem)
    os.makedirs(vdir, exist_ok=True)
    base = "upload_%d" % int(time.time() * 1000)
    out_path = os.path.join(vdir, base + ".png")
    im.save(out_path)
    return out_path


# ---------------------------------------------------------------- selections

def load_portrait_meta():
    """Metadonnees par portrait, ex. {stem: {"sex": "male"|"female"|"other", "text": "..."}}."""
    return _state_load("meta", META_FILE, {})


def save_portrait_meta(meta):
    _state_save("meta", meta)


def load_portrait_words():
    """Mots memorises par personnage : {stem: {"pos": "...", "neg": "..."}}.
    Injectes automatiquement dans TOUTES les generations de ce personnage."""
    return _state_load("words", WORDS_FILE, {})


def save_portrait_words(words):
    _state_save("words", words)


# ----------------------------------------------------- cadrage par portrait
# "portrait" (buste) ou "full" (plein pied) : detecte automatiquement via le
# ratio de la zone opaque (+ le tag 'full body' du tagger), surchargable par
# personnage dans l'UI (meta.framing). Les termes de cadrage sont retires du
# prompt puis reinjectes selon le cadrage effectif de CHAQUE image.

# "knees" (plan trois-quarts) : debout, coupe entre genoux et chevilles ->
# tag Danbooru "feet out of frame" ; "full body" en negatif pour que le
# modele n'invente pas des pieds absents de l'original
FRAMING_VALUES = ("portrait", "knees", "full")
FRAMING_POS = {"portrait": "portrait, upper body",
               "knees": "standing, feet out of frame",
               "full": "full body, standing, head to toe"}
FRAMING_NEG = {"portrait": "full body",
               "knees": "full body, close-up",
               "full": "portrait, close-up, cropped legs"}
_FRAMING_TOKENS = {"portrait", "upper body", "full body", "standing",
                   "head to toe", "feet out of frame"}
_FRAMING_CACHE = "framing_auto2"  # v2 : detection du plan trois-quarts


def _detect_framing(path, stem):
    """Silhouette nettement plus haute que large -> 'knees' si elle est
    coupee net en bas (la derniere ligne opaque est large : jambes/jupe
    tranchees, alors que des pieds ne laissent que des semelles etroites),
    sinon 'full'. Silhouette non haute : 'full' si le tagger a vu
    'full body', sinon 'portrait'."""
    try:
        with Image.open(path) as im:
            a = im.convert("RGBA").getchannel("A")
            box = a.getbbox() or (0, 0, im.width, im.height)
            bw, bh = box[2] - box[0], box[3] - box[1]
            last = a.crop((0, box[3] - 1, im.width, box[3])).getbbox()
            last_ratio = ((last[2] - last[0]) / bw) if (last and bw) else 0
        if bw > 0 and bh >= 1.6 * bw:
            return "knees" if last_ratio >= 0.2 else "full"
    except Exception:
        pass
    if "full body" in load_portrait_tags().get(stem, ""):
        return "full"
    return "portrait"


def framing_map():
    """{stem: cadrage effectif} pour tous les portraits (detection en cache)."""
    meta = load_portrait_meta()
    cache = _state_load(_FRAMING_CACHE, None, {})
    dirty = False
    out = {}
    for p in list_portraits():
        s = p["stem"]
        f = (meta.get(s) or {}).get("framing")
        if f in FRAMING_VALUES:
            out[s] = f
            continue
        if s not in cache:
            cache[s] = _detect_framing(p["path"], s)
            dirty = True
        out[s] = cache[s]
    if dirty:
        _state_save(_FRAMING_CACHE, cache)
    return out


def portrait_framing(stem):
    """Cadrage effectif d'un portrait : choix manuel sinon auto-detection."""
    f = (load_portrait_meta().get(stem) or {}).get("framing")
    if f in FRAMING_VALUES:
        return f
    cache = _state_load(_FRAMING_CACHE, None, {})
    if stem not in cache:
        cache[stem] = _detect_framing(
            os.path.join(ORIGINALS_DIR, stem + ".png"), stem)
        _state_save(_FRAMING_CACHE, cache)
    return cache[stem]


def framing_words(stem):
    """(mots positifs, mots negatifs, mode) du cadrage effectif d'un perso.

    meta.framing : 'portrait' / 'full' (force), 'none' (aucune directive),
    'custom' (texte libre meta.framing_text), absent = auto-detection
    (mode 'auto-portrait' / 'auto-full')."""
    meta = load_portrait_meta().get(stem) or {}
    f = meta.get("framing")
    if f == "none":
        return "", "", "none"
    if f == "custom":
        return (meta.get("framing_text") or "").strip(" ,"), "", "custom"
    fr = portrait_framing(stem)
    return FRAMING_POS[fr], FRAMING_NEG[fr], (fr if f else "auto-" + fr)


def _apply_framing(cfgset, stem):
    """Remplace les termes de cadrage du prompt par ceux du cadrage effectif."""
    pos, neg, _mode = framing_words(stem)
    toks = [t.strip() for t in cfgset["positive"].split(",")]
    toks = [t for t in toks if t and t.lower() not in _FRAMING_TOKENS]
    cfgset["positive"] = ", ".join(toks)
    if pos:
        cfgset["positive"] += ", " + pos
    if neg:
        cfgset["negative"] += ", " + neg


# ------------------------------------------------- regard par portrait
# "viewer" (looking at viewer), "ahead" (looking ahead) ou "" (aucune
# directive, defaut). Les termes de regard existants (suffixes historiques,
# mots du popup) sont retires du prompt final quelle que soit leur
# provenance, puis le choix du personnage est reinjecte.
_GAZE_TOKENS = {"looking ahead", "looking at viewer"}
_GAZE_WORDS = {"viewer": "looking at viewer", "ahead": "looking ahead"}


def gaze_words(stem):
    """Mots de regard ajoutes au prompt pour un perso ('' = aucune directive)."""
    meta = load_portrait_meta().get(stem) or {}
    g = meta.get("gaze") or ""
    if g == "custom":
        return (meta.get("gaze_text") or "").strip(" ,")
    return _GAZE_WORDS.get(g, "")


def _apply_gaze(cfgset, stem):
    words = gaze_words(stem)
    toks = [t.strip() for t in cfgset["positive"].split(",")]
    toks = [t for t in toks if t and t.lower() not in _GAZE_TOKENS]
    cfgset["positive"] = ", ".join(toks)
    if words:
        cfgset["positive"] += ", " + words


def _apply_portrait_words(cfgset, stem):
    """Ajoute les mots memorises du personnage aux prompts (sans doublon :
    si la phrase est deja presente, p.ex. relance depuis une image, on saute)."""
    w = load_portrait_words().get(stem) or {}
    for field, key in (("positive", "pos"), ("negative", "neg")):
        extra = (w.get(key) or "").strip(" ,")
        if extra and extra.lower() not in cfgset[field].lower():
            cfgset[field] += ", " + extra


def portrait_prompt_tags(stem):
    """(tags positifs, tags negatifs) selon le sexe defini pour ce portrait.

    Par defaut (rien de defini) : male.
    """
    m = load_portrait_meta().get(stem) or {}
    sex = m.get("sex") or "male"
    if sex == "male":
        return "1boy, male focus", "1girl, female"
    if sex == "female":
        return "1girl, female", "1boy, male focus"
    t = (m.get("text") or "").strip()
    return (t, "") if t else ("", "")


def load_portrait_tags():
    """Tags auto-detectes (tagger.py) : {stem: "red hair, green eyes, ..."}."""
    if os.path.exists(TAGS_FILE):
        with open(TAGS_FILE, "r", encoding="utf-8") as f:
            return json.load(f)
    return {}


def save_portrait_tags(tags):
    """Tags edites a la main (onglet Qualification)."""
    with open(TAGS_FILE, "w", encoding="utf-8") as f:
        json.dump(tags, f, indent=1, ensure_ascii=False)


def load_excluded():
    """Stems a garder tels quels (pas des personnages / pas a styliser)."""
    return set(_state_load("excluded", EXCLUDED_FILE, []))


def save_excluded(stems):
    _state_save("excluded", sorted(stems))


def load_order():
    """Ordre custom des portraits (liste de stems, tri 'custom')."""
    return _state_load("order", ORDER_FILE, [])


def save_order(order):
    _state_save("order", list(order))


def load_selections():
    return _state_load("selections", SELECTIONS_FILE, {})


def save_selections(sel):
    _state_save("selections", sel)


def load_final():
    """Choix final par personnage : {stem: "style_key/fichier.png"}."""
    return _state_load("final", FINAL_FILE, {})


def save_final(final):
    _state_save("final", final)


def list_style_variants(style_key, stem):
    """Variantes triees par date de generation (plus ancienne d'abord)."""
    vdir = os.path.join(STYLIZED_DIR, style_key, stem)
    if os.path.isdir(vdir):
        files = [f for f in os.listdir(vdir) if f.endswith(".png")]
        files.sort(key=lambda f: os.path.getmtime(os.path.join(vdir, f)))
        return files
    return []


def effective_choice(style_key, stem, selections=None):
    """Variante retenue pour (style, perso) : choix explicite uniquement."""
    if selections is None:
        selections = load_selections()
    files = list_style_variants(style_key, stem)
    explicit = selections.get("%s/%s" % (style_key, stem))
    if explicit and explicit in files:
        return explicit
    return None


# ------------------------------------------------- suivi de l'export en cours
# Lu par /api/export_progress pendant qu'un export, une restauration ou un
# retrait tourne (l'interface affiche la phase, la derniere ligne du toolkit
# et le temps ecoule). Un seul export a la fois : simple dict de module.
import time as _time
PROGRESS = {"running": False}


def progress(**kw):
    PROGRESS.update(kw)


def progress_start(what):
    PROGRESS.clear()
    PROGRESS.update(running=True, what=what, phase="images", done=0, total=0,
                    line="", started=_time.time())
    if EXPORTER is not None:
        EXPORTER.progress = progress


def progress_end():
    PROGRESS.update(running=False, phase="done")


def _export_items(items, resize_to_original=None, install_to_pack=True,
                  pack_dir=None, force_rebuild=False):
    """items = [(portrait, style_key, fname)] -> _selected/ + pack (avec backup).
    force_rebuild : reconstruire le mod meme sans image exportee (textures retirees)."""
    ext = EXPORTER if install_to_pack else None
    if ext is not None:
        resize_to_original = True  # le toolkit exige la taille exacte de la texture
        ext.progress = progress
    if resize_to_original is None:
        resize_to_original = bool(load_app_settings().get("resize_export", True))
    pack = pack_dir or PACK_DIR
    os.makedirs(EXPORT_DIR, exist_ok=True)
    exported, installed, backed_up = [], 0, 0
    pack_ok = install_to_pack and ext is None and os.path.isdir(pack)
    for i, (p, style_key, fname) in enumerate(items):
        progress(phase="images", done=i, total=len(items), line=p["name"])
        if style_key is None:
            src = p["path"]  # texture originale conservee volontairement
        else:
            src = os.path.join(STYLIZED_DIR, style_key, p["stem"], fname)
        if not os.path.exists(src):
            continue
        with Image.open(src) as im:
            im = im.convert("RGBA")
            if resize_to_original and im.size != (p["width"], p["height"]):
                im = im.resize((p["width"], p["height"]), Image.LANCZOS)
            im.save(os.path.join(EXPORT_DIR, p["name"]))
            if ext is not None:
                installed += ext.install(p["name"], im)
            elif pack_ok:
                pack_file = os.path.join(pack, p["name"])
                if os.path.exists(pack_file) and \
                   load_app_settings().get("pack_backup", True):
                    backup = os.path.join(PACK_BACKUP_DIR, p["name"])
                    if not os.path.exists(backup):
                        os.makedirs(PACK_BACKUP_DIR, exist_ok=True)
                        os.replace(pack_file, backup)
                        backed_up += 1
                im.save(pack_file)
                installed += 1
        exported.append(p["name"])
    mod = ext.rebuild() if (ext is not None and (exported or force_rebuild)) else None
    return {"exported": exported, "installed": installed,
            "backed_up": backed_up, "pack_found": pack_ok or ext is not None,
            "mod": mod}


def portrait_kinds():
    """{stem: "sprite" | "portrait" | "illustration"} pour les jeux dont
    l'exporteur decrit l'origine des images (_sources.json du toolkit) :
    pose d'un personnage d'exploration ou texture-sprite -> sprite ; pose de
    portrait de cockpit -> portrait ; illustration assemblee (.fmd) ->
    illustration. Vide pour les jeux sans cette information (packs plats)."""
    if EXPORTER is None:
        return {}
    out = {}
    for name, v in (EXPORTER.sources() or {}).items():
        stem = os.path.splitext(name)[0]
        t = v.get("type")
        if t == "mesh":
            out[stem] = "illustration"
        elif t == "pose":
            ch = v.get("character") or stem.split("__")[0]
            out[stem] = "portrait" if ch.lower().startswith("cockpit") else "sprite"
        elif t == "region":
            out[stem] = "sprite"
    return out


def previous_export_info():
    """Export precedent du jeu courant, pour le confirmer avant d'en refaire un.

    Jeu a exporteur (mod, Switch) : les archives du dossier du mod (souvent un
    seul fichier). Pack plat (PSX) : les textures du pack issues de l'app
    (memes noms que dans _selected). date = la plus recente (epoch)."""
    files = []
    if EXPORTER is not None:
        dest = EXPORTER.destination
        if os.path.isdir(dest):
            for r, _d, fs in os.walk(dest):
                files += [os.path.join(r, f) for f in fs]
        kind = "mod"
    else:
        if PACK_DIR and os.path.isdir(PACK_DIR) and os.path.isdir(EXPORT_DIR):
            files = [os.path.join(PACK_DIR, n) for n in os.listdir(EXPORT_DIR)
                     if os.path.isfile(os.path.join(PACK_DIR, n))]
        kind = "pack"
    if not files:
        return {"exists": False, "kind": kind}
    stats = [(os.path.getmtime(f), os.path.getsize(f), f) for f in files]
    newest = max(stats)
    return {"exists": True, "kind": kind, "count": len(stats),
            "date": newest[0], "size": sum(s for _, s, _ in stats),
            "file": os.path.basename(newest[2]) if len(stats) == 1 else None,
            "dir": EXPORTER.destination if EXPORTER is not None else PACK_DIR}


def export_style(style_key, pack_dir=None):
    """Exporte tous les personnages du style (selection explicite uniquement)."""
    sel = load_selections()
    excluded = load_excluded()
    items = []
    for p in list_portraits():
        if p["stem"] in excluded:
            continue
        choice = effective_choice(style_key, p["stem"], sel)
        if choice:
            items.append((p, style_key, choice))
    return _export_items(items, pack_dir=pack_dir)


def restore_originals(pack_dir=None):
    """Recopie les portraits de _originals dans le pack (retour a l'origine)."""
    import shutil
    if EXPORTER is not None:
        n = sum(1 for p in list_portraits() if EXPORTER.remove(p["name"]))
        return {"restored": n, "pack_found": True, "mod": EXPORTER.rebuild()}
    pack = pack_dir or PACK_DIR
    if not os.path.isdir(pack):
        return {"restored": 0, "pack_found": False}
    n = 0
    for p in list_portraits():
        dst = os.path.join(pack, p["name"])
        shutil.copy2(p["path"], dst)
        n += 1
    return {"restored": n, "pack_found": True}


def remove_installed(pack_dir=None):
    """Retire du jeu les textures installees par l'app.

    - exporteur externe (mod CPK...) : remove() par texture puis rebuild ;
    - pack classique : supprime pack/<nom> pour chaque portrait ; si le pack
      avait deja ce fichier avant nous (_pack_backup), le backup est remis
      en place."""
    import shutil
    if EXPORTER is not None:
        n = sum(1 for p in list_portraits() if EXPORTER.remove(p["name"]))
        return {"removed": n, "restored_backups": 0, "pack_found": True,
                "mod": EXPORTER.rebuild() if n else None}
    pack = pack_dir or PACK_DIR
    if not os.path.isdir(pack):
        return {"removed": 0, "restored_backups": 0, "pack_found": False}
    removed, restored = 0, 0
    for p in list_portraits():
        f = os.path.join(pack, p["name"])
        if os.path.exists(f):
            os.remove(f)
            removed += 1
        b = os.path.join(PACK_BACKUP_DIR, p["name"])
        if os.path.exists(b):
            shutil.move(b, f)
            restored += 1
    return {"removed": removed, "restored_backups": restored,
            "pack_found": True}


def export_final(styles_order, pack_dir=None):
    """Exporte une image par personnage : choix final explicite, sinon la
    premiere variante disponible en parcourant les styles dans l'ordre."""
    final = load_final()
    sel = load_selections()
    excluded = load_excluded()
    items = []
    removed = 0
    for p in list_portraits():
        if p["stem"] in excluded:
            continue
        ref = final.get(p["stem"])
        if ref == "__none__":
            # choix explicite "aucun envoi" : ne rien exporter pour ce perso ;
            # avec un exporteur externe, ce qui avait ete installe pour lui
            # est retire du mod (qui sera reconstruit)
            if EXPORTER is not None:
                removed += EXPORTER.remove(p["name"])
            continue
        if ref == "__original__":
            items.append((p, None, None))
            continue
        if ref and "/" in ref:
            sk, fname = ref.split("/", 1)
            if os.path.exists(os.path.join(STYLIZED_DIR, sk, p["stem"], fname)):
                items.append((p, sk, fname))
                continue
        for sk in styles_order:
            choice = effective_choice(sk, p["stem"], sel)
            if choice:
                items.append((p, sk, choice))
                break
    r = _export_items(items, pack_dir=pack_dir, force_rebuild=removed > 0)
    r["removed"] = removed
    return r
