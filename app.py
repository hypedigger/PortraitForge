# -*- coding: utf-8 -*-
"""Visionneuse / selecteur de portraits stylises.

Lancement :
  "%USERPROFILE%\\Documents\\ComfyUI\\.venv\\Scripts\\python.exe" app.py
puis ouvrir http://127.0.0.1:8777

3 modes :
  - Vue d'ensemble : matrice personnages x styles (1 image par set)
  - Par style : toutes les variantes d'un style, selection / suppression / regen
  - Tri : marquer les textures qui ne sont pas des personnages (a garder telles quelles)
"""
import io
import json
import os
import subprocess
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from PIL import Image

import xenostyle as xs

PORT = int(sys.argv[sys.argv.index("--port") + 1]) if "--port" in sys.argv else 8777  # python app.py --port 8790
THUMB_DIR = os.path.join(xs.APP_DIR, ".thumbs", xs.current_game()["id"])
THUMB_SIZE = 176


def switch_game(game_id):
    """Change le jeu courant (repertoires, etat, cache de miniatures)."""
    global THUMB_DIR
    g = xs.load_games()
    if not any(x["id"] == game_id for x in g["games"]):
        return False
    g["current"] = game_id
    xs.save_games(g)
    xs.set_game(xs.current_game())
    THUMB_DIR = os.path.join(xs.APP_DIR, ".thumbs", game_id)
    return True
SETTINGS_FILE = os.path.join(xs.APP_DIR, "app_settings.json")
DEFAULT_SETTINGS = {"regen_count": 2, "hidden_styles": [],
                    "custom_count": 5, "default_denoise": None, "boost": False,
                    "thumb_size": "moyennes", "comfy_url": "", "gen_all_count": 2,
                    "civitai_api_key": "",
                    "gen_steps": None, "gen_size": None,
                    "gen_sampler": "", "gen_scheduler": "",
                    "cfg_pony": None, "cfg_illustrious": None,
                    "checkpoint_pony": "", "checkpoint_illustrious": "",
                    "cnet_type": "canny", "resize_export": True,
                    "use_auto_tags": True, "tag_threshold": 0.35,
                    "anti_halo": True, "pack_backup": True, "wall_size": 100,
                    "sort_portraits": "date", "sort_secondary": "date",
                    "lb_dense": False, "lb_bg": "grey", "notify_done": False,
                    "lang": "fr", "user_presets": {},
                    "show_stem_col": False,
                    "usage_count": 0, "support_optout": False,
                    # ordre des artistes : "name" (alphabetique) ou "custom"
                    "styles_sort": "name", "styles_order": []}


def apply_runtime_settings(s):
    if s.get("comfy_url"):
        xs.COMFY_URL = s["comfy_url"].rstrip("/")


def load_settings():
    s = dict(DEFAULT_SETTINGS)
    if os.path.exists(SETTINGS_FILE):
        try:
            with open(SETTINGS_FILE, "r", encoding="utf-8") as f:
                s.update(json.load(f))
        except Exception:
            pass
    return s


def save_settings(s):
    with open(SETTINGS_FILE, "w", encoding="utf-8") as f:
        json.dump(s, f, indent=1)


# soutien (Ko-fi) : compteur de lancements + popup discret affiche par la page
SUPPORT_DUE = False  # popup a proposer pour ce lancement (pose au demarrage)


def bump_usage_count():
    """Incremente le compteur de lancements dans app_settings.json (seule cette
    cle est touchee ; un fichier de reglages illisible est laisse tel quel)."""
    try:
        s = {}
        if os.path.exists(SETTINGS_FILE):
            with open(SETTINGS_FILE, "r", encoding="utf-8") as f:
                s = json.load(f)
        s["usage_count"] = int(s.get("usage_count") or 0) + 1
        save_settings(s)
        return s["usage_count"]
    except Exception:
        return 0


def support_due(n, optout):
    """Popup de soutien : au 10e lancement, puis tous les 100 (sauf opt-out)."""
    return not optout and (n == 10 or (n >= 100 and n % 100 == 0))


def get_thumb(src_path, cache_key):
    """Miniature PNG mise en cache, classee par artiste (consultable avec un
    autre visualiseur) : .thumbs/<style>/<perso>__<fichier>.png et
    .thumbs/_originals/<perso>.png. Invalidee si la source change."""
    src_path = os.path.abspath(src_path)
    if not src_path.startswith(xs.PROJECT_DIR) or not os.path.exists(src_path):
        return None
    if cache_key.startswith("orig/"):
        sub, name = "_originals", cache_key.split("orig/", 1)[1]
    else:
        parts = cache_key.split("/")  # var/<style>/<stem>/<file>
        sub = parts[1] if len(parts) > 1 else "_divers"
        name = "__".join(parts[2:]) or "inconnu"
    name = name[:-4] if name.lower().endswith(".png") else name
    cache_path = os.path.join(THUMB_DIR, sub, name + ".png")
    try:
        if os.path.exists(cache_path) and \
           os.path.getmtime(cache_path) >= os.path.getmtime(src_path):
            with open(cache_path, "rb") as f:
                return f.read()
    except OSError:
        pass
    os.makedirs(os.path.dirname(cache_path), exist_ok=True)
    with Image.open(src_path) as im:
        im = im.convert("RGBA")
        im.thumbnail((THUMB_SIZE, THUMB_SIZE), Image.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, format="PNG")
    data = buf.getvalue()
    tmp = cache_path + ".tmp"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, cache_path)
    return data

# --- file de regeneration (un worker, ComfyUI serialise de toute facon) ---
_queue = []
_queue_lock = threading.Lock()
_current = None
_errors = []
_job_t0 = None
_durations = []
_style_durations = {}  # {style: [durees]} pour la page sante
_batch_total = 0
_batch_done = 0
_paused = False
_auto_paused = False  # pause posee par le watchdog (levee automatiquement)
_tagger_proc = None
QUEUE_FILE = os.path.join(xs.APP_DIR, "queue_state.json")


def _persist_queue():
    """Sauve la file (job en cours inclus) : survit aux redemarrages/crashs."""
    with _queue_lock:
        jobs = ([_current] if _current else []) + list(_queue)
    try:
        tmp = QUEUE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"jobs": jobs, "batch_total": _batch_total,
                       "batch_done": _batch_done}, f)
        os.replace(tmp, QUEUE_FILE)
    except OSError:
        pass


def _restore_queue():
    """Au demarrage : recharge la file interrompue, EN PAUSE (bouton reprendre)."""
    global _batch_total, _batch_done, _paused
    if not os.path.exists(QUEUE_FILE):
        return
    try:
        with open(QUEUE_FILE, "r", encoding="utf-8") as f:
            st = json.load(f)
    except Exception:
        return
    jobs = st.get("jobs") or []
    if not jobs:
        return
    global _job_seq
    _job_seq = max([j.get("id") or 0 for j in jobs] + [0])
    _tag_jobs(jobs)
    _queue.extend(jobs)
    _batch_total = st.get("batch_total") or len(jobs)
    _batch_done = st.get("batch_done") or 0
    _paused = True
    print("file restauree : %d generation(s) en attente (en pause)" % len(jobs))


def _launch_comfy():
    """Relance ComfyUI avec les parametres de launch_config.json."""
    try:
        with open(os.path.join(xs.APP_DIR, "launch_config.json"),
                  "r", encoding="utf-8") as f:
            cfg = json.load(f)
        py = os.path.expandvars(cfg["python"])
        main = os.path.expandvars(cfg["comfy_main"])
        args = [py, main, "--port", str(cfg.get("comfy_port", 8188))]
        for a in cfg.get("comfy_args", []):
            args.append(os.path.expandvars(a))
        subprocess.Popen(args, cwd=os.path.dirname(main),
                         creationflags=0x08000000)  # CREATE_NO_WINDOW
        return True
    except Exception as e:
        _errors.append("relance ComfyUI impossible : %s" % str(e)[:200])
        return False


_shutting_down = False  # arret de l'app demande : ne plus relancer ComfyUI


