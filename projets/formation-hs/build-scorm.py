#!/usr/bin/env python3
"""
Build SCORM 2004 packages — Formation Hygiène & Salubrité
Produit 9 archives .zip dans scorm-dist/, une par module.

Usage : python build-scorm.py
"""

import os
import re
import shutil
import zipfile
import html
from pathlib import Path

BASE = Path(__file__).parent
OUT  = BASE / 'scorm-dist'

MODULES = [
    {'num': 1, 'quiz_id': 'module-1', 'title': 'Module 1 — Réglementation tatouage & perçage'},
    {'num': 2, 'quiz_id': 'module-2', 'title': 'Module 2 — Anatomie & physiologie'},
    {'num': 3, 'quiz_id': 'module-3', 'title': 'Module 3 — Micro-organismes & infections'},
    {'num': 4, 'quiz_id': 'module-4', 'title': 'Module 4 — Risques & prévention'},
    {'num': 5, 'quiz_id': 'module-5', 'title': 'Module 5 — Stérilisation & désinfection'},
    {'num': 6, 'quiz_id': 'module-6', 'title': 'Module 6 — Protection individuelle'},
    {'num': 7, 'quiz_id': 'module-7', 'title': 'Module 7 — Achats, traçabilité & déchets'},
    {'num': 8, 'quiz_id': 'module-8', 'title': 'Module 8 — Locaux & équipements'},
    {'num': 9, 'quiz_id': 'module-9', 'title': 'Module 9 — Asepsie (mise en pratique)'},
]

# Fichiers copiés tels quels dans chaque package
SHARED_FILES = [
    ('css/common.css',          'css/common.css'),
    ('css/formation.css',       'css/formation.css'),
    ('js/config-loader.js',     'js/config-loader.js'),
    ('js/navigation.js',        'js/navigation.js'),
    ('js/progress-tracker.js',  'js/progress-tracker.js'),
    ('js/tracking.js',          'js/tracking.js'),
    ('js/case-studies.js',      'js/case-studies.js'),
    ('js/pwa-register.js',      'js/pwa-register.js'),
    ('js/scorm-api.js',         'js/scorm-api.js'),
    ('data/quizzes.json',       'data/quizzes.json'),
    ('assets/icon.svg',         'assets/icon.svg'),
    ('assets/icon-192.png',     'assets/icon-192.png'),
    ('assets/icon-512.png',     'assets/icon-512.png'),
]

ILLUSTRATIONS = [f for f in (BASE / 'assets/illustrations').iterdir()] \
    if (BASE / 'assets/illustrations').exists() else []


def make_manifest(mod):
    num  = mod['num']
    tid  = mod['quiz_id']
    t    = html.escape(mod['title'])
    uid  = f'com.bybloss.hs.{tid}'

    files_xml = '\n'.join(
        f'      <file href="{dst}"/>'
        for _, dst in SHARED_FILES
    )
    for illus in ILLUSTRATIONS:
        files_xml += f'\n      <file href="assets/illustrations/{illus.name}"/>'

    return f'''<?xml version="1.0" encoding="UTF-8"?>
<manifest identifier="{uid}" version="1"
  xmlns="http://www.imsglobal.org/xsd/imscp_v1p1"
  xmlns:adlcp="http://www.adlnet.org/xsd/adlcp_v1p3"
  xmlns:adlseq="http://www.adlnet.org/xsd/adlseq_v1p3"
  xmlns:adlnav="http://www.adlnet.org/xsd/adlnav_v1p3"
  xmlns:imsss="http://www.imsglobal.org/xsd/imsss"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xsi:schemaLocation="
    http://www.imsglobal.org/xsd/imscp_v1p1 imscp_v1p1.xsd
    http://www.adlnet.org/xsd/adlcp_v1p3 adlcp_v1p3.xsd
    http://www.adlnet.org/xsd/adlseq_v1p3 adlseq_v1p3.xsd
    http://www.adlnet.org/xsd/adlnav_v1p3 adlnav_v1p3.xsd
    http://www.imsglobal.org/xsd/imsss imsss_v1p0.xsd">

  <metadata>
    <schema>ADL SCORM</schema>
    <schemaversion>2004 3rd Edition</schemaversion>
    <adlcp:location>metadata.xml</adlcp:location>
  </metadata>

  <organizations default="org_{num}">
    <organization identifier="org_{num}">
      <title>{t}</title>
      <item identifier="item_{num}" identifierref="res_{num}">
        <title>{t}</title>
        <imsss:sequencing>
          <imsss:objectives>
            <imsss:primaryObjective objectiveID="obj_primary" satisfiedByMeasure="true">
              <imsss:minNormalizedMeasure>0.7</imsss:minNormalizedMeasure>
            </imsss:primaryObjective>
          </imsss:objectives>
        </imsss:sequencing>
      </item>
    </organization>
  </organizations>

  <resources>
    <resource identifier="res_{num}" type="webcontent" adlcp:scormType="sco" href="index.html">
      <file href="index.html"/>
{files_xml}
    </resource>
  </resources>
</manifest>
'''


def patch_html(src_path):
    content = src_path.read_text(encoding='utf-8')

    # Supprimer tags PWA non pertinents en SCORM
    content = re.sub(r'\s*<link rel="manifest"[^>]*>\n?', '\n', content)
    content = re.sub(r'\s*<meta name="apple-mobile-web-app[^>]*>\n?', '', content)
    content = re.sub(r'\s*<link rel="apple-touch-icon"[^>]*>\n?', '', content)

    # Ajuster les chemins relatifs (../css/ → css/ etc.)
    content = content.replace('href="../css/', 'href="css/')
    content = content.replace('href="../assets/', 'href="assets/')
    content = content.replace('src="../js/', 'src="js/')
    content = content.replace('href="../js/', 'href="js/')

    # Marquer le mode SCORM + charger scorm-api.js en dernier
    scorm_flag = '    <script>window.SCORM_MODE = true;</script>\n'
    content = content.replace('<head>\n', '<head>\n' + scorm_flag, 1)

    # Remplacer pwa-register.js par scorm-api.js (pwa-register reste pour les fetch SW)
    # Ajouter scorm-api.js juste avant </body>
    content = content.replace(
        '<script src="../js/pwa-register.js"></script>',
        '<script src="js/pwa-register.js"></script>\n    <script src="js/scorm-api.js"></script>'
    )

    return content


def patch_quiz_engine(src_path):
    content = src_path.read_text(encoding='utf-8')
    # Corriger le chemin fetch quizzes.json
    content = content.replace("'../data/quizzes.json'", "'data/quizzes.json'")
    content = content.replace('"../data/quizzes.json"', '"data/quizzes.json"')
    return content


def build_package(mod):
    num  = mod['num']
    slug = mod['quiz_id']
    out  = OUT / slug

    out.mkdir(parents=True, exist_ok=True)

    # --- imsmanifest.xml ---
    (out / 'imsmanifest.xml').write_text(make_manifest(mod), encoding='utf-8')

    # --- index.html (module patché) ---
    src_html = BASE / 'modules' / f'module-{num}.html'
    (out / 'index.html').write_text(patch_html(src_html), encoding='utf-8')

    # --- Fichiers partagés ---
    for src_rel, dst_rel in SHARED_FILES:
        src = BASE / src_rel
        dst = out / dst_rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        if src_rel == 'js/quiz-engine.js':
            dst.write_text(patch_quiz_engine(src), encoding='utf-8')
        elif src.exists():
            shutil.copy2(src, dst)

    # --- quiz-engine.js (patché séparément car pas dans SHARED_FILES) ---
    qe_src = BASE / 'js/quiz-engine.js'
    qe_dst = out / 'js/quiz-engine.js'
    qe_dst.write_text(patch_quiz_engine(qe_src), encoding='utf-8')

    # --- config.json (tracking désactivé en mode SCORM) ---
    import json
    with open(BASE / 'config.json', encoding='utf-8') as f:
        cfg = json.load(f)
    cfg['tracking']['enabled'] = False
    (out / 'config.json').write_text(
        json.dumps(cfg, ensure_ascii=False, indent=2), encoding='utf-8'
    )

    # --- Illustrations ---
    illus_dst = out / 'assets/illustrations'
    illus_dst.mkdir(parents=True, exist_ok=True)
    for illus in ILLUSTRATIONS:
        shutil.copy2(illus, illus_dst / illus.name)

    # --- ZIP ---
    zip_path = OUT / f'{slug}-scorm.zip'
    with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as zf:
        for f in out.rglob('*'):
            if f.is_file():
                zf.write(f, f.relative_to(out))

    shutil.rmtree(out)
    print(f'  OK {zip_path.name}  ({zip_path.stat().st_size // 1024} Ko)')


def main():
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir()

    print(f'Build SCORM 2004 - {len(MODULES)} modules\n')
    for mod in MODULES:
        build_package(mod)
    print(f'\nTermine -> {OUT}')


if __name__ == '__main__':
    main()