def _comfy_pids():
    """PIDs des processus ComfyUI : ligne de commande contenant le main.py de
    launch_config.json (le python du venv est un trampoline : parent + enfant),
    sinon le processus a l'ecoute sur le port de ComfyUI."""
    main = ""
    try:
        with open(os.path.join(xs.APP_DIR, "launch_config.json"),
                  "r", encoding="utf-8") as f:
            main = os.path.expandvars(json.load(f)["comfy_main"])
    except Exception:
        pass
    port = urllib.parse.urlparse(xs.COMFY_URL).port or 8188
    ps = ("$m=$env:PF_COMFY_MAIN; $ids=@();"
          "if($m){$ids+=Get-CimInstance Win32_Process | Where-Object "
          "{ $_.CommandLine -and $_.CommandLine.Contains($m) } | ForEach-Object ProcessId};"
          "$ids+=Get-NetTCPConnection -LocalPort %d -State Listen -EA SilentlyContinue "
          "| ForEach-Object OwningProcess;"
          "$ids | Sort-Object -Unique") % port
    try:
        out = subprocess.run(["powershell", "-NoProfile", "-Command", ps],
                             capture_output=True, text=True, timeout=30,
                             env=dict(os.environ, PF_COMFY_MAIN=main),
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        pids = {int(x) for x in out.stdout.split() if x.strip().isdigit()}
    except Exception:
        pids = set()
    pids.discard(os.getpid())
    return sorted(pids)


def _begin_shutdown():
    """Fige la file avant l'arret : plus de nouveau job, pas de reprise ni de
    relance automatique de ComfyUI ; la file est sauvegardee."""
    global _shutting_down, _paused, _auto_paused
    _shutting_down = True
    _paused = True
    _auto_paused = False
    _persist_queue()


def _stop_comfy(timeout=20):
    """Arrete ComfyUI (generation en cours interrompue) ; True si arrete."""
    xs.comfy_interrupt()
    for pid in _comfy_pids():
        subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"],
                       capture_output=True,
                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    t0 = time.time()
    while time.time() - t0 < timeout:
        if not xs.comfy_alive():
            return True
        time.sleep(0.5)
    return False


def _ensure_comfy():
    """Watchdog : verifie ComfyUI, le relance si mort, sinon met la file en pause."""
    global _paused, _auto_paused
    if _shutting_down:
        return False
    if xs.comfy_alive():
        if _auto_paused:
            _paused = False
            _auto_paused = False
        return True
    _errors.append("ComfyUI injoignable — tentative de relance automatique...")
    del _errors[:-20]
    if _launch_comfy():
        for _ in range(45):  # jusqu'a ~90 s de demarrage
            threading.Event().wait(2.0)
            if xs.comfy_alive():
                _errors.append("ComfyUI relance — reprise de la file")
                if _auto_paused:
                    _paused = False
                    _auto_paused = False
                return True
    _paused = True
    _auto_paused = True
    _errors.append("ComfyUI toujours injoignable — file mise en PAUSE "
                   "(reprendra automatiquement des qu'il repond)")
    del _errors[:-20]
    return False


def _is_conn_error(e):
    """ComfyUI injoignable ou connexion coupee (pas une erreur du job).

    Volontairement etroit : OSError englobe aussi TimeoutError, fichier
    introuvable, acces refuse... qui doivent echouer, pas boucler."""
    import http.client
    import urllib.error
    if isinstance(e, (ConnectionError, http.client.RemoteDisconnected)):
        return True
    if isinstance(e, urllib.error.URLError) \
       and not isinstance(e, urllib.error.HTTPError):
        return not isinstance(getattr(e, "reason", None), TimeoutError)
    msg = str(e).lower()
    return "10061" in msg or "refus" in msg


def _is_timeout(e):
    import urllib.error
    return isinstance(e, TimeoutError) or (
        isinstance(e, urllib.error.URLError)
        and isinstance(getattr(e, "reason", None), TimeoutError))


_RETRY_MAX = 3        # tentatives par job sur erreur transitoire (timeout)
_FAIL_PAUSE = 3       # echecs consecutifs -> file en pause (manuelle)
_consec_fail = 0


def _trash_png(style, stem, path):
    """Deplace une image generee vers la corbeille de l'app (restaurable).

    Nom prefixe par la date d'origine (restauree par /api/undelete) ;
    mtime du fichier corbeille = maintenant (base de la purge 7 jours)."""
    trash_dir = os.path.join(xs.PROJECT_DIR, "_appdata", "trash", style, stem)
    os.makedirs(trash_dir, exist_ok=True)
    tname = "%d__%s" % (int(os.path.getmtime(path)), os.path.basename(path))
    dest = os.path.join(trash_dir, tname)
    if os.path.exists(dest):
        base, ext = os.path.splitext(tname)
        k = 2
        while os.path.exists(dest):
            dest = os.path.join(trash_dir, "%s_%d%s" % (base, k, ext))
            k += 1
    os.replace(path, dest)
    os.utime(dest, None)


def _queue_status():
    """Etat de la file (partage entre /api/queue et le flux SSE /api/events)."""
    with _queue_lock:
        cur = ("%s/%s" % (_current["style"], _current["stem"])) if _current else None
        t0 = _job_t0
        pby = {}
        pkeys = {}
        for j in _queue:
            pby[j["style"]] = pby.get(j["style"], 0) + 1
            k = "%s/%s" % (j["style"], j["stem"])
            pkeys[k] = pkeys.get(k, 0) + 1
        if cur:
            pkeys[cur] = pkeys.get(cur, 0) + 1
        return {"pending": len(_queue), "current": cur,
                "pending_keys": pkeys,
                "errors": _errors,
                "elapsed": (time.time() - t0) if (cur and t0) else 0,
                "avg": (sum(_durations) / len(_durations)) if _durations else None,
                "batch_done": _batch_done,
                "batch_total": _batch_total,
                "pending_by_style": pby,
                "paused": _paused, "auto_paused": _auto_paused}


def _dir_size(path):
    total = 0
    for r_, _d, fs in os.walk(path):
        for f in fs:
            try:
                total += os.path.getsize(os.path.join(r_, f))
            except OSError:
                pass
    return total


def _thumb_cleanup():
    """Supprime les miniatures orphelines (source disparue ou jeu supprime).

    Renvoie (nb de fichiers supprimes, octets liberes)."""
    root = os.path.join(xs.APP_DIR, ".thumbs")
    if not os.path.isdir(root):
        return 0, 0
    games = {g["id"]: g["work_dir"] for g in xs.load_games()["games"]}
    removed, freed = 0, 0

    def _rm(p0):
        nonlocal removed, freed
        try:
            freed += os.path.getsize(p0)
            os.remove(p0)
            removed += 1
        except OSError:
            pass

    for gid in os.listdir(root):
        gdir = os.path.join(root, gid)
        if not os.path.isdir(gdir):
            continue
        work = games.get(gid)
        if not work:
            for r_, _d, fs in os.walk(gdir):
                for f in fs:
                    _rm(os.path.join(r_, f))
            continue
        for sub in os.listdir(gdir):
            sdir = os.path.join(gdir, sub)
            if not os.path.isdir(sdir):
                continue
            for f in os.listdir(sdir):
                if not f.lower().endswith(".png"):
                    continue
                base = f[:-4]
                if sub == "_originals":
                    src = os.path.join(work, "_originals", base + ".png")
                else:
                    stem, _, rest = base.partition("__")
                    src = os.path.join(work, "stylized", sub, stem,
                                       rest + ".png") if rest else ""
                if not src or not os.path.exists(src):
                    _rm(os.path.join(sdir, f))
    return removed, freed


def _purge_trash():
    """Supprime definitivement les elements en corbeille depuis plus de 7 jours."""
    troot = os.path.join(xs.PROJECT_DIR, "_appdata", "trash")
    cutoff = time.time() - 7 * 86400
    for r_, _d, fs in os.walk(troot):
        for f0 in fs:
            p0 = os.path.join(r_, f0)
            try:
                if os.path.getmtime(p0) < cutoff:
                    os.remove(p0)
            except OSError:
                pass


_job_seq = 0


def _tag_jobs(jobs):
    """Identifiant stable par job (annulation / reordonnancement cibles)."""
    global _job_seq
    for j in jobs:
        if not j.get("id"):
            _job_seq += 1
            j["id"] = _job_seq


def _enqueue(jobs, front=False):
    """Ajoute des jobs (front=True : prioritaires, passent devant les batches)."""
    global _batch_total, _batch_done
    with _queue_lock:
        _tag_jobs(jobs)
        if not _queue and _current is None:
            _batch_total = 0
            _batch_done = 0
        if front:
            _queue[0:0] = jobs
        else:
            _queue.extend(jobs)
        _batch_total += len(jobs)
    _persist_queue()


def _worker():
    global _current, _job_t0, _batch_done, _paused, _auto_paused, _consec_fail
    while True:
        if _paused:
            # pause posee par le watchdog : reessayer ComfyUI periodiquement
            if _auto_paused and not _shutting_down and xs.comfy_alive():
                _paused = False
                _auto_paused = False
                _errors.append("ComfyUI repond a nouveau — reprise de la file")
                del _errors[:-20]
            else:
                threading.Event().wait(3.0)
                continue
        job = None
        with _queue_lock:
            if _queue:
                job = _queue.pop(0)
                _current = job
        if job is None:
            _current = None
            threading.Event().wait(1.0)
            continue
        if not _ensure_comfy():
            with _queue_lock:
                _queue.insert(0, job)
                _current = None
            _persist_queue()
            continue
        _persist_queue()
        _job_t0 = time.time()
        try:
            cfg = xs.load_styles()
            s = load_settings()
            apply_runtime_settings(s)
            portraits = {p["stem"]: p for p in xs.list_portraits()}
            dn = job.get("denoise")
            if dn is None and s.get("default_denoise") is not None:
                dn = s["default_denoise"]
            if job["style"] == xs.CUSTOM_KEY:
                if dn is not None:
                    job = dict(job, denoise=dn)
                xs.generate_custom(portraits[job["stem"]], job)
            else:
                xs.generate_variant(cfg, job["style"], portraits[job["stem"]],
                                    seed=job.get("seed"),
                                    denoise=dn,
                                    pos_extra=job.get("pos"),
                                    neg_extra=job.get("neg"),
                                    boost=bool(s.get("boost")),
                                    lora_strength=job.get("lora_strength"),
                                    cnet_strength=job.get("cnet_strength"),
                                    cnet_end=job.get("cnet_end"),
                                    checkpoint=job.get("checkpoint"),
                                    lora_enabled=job.get("lora_enabled", True),
                                    auto_tags=job.get("auto_tags", True),
                                    mask_mode=job.get("mask_mode"))
            _durations.append(time.time() - _job_t0)
            del _durations[:-10]
            # temps moyens par style (page sante)
            _style_durations.setdefault(job["style"], []).append(
                time.time() - _job_t0)
            del _style_durations[job["style"]][:-20]
            _consec_fail = 0
        except Exception as e:
            conn = _is_conn_error(e)
            tries = job.get("_retries", 0)
            if conn or (_is_timeout(e) and tries < _RETRY_MAX):
                # erreur transitoire : le job n'est pas consomme, il repart en
                # tete de file. Coupure ComfyUI -> pause levee par le watchdog
                # (sans limite : on attend ComfyUI). Timeout -> nombre de
                # tentatives limite, et la generation bloquee est interrompue.
                job = dict(job, _retries=tries + (0 if conn else 1))
                if not conn:
                    xs.comfy_interrupt()
                with _queue_lock:
                    _queue.insert(0, job)
                    _current = None
                _errors.append(
                    "connexion ComfyUI perdue — job remis en file" if conn else
                    "%s/%s : %s — nouvelle tentative %d/%d" % (
                        job["style"], job["stem"], str(e)[:120],
                        job["_retries"], _RETRY_MAX))
                del _errors[:-20]
                if conn:
                    _paused = True
                    _auto_paused = True
                _persist_queue()
                _job_t0 = None
                continue
            _errors.append("%s/%s : %s" % (job["style"], job["stem"], str(e)[:300]))
            del _errors[:-20]
            _consec_fail += 1
            if _consec_fail >= _FAIL_PAUSE:
                # plusieurs echecs d'affilee : ne pas vider la file en erreurs
                _paused = True
                _auto_paused = False
                _consec_fail = 0
                _errors.append("%d générations d'affilée en échec — file mise en "
                               "PAUSE : vérifier ComfyUI puis Reprendre" % _FAIL_PAUSE)
                del _errors[:-20]
        _batch_done += 1
        _current = None
        _job_t0 = None
        _persist_queue()


_restore_queue()
threading.Thread(target=_worker, daemon=True).start()


def _startup_maintenance():
    """Purge des miniatures orphelines au demarrage (en arriere-plan)."""
    time.sleep(10)
    try:
        n, b = _thumb_cleanup()
        if n:
            print("miniatures orphelines purgees : %d (%.1f Mo)" % (n, b / 1e6))
    except Exception:
        pass


threading.Thread(target=_startup_maintenance, daemon=True).start()


def list_variants():
    out = {}
    if not os.path.isdir(xs.STYLIZED_DIR):
        return out
    for style in os.listdir(xs.STYLIZED_DIR):
        sdir = os.path.join(xs.STYLIZED_DIR, style)
        if not os.path.isdir(sdir):
            continue
        for stem in os.listdir(sdir):
            vdir = os.path.join(sdir, stem)
            if os.path.isdir(vdir):
                files = [f for f in os.listdir(vdir) if f.endswith(".png")]
                files.sort(key=lambda f: os.path.getmtime(os.path.join(vdir, f)))
                if files:
                    out["%s/%s" % (style, stem)] = files
    return out


# Interface web : servie depuis static/ (index.html, app.css, app.js).
# Modifier ces fichiers ne demande PAS de redemarrer le serveur (F5 suffit).


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _json(self, obj, code=200):
        data = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _file(self, path):
        path = os.path.abspath(path)
        if not path.startswith(xs.PROJECT_DIR) or not os.path.exists(path):
            self.send_response(404)
            self.end_headers()
            return
        with open(path, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", "image/png")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _thumb(self, src_path, cache_key):
        try:
            data = get_thumb(src_path, cache_key)
        except Exception:
            data = None
        if data is None:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "image/png")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "max-age=86400")
        self.end_headers()
        self.wfile.write(data)

    def _serve_static(self, name, ctype):
        # lu a chaque requete : modifier static/ ne demande pas de redemarrage
        path = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                            "static", name)
        try:
            with open(path, "rb") as f:
                data = f.read()
        except OSError:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        p = urllib.parse.unquote(self.path)
        if p == "/":
            self._serve_static("index.html", "text/html; charset=utf-8")
        elif p == "/static/app.css":
            self._serve_static("app.css", "text/css; charset=utf-8")
        elif p == "/static/app.js":
            self._serve_static("app.js", "text/javascript; charset=utf-8")
        elif p == "/static/i18n.js":
            self._serve_static("i18n.js", "text/javascript; charset=utf-8")
        elif p.startswith("/contact_sheet.png"):
            self._file(os.path.join(xs.EXPORT_DIR, "contact_sheet.png"))
        elif p == "/app.ico":
            # icone de l'app (notifications) — hors work_dir, donc pas _file()
            ico = os.path.join(xs.APP_DIR, "app.ico")
            if not os.path.exists(ico):
                self.send_response(404)
                self.end_headers()
                return
            with open(ico, "rb") as f:
                data = f.read()
            self.send_response(200)
            self.send_header("Content-Type", "image/x-icon")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "max-age=86400")
            self.end_headers()
            self.wfile.write(data)
        elif p == "/api/state":
            cfg = xs.load_styles()
            d = cfg["defaults"]
            s_app = load_settings()
            game = xs.current_game()
            styles = [{"key": k, "label": v["label"],
                       "lora_strength": v.get("lora_strength", 0.9),
                       "denoise": v.get("denoise", d["denoise"]),
                       "cnet_strength": v.get("cnet_strength", d["cnet_strength"]),
                       "cnet_end": v.get("cnet_end", d["cnet_end"]),
                       "base": v["base"],
                       "lora": v.get("lora"),
                       "checkpoint": (v.get("checkpoint")
                                      or s_app.get("checkpoint_" + v["base"])
                                      or d[v["base"]]["checkpoint"])}
                      for k, v in cfg["styles"].items()]
            styles.sort(key=lambda s: s["label"].lower())
            self._json({"styles": styles,
                        "portraits": [{"stem": x["stem"], "name": x["name"]}
                                      for x in xs.list_portraits()],
                        "kinds": xs.portrait_kinds(),
                        "variants": list_variants(),
                        "selections": xs.load_selections(),
                        "excluded": sorted(xs.load_excluded()),
                        "order": xs.load_order(),
                        "meta": xs.load_portrait_meta(),
                        "framing": xs.framing_map(),
                        "words": xs.load_portrait_words(),
                        "final": xs.load_final(),
                        "settings": load_settings(),
                        "support_due": SUPPORT_DUE,
                        "game": dict(game, destination=xs.game_destination(game)),
                        "games": [dict(x, destination=xs.game_destination(x))
                                  for x in xs.load_games()["games"]],
                        "tags_done": len(xs.load_portrait_tags()) > 0,
                        "tags": xs.load_portrait_tags(),
                        "defaults": {
                            "pony_prefix": cfg["defaults"]["pony"]["prefix"],
                            "pony_negative": cfg["defaults"]["pony"]["negative"],
                            "il_prefix": cfg["defaults"]["illustrious"]["prefix"],
                            "il_negative": cfg["defaults"]["illustrious"]["negative"],
                            "suffix": cfg["defaults"]["suffix"]}})
        elif p == "/api/tagger_status":
            running = _tagger_proc is not None and _tagger_proc.poll() is None
            prog = {}
            pf = os.path.join(os.path.dirname(xs.TAGS_FILE), "tagger_progress.json")
            try:
                with open(pf, "r", encoding="utf-8") as f:
                    prog = json.load(f)
            except (OSError, ValueError):
                prog = {}
            rc = None if (_tagger_proc is None or running) else _tagger_proc.returncode
            self._json({"running": running, "rc": rc, "progress": prog,
                        "tagged": len(xs.load_portrait_tags())})
        elif p == "/api/queue":
            self._json(_queue_status())
        elif p == "/api/export_progress":
            # phase de l'export / restauration en cours (animation d'attente)
            st = dict(xs.PROGRESS)
            st["elapsed"] = (time.time() - st["started"]) if st.get("running") and st.get("started") else 0
            self._json(st)
        elif p == "/api/health":
            # page sante : etat ComfyUI, VRAM, temps moyens, tailles des caches
            alive = xs.comfy_alive()
            vram = None
            dev = None
            if alive:
                try:
                    st = xs._get_json("/system_stats")
                    g = (st.get("devices") or [{}])[0]
                    dev = g.get("name")
                    vram = {"free": g.get("vram_free"),
                            "total": g.get("vram_total")}
                except Exception:
                    pass
            savg = {k: sum(v) / len(v)
                    for k, v in _style_durations.items() if v}
            self._json({"comfy_alive": alive, "comfy_url": xs.COMFY_URL,
                        "device": dev, "vram": vram, "style_avg": savg,
                        "thumbs_bytes": _dir_size(
                            os.path.join(xs.APP_DIR, ".thumbs")),
                        "trash_bytes": _dir_size(
                            os.path.join(xs.PROJECT_DIR, "_appdata", "trash")),
                        "errors": _errors[-5:]})
        elif p == "/api/queue_jobs":
            # liste detaillee des jobs en attente (annulation / reordonnancement)
            with _queue_lock:
                jobs = [{"id": j.get("id"), "style": j.get("style"),
                         "stem": j.get("stem")} for j in _queue]
            self._json({"jobs": jobs})
        elif p == "/api/events":
            # Server-Sent Events : pousse l'etat de la file des qu'il change
            # (plus un battement de coeur toutes les ~10 s). Remplace le
            # polling cote client ; un thread par client connecte.
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.end_headers()
            last = None
            beat = 0.0
            try:
                while True:
                    st = _queue_status()
                    # l'elapsed bouge en continu : on ne reveille le client
                    # que sur vrai changement (ou toutes les secondes si un
                    # job tourne, pour le chrono)
                    key = (st["pending"], st["current"], st["paused"],
                           st["batch_done"], st["batch_total"],
                           int(st["elapsed"]))
                    now = time.time()
                    if key != last or now - beat > 10:
                        last = key
                        beat = now
                        payload = json.dumps(st)
                        self.wfile.write(("data: " + payload + "\n\n").encode("utf-8"))
                        self.wfile.flush()
                    time.sleep(0.4)
            except (BrokenPipeError, ConnectionAbortedError,
                    ConnectionResetError, OSError):
                pass
            return
        elif p == "/api/checkpoints":
            try:
                names = xs._get_json("/models/checkpoints")
            except Exception:
                names = []
            self._json({"checkpoints": names})
        elif p == "/api/loras":
            try:
                names = xs._get_json("/models/loras")
            except Exception:
                names = []
            self._json({"loras": names})
        elif p.startswith("/api/recent"):
            try:
                n = int(urllib.parse.parse_qs(
                    urllib.parse.urlparse(p).query).get("n", ["60"])[0])
            except (ValueError, IndexError):
                n = 60
            items = []
            if os.path.isdir(xs.STYLIZED_DIR):
                for style in os.listdir(xs.STYLIZED_DIR):
                    sdir = os.path.join(xs.STYLIZED_DIR, style)
                    if not os.path.isdir(sdir):
                        continue
                    for stem in os.listdir(sdir):
                        vdir = os.path.join(sdir, stem)
                        if not os.path.isdir(vdir):
                            continue
                        for f in os.listdir(vdir):
                            if f.endswith(".png"):
                                try:
                                    mt = os.path.getmtime(os.path.join(vdir, f))
                                except OSError:
                                    continue
                                items.append((mt, style, stem, f))
            items.sort(reverse=True)
            now = time.time()
            counts = {"minute": 0, "hour": 0, "day": 0}
            for m, _, _, _ in items:
                age = now - m
                if age > 86400:
                    break  # items est trie du plus recent au plus ancien
                counts["day"] += 1
                if age <= 3600:
                    counts["hour"] += 1
                if age <= 60:
                    counts["minute"] += 1
            # n = 0 : toutes les images
            keep = items if n <= 0 else items[:min(n, 20000)]
            self._json({"items": [{"style": s, "stem": st, "file": f, "mtime": m}
                                  for m, s, st, f in keep],
                        "total": len(items), "counts": counts})
        elif p.startswith("/api/fmtime"):
            # date de generation d'une variante (mtime du fichier)
            q = urllib.parse.parse_qs(urllib.parse.urlparse(p).query)
            rel = (q.get("path") or [""])[0]
            path = os.path.abspath(os.path.join(xs.STYLIZED_DIR, *rel.split("/")))
            mt = None
            if path.startswith(os.path.abspath(xs.STYLIZED_DIR)) \
               and os.path.exists(path):
                mt = os.path.getmtime(path)
            self._json({"mtime": mt})
        elif p == "/api/export_info":
            # export precedent (mod ou pack) : confirme avant d'en refaire un
            try:
                self._json(xs.previous_export_info())
            except Exception as e:
                self._json({"exists": False, "error": str(e)[:200]})
        elif p.startswith("/api/genparams"):
            # parametres de generation d'une image (chunk PNG 'parameters',
            # format A1111 ecrit par save_png_with_params), parses en champs
            q = urllib.parse.parse_qs(urllib.parse.urlparse(p).query)
            rel = (q.get("path") or [""])[0]
            path = os.path.abspath(os.path.join(xs.STYLIZED_DIR, *rel.split("/")))
            out = {}
            txt = ""
            if path.startswith(os.path.abspath(xs.STYLIZED_DIR)) \
               and os.path.exists(path):
                try:
                    with Image.open(path) as im:
                        txt = (getattr(im, "text", None) or {}).get("parameters") or ""
                except Exception:
                    txt = ""
            if txt:
                import re
                first = txt.split("\n", 1)[0]
                m = re.search(r"<lora:([^:>]+):([0-9.]+)>", first)
                if m:
                    out["lora"] = m.group(1)
                    out["lora_strength"] = float(m.group(2))
                    first = first[:m.start()].rstrip()
                out["positive"] = first
                m = re.search(r"^Negative prompt: (.*)$", txt, re.M)
                if m:
                    out["negative"] = m.group(1)
                for key, pat, conv in (
                        ("steps", r"Steps: (\d+)", int),
                        ("sampler", r"Sampler: ([^,]+)", str),
                        ("cfg", r"CFG scale: ([\d.]+)", float),
                        ("seed", r"Seed: (\d+)", int),
                        ("model", r"Model: (.*?), Denoising", str),
                        ("denoise", r"Denoising strength: ([\d.]+)", float),
                        ("cnet_type", r"ControlNet: union-(\w+)", str),
                        ("cnet_strength", r"ControlNet: union-\w+ \(strength ([\d.]+)", float),
                        ("cnet_end", r"end ([\d.]+)\)", float)):
                    m = re.search(pat, txt)
                    if m:
                        out[key] = conv(m.group(1))
                # mots ajoutes via le popup a la generation : le positif complet =
                # tags perso + base du style + suffixe + EXTRAS -> on coupe apres
                # le suffixe ; le negatif = base + EXTRAS + tags sexe -> on retire
                # la base au debut et les tags sexe a la fin.
                try:
                    parts_rel = rel.split("/")
                    style_key, stem0 = parts_rel[0], parts_rel[1]
                    cfg = xs.load_styles()
                    st = cfg["styles"].get(style_key)
                    if st and out.get("positive"):
                        sfx = cfg["defaults"]["suffix"]
                        base_px = cfg["defaults"][st["base"]]["prefix"] + st["prompt"]
                        out["base_pos"] = base_px + sfx
                        for cand in {sfx,
                                     sfx.replace("looking ahead", "looking at viewer"),
                                     sfx.replace("looking at viewer", "looking ahead")}:
                            i = out["positive"].rfind(cand)
                            if i >= 0:
                                out["pos_extra"] = out["positive"][i + len(cand):].strip(" ,")
                                out["base_pos"] = base_px + cand
                                break
                    if st and out.get("negative"):
                        base_neg = cfg["defaults"][st["base"]]["negative"] \
                            + st.get("negative_extra", "")
                        out["base_neg"] = base_neg
                        neg = out["negative"]
                        if neg.startswith(base_neg):
                            mid = neg[len(base_neg):].strip(" ,")
                            _pp, pneg = xs.portrait_prompt_tags(stem0)
                            if pneg and mid.endswith(pneg):
                                mid = mid[:-len(pneg)].strip(" ,")
                            out["neg_extra"] = mid
                except Exception:
                    pass
            self._json(out)
        elif p.startswith("/api/geninfo"):
            # l'image porte-t-elle des infos de generation (chunk PNG
            # 'parameters') ? les uploads/customs n'en ont pas.
            q = urllib.parse.parse_qs(urllib.parse.urlparse(p).query)
            rel = (q.get("path") or [""])[0]
            path = os.path.abspath(os.path.join(xs.STYLIZED_DIR, *rel.split("/")))
            has = False
            if path.startswith(os.path.abspath(xs.STYLIZED_DIR)) \
               and os.path.exists(path):
                try:
                    with Image.open(path) as im:
                        has = bool((getattr(im, "text", None) or {}).get("parameters"))
                except Exception:
                    has = False
            self._json({"has_info": has})
        elif p.startswith("/thumb/original/"):
            stem = p.split("/thumb/original/", 1)[1]
            self._thumb(os.path.join(xs.ORIGINALS_DIR, stem + ".png"), "orig/" + stem)
        elif p.startswith("/thumb/var/"):
            rest = p.split("/thumb/var/", 1)[1]
            self._thumb(os.path.join(xs.STYLIZED_DIR, *rest.split("/")), "var/" + rest)
        elif p.startswith("/img/original/"):
            stem = p.split("/img/original/", 1)[1]
            self._file(os.path.join(xs.ORIGINALS_DIR, stem + ".png"))
        elif p.startswith("/img/var/"):
            rest = p.split("/img/var/", 1)[1]
            self._file(os.path.join(xs.STYLIZED_DIR, *rest.split("/")))
        else:
            self.send_response(404)
            self.end_headers()

    def do_POST(self):
        p = self.path
        if p.startswith("/api/upload_custom"):
            # corps binaire (image), pas du JSON
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(p).query)
            stem = (qs.get("stem", [""])[0]).strip()
            portraits = {x["stem"] for x in xs.list_portraits()}
            if stem not in portraits:
                self._json({"ok": False, "error": "portrait inconnu"}, 400)
                return
            try:
                length = int(self.headers.get("Content-Length", 0))
                data = self.rfile.read(length)
                out = xs.save_custom_upload(stem, data)
                self._json({"ok": True, "file": os.path.basename(out)})
            except Exception as e:
                self._json({"ok": False, "error": str(e)[:200]}, 400)
            return
        length = int(self.headers.get("Content-Length", 0))
        body = json.loads(self.rfile.read(length) or b"{}")
        if p == "/api/select":
            sel = xs.load_selections()
            sel[body["key"]] = body.get("file")
            xs.save_selections(sel)
            self._json({"ok": True})
        elif p == "/api/regen":
            n = max(1, min(50, int(body.get("count", 1))))
            job = {"style": body["style"], "stem": body["stem"],
                   "denoise": body.get("denoise"),
                   "auto_tags": not body.get("no_auto_tags"),
                   "pos": body.get("pos"), "neg": body.get("neg"),
                   "lora_strength": body.get("lora_strength"),
                   "cnet_strength": body.get("cnet_strength"),
                   "cnet_end": body.get("cnet_end"),
                   "seed": body.get("seed"),
                   "checkpoint": body.get("checkpoint"),
                   "lora_enabled": body.get("lora_enabled", True),
                   "lora": body.get("lora"), "source": body.get("source"),
                   "steps": body.get("steps"), "cfg": body.get("cfg"),
                   "mask_mode": body.get("mask_mode")}
            # ordre chronologique des demandes ; front=True seulement si
            # demande explicitement prioritaire (bouton "Generer en priorite").
            # seed explicite + plusieurs exemplaires : seed incrementee par
            # copie (sinon N images identiques)
            jobs = []
            for i in range(n):
                j = dict(job)
                if j.get("seed") is not None and i:
                    j["seed"] = int(j["seed"]) + i
                jobs.append(j)
            _enqueue(jobs, front=bool(body.get("front")))
            self._json({"ok": True, "queued": n})
        elif p.startswith("/api/upload_custom"):
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(p).query)
            stem = (qs.get("stem", [""])[0]).strip()
            portraits = {x["stem"] for x in xs.list_portraits()}
            if stem not in portraits:
                self._json({"ok": False, "error": "portrait inconnu"}, 400)
                return
            try:
                length = int(self.headers.get("Content-Length", 0))
                data = self.rfile.read(length)
                out = xs.save_custom_upload(stem, data)
                self._json({"ok": True, "file": os.path.basename(out)})
            except Exception as e:
                self._json({"ok": False, "error": str(e)[:200]}, 400)
        elif p == "/api/pick_dir":
            try:
                out = subprocess.run(
                    ["powershell", "-NoProfile", "-STA", "-Command",
                     "Add-Type -AssemblyName System.Windows.Forms;"
                     "$top=New-Object System.Windows.Forms.Form -Property @{TopMost=$true};"
                     "$f=New-Object System.Windows.Forms.FolderBrowserDialog;"
                     "$f.Description='PortraitForge - choisir un répertoire';"
                     "if($f.ShowDialog($top) -eq 'OK'){Write-Output $f.SelectedPath}"],
                    capture_output=True, text=True, timeout=300)
                path = (out.stdout or "").strip()
            except Exception:
                path = ""
            self._json({"path": path})
        elif p == "/api/tagger_run":
            global _tagger_proc
            if _tagger_proc is not None and _tagger_proc.poll() is None:
                self._json({"ok": False, "error": "analyse déjà en cours"})
                return
            # force : re-analyse TOUTES les textures ; sinon seulement les
            # nouvelles (jamais analysees)
            _tagger_proc = subprocess.Popen(
                [sys.executable, os.path.join(xs.APP_DIR, "tagger.py")]
                + (["--force"] if body.get("force") else []),
                cwd=xs.APP_DIR,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            self._json({"ok": True})
        elif p == "/api/queue_ctl":
            global _paused, _batch_total, _auto_paused
            act = body.get("action")
            if act == "pause":
                _paused = True
                _auto_paused = False  # pause voulue par l'utilisateur
            elif act == "resume":
                _paused = False
                _auto_paused = False
            elif act == "clear":
                with _queue_lock:
                    n = len(_queue)
                    _queue.clear()
                    _batch_total = max(0, _batch_total - n)
            _persist_queue()
            self._json({"ok": True, "paused": _paused})
        elif p == "/api/defaults_cfg":
            cfg_path = os.path.join(xs.APP_DIR, "styles.json")
            with open(cfg_path, "r", encoding="utf-8") as f:
                cfg = json.load(f)
            d = cfg["defaults"]
            if body.get("pony_prefix") is not None:
                d["pony"]["prefix"] = body["pony_prefix"]
            if body.get("pony_negative") is not None:
                d["pony"]["negative"] = body["pony_negative"]
            if body.get("il_prefix") is not None:
                d["illustrious"]["prefix"] = body["il_prefix"]
            if body.get("il_negative") is not None:
                d["illustrious"]["negative"] = body["il_negative"]
            if body.get("suffix") is not None:
                d["suffix"] = body["suffix"]
            with open(cfg_path, "w", encoding="utf-8") as f:
                json.dump(cfg, f, indent=2, ensure_ascii=False)
            self._json({"ok": True})
        elif p == "/api/games_select":
            if switch_game(body.get("id")):
                self._json({"ok": True})
            else:
                self._json({"ok": False, "error": "jeu inconnu"}, 404)
        elif p == "/api/games_add":
            name = (body.get("name") or "").strip()
            work = (body.get("work_dir") or "").strip().strip('"')
            pack = (body.get("pack_dir") or "").strip().strip('"')
            if not name or not os.path.isdir(work):
                self._json({"ok": False,
                            "error": "nom manquant ou répertoire de travail introuvable"}, 400)
                return
            if not os.path.isdir(os.path.join(work, "_originals")):
                self._json({"ok": False,
                            "error": "le répertoire de travail doit contenir un sous-dossier _originals avec les images d'origine"}, 400)
                return
            gid = "".join(c if c.isalnum() else "_" for c in name.lower()).strip("_") or "jeu"
            g = xs.load_games()
            base_gid, i = gid, 2
            while any(x["id"] == gid for x in g["games"]):
                gid = "%s_%d" % (base_gid, i)
                i += 1
            g["games"].append({"id": gid, "name": name,
                               "work_dir": os.path.abspath(work),
                               "pack_dir": os.path.abspath(pack) if pack else ""})
            xs.save_games(g)
            switch_game(gid)
            self._json({"ok": True, "id": gid})
        elif p == "/api/game_pack":
            # destination du jeu courant : pack_dir (pack classique) ou, pour un
            # exporteur externe, le dossier load de l'emulateur + le nom du mod
            g = xs.load_games()
            for game in g["games"]:
                if game["id"] == g.get("current"):
                    if "pack_dir" in body:
                        game["pack_dir"] = (body.get("pack_dir") or "").strip().strip('"')
                    ex = game.get("exporter")
                    if isinstance(ex, dict):
                        old = xs.game_destination(game)
                        for k in ("load_dir", "mod_name"):
                            if k in body:
                                ex[k] = (body.get(k) or "").strip().strip('"')
                        new = xs.game_destination(game)
                        old_root, new_root = os.path.dirname(old), os.path.dirname(new)
                        if old != new and os.path.isdir(old) and not os.path.exists(new_root):
                            # mod deja construit : on le deplace sous son nouveau nom/dossier
                            try:
                                import shutil
                                os.makedirs(os.path.dirname(new_root), exist_ok=True)
                                shutil.move(old_root, new_root)
                            except OSError:
                                pass
                    xs.save_games(g)
                    xs.set_game(game)
                    self._json({"ok": True, "destination": xs.game_destination(game)})
                    return
            self._json({"ok": False, "error": "jeu courant introuvable"}, 404)
        elif p == "/api/shutdown":
            # fermeture de l'app : 1) ComfyUI (apres avoir fige la file),
            # 2) le serveur, une fois la reponse envoyee
            _begin_shutdown()
            if body.get("step") == "comfy":
                ok = _stop_comfy()
                self._json({"ok": ok, "comfy_stopped": ok})
                return
            # etape 2 : le serveur (la file en attente est deja sauvegardee et
            # sera proposee, en pause, au prochain lancement)
            _persist_queue()
            self._json({"ok": True, "server": "stopping"})
            threading.Timer(0.8, lambda: os._exit(0)).start()
        elif p == "/api/game_mask":
            # contour par defaut des images du jeu courant (strict si absent)
            g = xs.load_games()
            for game in g["games"]:
                if game["id"] == g.get("current"):
                    if body.get("mask_mode") in xs.MASK_MODES:
                        game["mask_mode"] = body["mask_mode"]
                    else:
                        game.pop("mask_mode", None)
                    xs.save_games(g)
                    break
            self._json({"ok": True})
        elif p == "/api/game_suffix":
            # suffixe de prompt propre au jeu courant (vide = suffixe commun)
            g = xs.load_games()
            for game in g["games"]:
                if game["id"] == g.get("current"):
                    sfx = (body.get("suffix") or "").strip()
                    if sfx:
                        game["suffix"] = sfx
                    else:
                        game.pop("suffix", None)
                    xs.save_games(g)
                    break
            self._json({"ok": True})
        elif p == "/api/remove_installed":
            xs.progress_start("remove")
            xs.progress(phase="remove")
            try:
                r = xs.remove_installed()
            finally:
                xs.progress_end()
            self._json({"ok": True, "removed": r["removed"],
                        "restored_backups": r["restored_backups"],
                        "pack_found": r["pack_found"], "mod": r.get("mod")})
        elif p == "/api/restore_originals":
            xs.progress_start("restore")
            xs.progress(phase="remove")
            try:
                r = xs.restore_originals()
            finally:
                xs.progress_end()
            self._json({"ok": True, "restored": r["restored"],
                        "pack_found": r["pack_found"], "mod": r.get("mod")})
        elif p == "/api/select_auto":
            excluded = xs.load_excluded()
            sel = xs.load_selections()
            n = 0
            for pt in xs.list_portraits():
                if pt["stem"] in excluded:
                    continue
                key = "%s/%s" % (body["style"], pt["stem"])
                vdir = os.path.join(xs.STYLIZED_DIR, body["style"], pt["stem"])
                if not os.path.isdir(vdir):
                    continue
                files = [f for f in os.listdir(vdir) if f.endswith(".png")]
                if not files:
                    continue
                if sel.get(key) in files:
                    continue  # selection explicite existante conservee
                newest = max(files,
                             key=lambda f: os.path.getmtime(os.path.join(vdir, f)))
                sel[key] = newest
                n += 1
            xs.save_selections(sel)
            self._json({"ok": True, "selected": n})
        elif p == "/api/regen_all":
            excluded = xs.load_excluded()
            count = max(1, min(50, int(body.get("count")
                                       or load_settings().get("gen_all_count", 2))))
            base = {"style": body["style"], "denoise": body.get("denoise"),
                    "pos": body.get("pos"), "neg": body.get("neg"),
                    "lora_strength": body.get("lora_strength"),
                    "cnet_strength": body.get("cnet_strength"),
                    "cnet_end": body.get("cnet_end"),
                    "checkpoint": body.get("checkpoint"),
                    "lora_enabled": body.get("lora_enabled", True),
                    "lora": body.get("lora"), "source": body.get("source"),
                    "steps": body.get("steps"), "cfg": body.get("cfg"),
                   "mask_mode": body.get("mask_mode")}
            sex = body.get("sex")
            # filtres de l'interface (nom, type) : liste explicite de stems
            only = set(body["stems"]) if isinstance(body.get("stems"), list) else None
            meta = xs.load_portrait_meta()
            jobs = []
            for pt in xs.list_portraits():
                if pt["stem"] in excluded:
                    continue
                if only is not None and pt["stem"] not in only:
                    continue
                if sex and ((meta.get(pt["stem"]) or {}).get("sex") or "male") != sex:
                    continue
                if body["style"] == xs.CUSTOM_KEY and \
                   not xs.list_style_variants(xs.CUSTOM_KEY, pt["stem"]):
                    continue  # categorie Custom : seulement les persos qui y ont des images
                for _ in range(count):
                    jobs.append(dict(base, stem=pt["stem"]))
            _enqueue(jobs)
            self._json({"ok": True, "queued": len(jobs)})
        elif p == "/api/regen_perso":
            # X generations de CE personnage dans CHACUN des styles actifs
            n = max(1, min(50, int(body.get("count", 1))))
            hidden = set(load_settings().get("hidden_styles") or [])
            cfg = xs.load_styles()
            keys = [k for k in cfg["styles"] if k not in hidden]
            jobs = []
            for sk in keys:
                for _ in range(n):
                    jobs.append({"style": sk, "stem": body["stem"],
                                 "pos": body.get("pos"), "neg": body.get("neg"),
                                 "mask_mode": body.get("mask_mode")})
            _enqueue(jobs, front=bool(body.get("front")))
            self._json({"ok": True, "queued": len(jobs), "styles": len(keys)})
        elif p == "/api/regen_missing":
            variants = list_variants()
            excluded = xs.load_excluded()
            selections = xs.load_selections()
            count = max(1, min(50, int(body.get("count")
                                       or load_settings().get("regen_count", 2))))
            base = {"style": body["style"], "denoise": body.get("denoise"),
                    "pos": body.get("pos"), "neg": body.get("neg"),
                    "lora_strength": body.get("lora_strength"),
                    "cnet_strength": body.get("cnet_strength"),
                    "cnet_end": body.get("cnet_end"),
                    "checkpoint": body.get("checkpoint"),
                    "lora_enabled": body.get("lora_enabled", True),
                    "mask_mode": body.get("mask_mode")}
            sex = body.get("sex")
            # filtres de l'interface (nom, type) : liste explicite de stems
            only = set(body["stems"]) if isinstance(body.get("stems"), list) else None
            meta = xs.load_portrait_meta()
            jobs = []
            for pt in xs.list_portraits():
                if pt["stem"] in excluded:
                    continue
                if only is not None and pt["stem"] not in only:
                    continue
                if sex and ((meta.get(pt["stem"]) or {}).get("sex") or "male") != sex:
                    continue
                key = "%s/%s" % (body["style"], pt["stem"])
                chosen = selections.get(key)
                if chosen and chosen in (variants.get(key) or []):
                    continue  # deja une selection explicite
                for _ in range(count):
                    jobs.append(dict(base, stem=pt["stem"]))
            _enqueue(jobs)
            self._json({"ok": True, "queued": len(jobs)})
        elif p == "/api/delete":
            fname = os.path.basename(body["file"])
            path = os.path.abspath(os.path.join(
                xs.STYLIZED_DIR, body["style"], body["stem"], fname))
            if not path.startswith(os.path.abspath(xs.STYLIZED_DIR)) \
               or not path.endswith(".png") or not os.path.exists(path):
                self._json({"ok": False, "error": "chemin invalide"}, 400)
                return
            # corbeille (annulable) : nom prefixe par la date d'origine,
            # mtime du fichier corbeille = maintenant (pour la purge)
            trash_dir = os.path.join(xs.PROJECT_DIR, "_appdata", "trash",
                                     body["style"], body["stem"])
            os.makedirs(trash_dir, exist_ok=True)
            tname = "%d__%s" % (int(os.path.getmtime(path)), fname)
            os.replace(path, os.path.join(trash_dir, tname))
            os.utime(os.path.join(trash_dir, tname), None)
            # purge des elements en corbeille depuis plus de 7 jours
            troot = os.path.join(xs.PROJECT_DIR, "_appdata", "trash")
            cutoff = time.time() - 7 * 86400
            for r_, _d, fs in os.walk(troot):
                for f0 in fs:
                    p0 = os.path.join(r_, f0)
                    try:
                        if os.path.getmtime(p0) < cutoff:
                            os.remove(p0)
                    except OSError:
                        pass
            key = "%s/%s" % (body["style"], body["stem"])
            sel = xs.load_selections()
            if sel.get(key) == fname:
                sel[key] = None
                xs.save_selections(sel)
            self._json({"ok": True})
        elif p == "/api/undelete":
            # restaure la derniere version en corbeille de ce fichier
            fname = os.path.basename(body["file"])
            trash_dir = os.path.join(xs.PROJECT_DIR, "_appdata", "trash",
                                     body["style"], body["stem"])
            cands = []
            if os.path.isdir(trash_dir):
                cands = [f for f in os.listdir(trash_dir)
                         if f.endswith("__" + fname)]
            if not cands:
                self._json({"ok": False, "error": "introuvable en corbeille"}, 404)
                return
            cands.sort(key=lambda f: os.path.getmtime(os.path.join(trash_dir, f)))
            tpath = os.path.join(trash_dir, cands[-1])
            orig_mtime = None
            try:
                orig_mtime = int(cands[-1].split("__", 1)[0])
            except ValueError:
                pass
            dest_dir = os.path.join(xs.STYLIZED_DIR, body["style"], body["stem"])
            os.makedirs(dest_dir, exist_ok=True)
            dest = os.path.join(dest_dir, fname)
            n = 2
            base, ext = os.path.splitext(fname)
            while os.path.exists(dest):
                dest = os.path.join(dest_dir, "%s_r%d%s" % (base, n, ext))
                n += 1
            os.replace(tpath, dest)
            if orig_mtime:
                os.utime(dest, (orig_mtime, orig_mtime))
            self._json({"ok": True, "file": os.path.basename(dest)})
        elif p == "/api/contact_sheet":
            # planche contact avant/apres : paires (original, image choisie)
            items = body.get("items") or []
            cell = 256
            pad = 6
            cols = max(2, min(16, int(body.get("cols") or 8)))
            rows = (len(items) + cols - 1) // cols
            W = cols * (cell + pad) + pad
            H = rows * (2 * cell + 3 * pad)
            sheet = Image.new("RGB", (max(W, cell), max(H, cell)), (18, 20, 26))
            for i, it in enumerate(items):
                x = pad + (i % cols) * (cell + pad)
                y = pad + (i // cols) * (2 * cell + 3 * pad)
                orig = os.path.join(xs.ORIGINALS_DIR, it["stem"] + ".png")
                if it.get("original"):
                    pair = [orig, orig]
                else:
                    pair = [orig, os.path.join(
                        xs.STYLIZED_DIR, it.get("style", ""),
                        it["stem"], os.path.basename(it.get("file", "")))]
                for k, pth in enumerate(pair):
                    try:
                        with Image.open(pth) as im:
                            im = im.convert("RGBA")
                            im.thumbnail((cell, cell), Image.LANCZOS)
                            bg = Image.new("RGBA", (cell, cell),
                                           (18, 20, 26, 255))
                            bg.paste(im, ((cell - im.width) // 2,
                                          (cell - im.height) // 2), im)
                            sheet.paste(bg.convert("RGB"),
                                        (x, y + k * (cell + pad)))
                    except Exception:
                        pass
            os.makedirs(xs.EXPORT_DIR, exist_ok=True)
            out = os.path.join(xs.EXPORT_DIR, "contact_sheet.png")
            sheet.save(out)
            self._json({"ok": True, "path": out, "count": len(items)})
        elif p == "/api/thumb_cleanup":
            n, b = _thumb_cleanup()
            self._json({"ok": True, "removed": n, "freed": b})
        elif p == "/api/queue_edit":
            # agir sur UN job en attente : cancel / front / move (avant before_id)
            # (_batch_total est deja declare global plus haut dans do_POST)
            op = body.get("op")
            jid = body.get("id")
            with _queue_lock:
                idx = next((i for i, j in enumerate(_queue)
                            if j.get("id") == jid), None)
                if idx is None:
                    self._json({"ok": False, "error": "job introuvable"}, 404)
                    return
                job = _queue.pop(idx)
                if op == "cancel":
                    _batch_total = max(0, _batch_total - 1)
                elif op == "front":
                    _queue.insert(0, job)
                elif op == "move":
                    bidx = next((i for i, j in enumerate(_queue)
                                 if j.get("id") == body.get("before_id")), None)
                    if bidx is None:
                        _queue.append(job)
                    else:
                        _queue.insert(bidx, job)
                else:
                    _queue.insert(idx, job)
                    self._json({"ok": False, "error": "op inconnue"}, 400)
                    return
            _persist_queue()
            self._json({"ok": True, "pending": len(_queue)})
        elif p == "/api/words":
            # mots memorises par personnage (ajoutes a toutes ses generations)
            words = xs.load_portrait_words()
            stem = body["stem"]
            pos = (body.get("pos") or "").strip(" ,")
            neg = (body.get("neg") or "").strip(" ,")
            if pos or neg:
                words[stem] = {"pos": pos, "neg": neg}
            else:
                words.pop(stem, None)
            xs.save_portrait_words(words)
            self._json({"ok": True})
        elif p == "/api/prompt_preview":
            # prompts exacts qui seraient envoyes (memes fonctions que la
            # generation) + detail par source, sans rien generer
            try:
                self._json(xs.preview_prompts(
                    body.get("style") or "", body.get("stem") or "",
                    body.get("pos") or "", body.get("neg") or "",
                    auto_tags=not body.get("no_auto_tags")))
            except Exception as e:
                self._json({"error": str(e)[:200]}, 400)
        elif p == "/api/tags":
            # edition manuelle des tags d'un personnage (onglet Qualification)
            tags = xs.load_portrait_tags()
            stem = body.get("stem") or ""
            v = (body.get("tags") or "").strip(" ,")
            if v:
                tags[stem] = v
            else:
                tags.pop(stem, None)
            xs.save_portrait_tags(tags)
            self._json({"ok": True})
        elif p == "/api/meta":
            meta = xs.load_portrait_meta()
            cur = dict(meta.get(body["stem"]) or {})
            if "framing" in body:
                # cadrage : portrait / full (force), none (aucune directive),
                # custom (texte libre framing_text) ; autre valeur = auto
                if body.get("framing") in xs.FRAMING_VALUES + ("none", "custom"):
                    cur["framing"] = body["framing"]
                else:
                    cur.pop("framing", None)
                if body.get("framing") == "custom":
                    cur["framing_text"] = (body.get("framing_text") or "").strip()
                else:
                    cur.pop("framing_text", None)
            if "mask" in body:
                # contour du resultat : strict (sprite assemble), margin,
                # free (illustration) ; autre valeur = defaut du jeu
                if body.get("mask") in xs.MASK_MODES:
                    cur["mask"] = body["mask"]
                else:
                    cur.pop("mask", None)
            if "gaze" in body:
                # regard : viewer / ahead, custom (texte libre gaze_text) ;
                # autre valeur = aucune directive
                if body.get("gaze") in ("viewer", "ahead", "custom"):
                    cur["gaze"] = body["gaze"]
                else:
                    cur.pop("gaze", None)
                if body.get("gaze") == "custom":
                    cur["gaze_text"] = (body.get("gaze_text") or "").strip()
                else:
                    cur.pop("gaze_text", None)
            if "sex" in body:
                sex = body.get("sex")
                if sex in ("male", "female", "other"):
                    cur["sex"] = sex
                    cur["text"] = (body.get("text") or "").strip()
                else:
                    cur.pop("sex", None)
                    cur.pop("text", None)
            if cur:
                meta[body["stem"]] = cur
            else:
                meta.pop(body["stem"], None)
            xs.save_portrait_meta(meta)
            self._json({"ok": True})
        elif p == "/api/delete_style":
            sk = body.get("style") or ""
            only_unsel = bool(body.get("only_unselected"))
            sdir = os.path.abspath(os.path.join(xs.STYLIZED_DIR, sk))
            if not sk or not sdir.startswith(os.path.abspath(xs.STYLIZED_DIR)) \
               or not os.path.isdir(sdir):
                self._json({"ok": False, "error": "style invalide"}, 400)
                return
            sel = xs.load_selections()
            n = 0
            for stem in os.listdir(sdir):
                vdir = os.path.join(sdir, stem)
                if not os.path.isdir(vdir):
                    continue
                key = "%s/%s" % (sk, stem)
                keep = sel.get(key) if only_unsel else None
                for f in os.listdir(vdir):
                    if not f.endswith(".png") or f == keep:
                        continue
                    # corbeille (restaurable 7 jours), comme /api/delete
                    _trash_png(sk, stem, os.path.join(vdir, f))
                    n += 1
                if not only_unsel and sel.get(key):
                    sel[key] = None
            xs.save_selections(sel)
            _purge_trash()
            self._json({"ok": True, "deleted": n})
        elif p == "/api/delete_all":
            vdir = os.path.abspath(os.path.join(
                xs.STYLIZED_DIR, body["style"], body["stem"]))
            if not vdir.startswith(os.path.abspath(xs.STYLIZED_DIR)) \
               or not os.path.isdir(vdir):
                self._json({"ok": False, "error": "chemin invalide"}, 400)
                return
            n = 0
            for f in os.listdir(vdir):
                if f.endswith(".png"):
                    # corbeille (restaurable 7 jours), comme /api/delete
                    _trash_png(body["style"], body["stem"],
                               os.path.join(vdir, f))
                    n += 1
            key = "%s/%s" % (body["style"], body["stem"])
            sel = xs.load_selections()
            if sel.get(key):
                sel[key] = None
                xs.save_selections(sel)
            _purge_trash()
            self._json({"ok": True, "deleted": n})
        elif p == "/api/open":
            url = urllib.parse.unquote(body.get("url", ""))
            if url.startswith("/img/original/") or url.startswith("/thumb/original/"):
                stem = url.split("/original/", 1)[1]
                path = os.path.join(xs.ORIGINALS_DIR, stem + ".png")
            elif url.startswith("/img/var/") or url.startswith("/thumb/var/"):
                rest = url.split("/var/", 1)[1]
                path = os.path.join(xs.STYLIZED_DIR, *rest.split("/"))
            else:
                path = ""
            path = os.path.abspath(path) if path else ""
            if not path.startswith(xs.PROJECT_DIR) or not os.path.exists(path):
                self._json({"ok": False}, 404)
                return
            if body.get("mode") == "folder":
                subprocess.Popen(["explorer", "/select,", path])
            else:
                os.startfile(path)
            self._json({"ok": True})
        elif p == "/api/exclude":
            ex = xs.load_excluded()
            if body.get("excluded"):
                ex.add(body["stem"])
            else:
                ex.discard(body["stem"])
            xs.save_excluded(ex)
            self._json({"ok": True})
        elif p == "/api/order":
            # ordre custom des portraits (tri "custom" du Tri des textures)
            xs.save_order([str(s) for s in (body.get("order") or [])])
            self._json({"ok": True})
        elif p == "/api/settings":
            s = load_settings()
            for k, v in body.items():
                if k in DEFAULT_SETTINGS:
                    s[k] = v
            save_settings(s)
            apply_runtime_settings(s)
            self._json({"ok": True, "settings": s})
        elif p == "/api/support_seen":
            # popup de soutien affiche : ne plus le proposer (F5, autre onglet)
            global SUPPORT_DUE
            SUPPORT_DUE = False
            self._json({"ok": True})
        elif p == "/api/style_cfg":
            cfg_path = os.path.join(xs.APP_DIR, "styles.json")
            with open(cfg_path, "r", encoding="utf-8") as f:
                cfg = json.load(f)
            sk = body.get("style")
            if sk not in cfg["styles"]:
                self._json({"ok": False}, 400)
                return
            for k in ("lora_strength", "denoise", "cnet_strength", "cnet_end"):
                if body.get(k) is not None:
                    cfg["styles"][sk][k] = float(body[k])
            with open(cfg_path, "w", encoding="utf-8") as f:
                json.dump(cfg, f, indent=2, ensure_ascii=False)
            self._json({"ok": True})
        elif p == "/api/open_dir":
            dirs = {"selected": xs.EXPORT_DIR,
                    "backup": xs.PACK_BACKUP_DIR,
                    "pack": xs.EXPORTER.destination if xs.EXPORTER is not None else xs.PACK_DIR,
                    "thumbs": THUMB_DIR,
                    "work": xs.PROJECT_DIR,
                    "stylized": xs.STYLIZED_DIR}
            d = dirs.get(body.get("which"))
            if d and body.get("which") == "pack" and xs.EXPORTER is not None:
                # mod pas encore construit : ouvrir le premier parent existant
                while d and not os.path.isdir(d) and os.path.dirname(d) != d:
                    d = os.path.dirname(d)
            if d and os.path.isdir(d):
                subprocess.Popen(["explorer", d])
                self._json({"ok": True})
            else:
                self._json({"ok": False, "error": "repertoire introuvable"}, 404)
        elif p == "/api/final":
            final = xs.load_final()
            if body.get("ref"):
                final[body["stem"]] = body["ref"]
            else:
                final.pop(body["stem"], None)
            xs.save_final(final)
            self._json({"ok": True})
        elif p == "/api/export":
            settings = load_settings()
            xs.progress_start("export")
            try:
                if body.get("scope") == "style" and body.get("style"):
                    r = xs.export_style(body["style"])
                else:
                    cfg = xs.load_styles()
                    hidden = set(settings.get("hidden_styles", []))
                    order = sorted(
                        (k for k in cfg["styles"] if k not in hidden),
                        key=lambda k: cfg["styles"][k]["label"].lower())
                    r = xs.export_final(order)
            finally:
                xs.progress_end()
            self._json({"ok": True, "count": len(r["exported"]),
                        "installed": r["installed"],
                        "backed_up": r["backed_up"],
                        "pack_found": r["pack_found"],
                        "removed": r.get("removed", 0),
                        "mod": r.get("mod")})
        else:
            self.send_response(404)
            self.end_headers()


if __name__ == "__main__":
    print("PortraitForge -> http://127.0.0.1:%d" % PORT)
    if not xs.comfy_alive():
        print("ATTENTION: ComfyUI ne repond pas sur %s (la regeneration echouera)" % xs.COMFY_URL)
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    # un lancement = un demarrage reussi du serveur (port libre)
    SUPPORT_DUE = support_due(bump_usage_count(),
                              load_settings().get("support_optout"))
    httpd.serve_forever()
