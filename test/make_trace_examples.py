#!/usr/bin/env python3
"""Exemple de traçabilité (examples/tracabilite + examples/.specnav/traceability.json) :
matrices de compliance (Excel avec colonne « exigence enfant », PDF sans), tests Robot Framework + output.xml,
rapport de test PDF, export Excel Squash TM.
Usage : python3 test/make_trace_examples.py (nécessite openpyxl, python-docx et LibreOffice)."""
import json
import os
import subprocess

import openpyxl
from openpyxl.styles import Font, PatternFill
from docx import Document

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'examples')
T = os.path.join(ROOT, 'tracabilite')
for d in ['specs', 'matrices', 'tests', 'resultats', 'rapports', 'squash']:
    os.makedirs(os.path.join(T, d), exist_ok=True)
os.makedirs(os.path.join(ROOT, '.specnav'), exist_ok=True)


def to_pdf(docx_path):
    subprocess.run(['soffice', '--headless', '--convert-to', 'pdf', '--outdir', os.path.dirname(docx_path), docx_path],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    os.remove(docx_path)


# ---------------------------------------------------------------- Matrice SRS ↔ SYS (Excel, colonne enfant)
wb = openpyxl.Workbook()
ws = wb.active
ws.title = 'Conformité'
ws.append(['Matrice de conformité — SRS Navigation v2.0 vs Spécification Système v1.0'])
ws['A1'].font = Font(bold=True, size=13)
ws.append([])
ws.append(['Exigence parent', 'Version', 'Statut de conformité', 'Exigences SRS', 'Commentaire', 'Responsable', 'Lot'])
for c in ws[3]:
    c.font = Font(bold=True); c.fill = PatternFill('solid', fgColor='DDEBF7')
rows = [
    ['SYS-001', '1', 'C', 'SRS-NAV-001\nSRS-NAV-002', 'Routage et recalcul', 'A. Martin', 'Lot 1'],
    ['SYS-002', '1', 'C', 'SRS-NAV-003', 'À revoir : SYS-002 passée en v2 (3 m)', 'B. Durand', 'Lot 1'],
    ['SYS-003', '1', 'PC', 'SRS-NAV-010', 'Distance d\'annonce 250 m au lieu de 200 m', 'A. Martin', 'Lot 2'],
    ['SYS-004', '1', 'NC', '', 'Temps de démarrage non garanti', 'C. Petit', 'Lot 2'],
    ['SYS-005', '1', 'N/A', '', 'Mise à jour cartes hors périmètre logiciel', 'C. Petit', 'Lot 3'],
    ['SYS-099', '1', 'TR', '', 'Transférée au matériel', 'B. Durand', 'Lot 3'],
]
for r in rows:
    ws.append(r)
for col, w in zip('ABCDEFG', [18, 9, 20, 18, 45, 14, 8]):
    ws.column_dimensions[col].width = w
wb.save(os.path.join(T, 'matrices', 'Matrice_SRS_vs_SYS.xlsx'))

# ---------------------------------------------------------------- Matrice SDD ↔ SRS (PDF, sans colonne enfant)
d = Document()
d.add_heading('Matrice de conformité SDD Navigation vs SRS Navigation v2.0', 1)
t = d.add_table(rows=1, cols=5)
t.style = 'Table Grid'
for c, h in zip(t.rows[0].cells, ['Exigence', 'Version', 'Statut', 'Justification', 'Lot']):
    c.text = h
for r in [
    ['SRS-NAV-001', '2', 'C', 'Composant RouteEngine, algorithme A* bidirectionnel', 'Lot 1'],
    ['SRS-NAV-002', '1', 'C', 'Recalcul dans RouteEngine', 'Lot 1'],
    ['SRS-NAV-003', '1', 'PC', 'Filtre de Kalman étendu partiellement implémenté : odométrie à intégrer au lot 2', 'Lot 2'],
    ['SRS-NAV-005', '1', 'TR', 'Transférée aux tests système', 'Lot 2'],
    ['SRS-NAV-007', '1', 'C', 'Composant SecureStore', 'Lot 1'],
    ['SRS-NAV-010', '1', 'NC', 'Annonces vocales non conçues', 'Lot 3'],
]:
    for c, v in zip(t.add_row().cells, r):
        c.text = v
p = os.path.join(T, 'matrices', 'Matrice_SDD_vs_SRS.docx')
d.save(p)
to_pdf(p)

# ---------------------------------------------------------------- Tests Robot Framework + résultats
open(os.path.join(T, 'tests', 'navigation.robot'), 'w', encoding='utf-8').write("""*** Settings ***
Documentation     Tests du module de navigation
Test Tags         navigation

*** Test Cases ***
TC-001 Calcul d'itinéraire nominal
    [Documentation]    Vérifie SDD-NAV-001 (RouteEngine) et SRS-NAV-001/2.
    [Tags]    smoke
    Calculer Itinéraire    Paris    Lyon
    Durée Inférieure À    1 s

TC-002 Fusion GNSS odométrie
    [Documentation]    Vérifie SDD-NAV-002.
    ...    Roulage de 2 h sur le circuit de référence.
    Rouler    2 h
    Erreur Inférieure À    3 m

TC-003 Performance du routage (ancienne version)
    [Documentation]    Vérifie SRS-NAV-001/1 et SDD-NAV-002.
    Calculer Itinéraire    Paris    Marseille

TC-004 Paquets cartographiques signés
    [Documentation]    Vérifie SDD-NAV-099.
    Installer Paquet    carte.pkg

*** Keywords ***
Calculer Itinéraire
    [Arguments]    ${depart}    ${arrivee}
    Log    ${depart} → ${arrivee}
""")
open(os.path.join(T, 'resultats', 'output.xml'), 'w', encoding='utf-8').write("""<?xml version="1.0" encoding="UTF-8"?>
<robot generator="Robot 7.0.1 (Python 3.12)" generated="2026-12-08T16:00:00.000000" rpa="false" schemaversion="5">
<suite id="s1" name="Navigation" source="tracabilite/tests/navigation.robot">
<test id="s1-t1" name="TC-001 Calcul d'itinéraire nominal" line="6">
<kw name="Calculer Itinéraire"><status status="PASS" start="2026-12-08T16:00:01.000000" elapsed="0.4"/></kw>
<status status="PASS" start="2026-12-08T16:00:01.000000" elapsed="0.5"/>
</test>
<test id="s1-t2" name="TC-002 Fusion GNSS odométrie" line="11">
<kw name="Rouler"><status status="FAIL" start="2026-12-08T16:00:02.000000" elapsed="1.0">Erreur 4,2 m</status></kw>
<status status="FAIL" start="2026-12-08T16:00:02.000000" elapsed="1.1">Erreur 4,2 m &gt; 3 m</status>
</test>
<status status="FAIL" start="2026-12-08T16:00:00.000000" elapsed="2.0"/>
</suite>
</robot>
""")

# ---------------------------------------------------------------- Rapport de test PDF (id + verdict)
d = Document()
d.add_heading('Rapport d\'essais — Navigation — campagne C3', 1)
d.add_paragraph('Date : 08/12/2026 — Banc B2')
t = d.add_table(rows=1, cols=3)
t.style = 'Table Grid'
for c, h in zip(t.rows[0].cells, ['Test', 'Intitulé', 'Verdict']):
    c.text = h
for r in [['TC-001', 'Calcul d\'itinéraire nominal', 'OK'], ['TC-002', 'Fusion GNSS odométrie', 'KO'], ['TC-003', 'Performance du routage', 'OK']]:
    for c, v in zip(t.add_row().cells, r):
        c.text = v
d.add_paragraph('Bilan : 2 tests réussis, 1 test en échec.')
p = os.path.join(T, 'rapports', 'Rapport_essais_C3.docx')
d.save(p)
to_pdf(p)

# ---------------------------------------------------------------- Export Excel Squash TM
wb = openpyxl.Workbook()
ws = wb.active
ws.title = 'TEST_CASES'
ws.append(['TC_ID', 'TC_REFERENCE', 'TC_NAME', 'TC_VERIFIED_REQUIREMENTS', 'TC_LAST_EXECUTION_STATUS'])
ws.append([101, 'TC-010', 'Stockage sécurisé de l\'historique', 'SDD-NAV-004', 'BLOCKED'])
ws.append([102, 'TC-011', 'Routage longue distance', 'SDD-NAV-001, SRS-NAV-002', 'SUCCESS'])
wb.save(os.path.join(T, 'squash', 'export_squash_navigation.xlsx'))

# ---------------------------------------------------------------- Deuxième document du niveau Logiciel : SRS IHM
d = Document()
d.add_heading('Spécification Logicielle — IHM', 0)
d.add_paragraph('Référence : SRS-IHM — Version 1.0')
for rid, title, text, attrs in [
    ('SRS-IHM-001/1', 'Affichage de l\'itinéraire', 'L\'IHM doit afficher l\'itinéraire calculé sur la carte (SYS-001/1).', [('Priorité', 'Haute')]),
    ('SRS-IHM-002/1', 'Indicateur de précision', 'L\'IHM doit afficher la précision de la position courante (voir SYS-002/2).', [('Priorité', 'Basse')]),
]:
    p = d.add_paragraph()
    p.add_run(f'[{rid}] ').bold = True
    p.add_run(f'({title})').bold = True
    d.add_paragraph(text)
    for k, v in attrs:
        d.add_paragraph(f'{k} : {v}')
    d.add_paragraph('[ReqEnd]')
d.save(os.path.join(T, 'specs', 'SRS_IHM_v1.0.docx'))

# ---------------------------------------------------------------- Matrice SRS IHM ↔ SYS (Excel, colonne enfant)
# Applicabilité par document : N/A = l'exigence système ne s'applique pas à l'IHM.
wb = openpyxl.Workbook()
ws = wb.active
ws.title = 'Conformité IHM'
ws.append(['Exigence parent', 'Version', 'Statut', 'Exigences IHM', 'Commentaire', 'Lot'])
for c in ws[1]:
    c.font = Font(bold=True); c.fill = PatternFill('solid', fgColor='DDEBF7')
for r in [
    ['SYS-001', '1', 'C', 'SRS-IHM-001', 'Affichage carte', 'Lot 1'],
    ['SYS-002', '2', 'N/A', '', 'Positionnement sans impact IHM', 'Lot 1'],
    ['SYS-005', '1', 'N/A', '', 'Mise à jour cartes hors IHM', 'Lot 3'],
]:
    ws.append(r)
for col, w in zip('ABCDEF', [18, 9, 10, 18, 40, 8]):
    ws.column_dimensions[col].width = w
wb.save(os.path.join(T, 'matrices', 'Matrice_IHM_vs_SYS.xlsx'))

# ---------------------------------------------------------------- Export d'exécution de campagne Squash TM (CSV « simple »)
# Séparateur « ; », encodage Windows-1252 comme les exports Squash sous Windows. Deux itérations : la dernière
# exécution de chaque cas de test fait foi (TC-002 repassé avec succès ; TC-010 replanifié mais pas réexécuté).
hdr = ['IT_NUM', 'IT_NAME', 'TC_ID', 'TC_NAME', 'TC_REF', 'TC_WEIGHT', 'TEST_SUITE', '#_EXECUTIONS', '#_REQUIREMENTS', 'DATASET', 'EXEC_STATUS', 'EXEC_USER', 'EXEC_DATE', 'TC_NATURE', 'TC_TYPE', 'TC_STATUS']
rows = [
    ['1', 'Sprint 1', '101', 'Calcul de route', 'TC-001', 'HIGH', '', '1', '2', '', 'SUCCESS', 'jdupont', '01/12/2026 10:00', 'Fonctionnel', 'Recette', 'Approuvé'],
    ['1', 'Sprint 1', '102', 'Guidage', 'TC-002', 'MEDIUM', '', '1', '1', '', 'FAILURE', 'jdupont', '02/12/2026 09:30', 'Fonctionnel', 'Recette', 'Approuvé'],
    ['1', 'Sprint 1', '110', 'Stockage sécurisé de l\'historique', 'TC-010', 'HIGH', '', '1', '1', '', 'BLOCKED', 'mpetit', '02/12/2026 15:00', 'Sécurité', 'Recette', 'Approuvé'],
    ['2', 'Sprint 2', '102', 'Guidage', 'TC-002', 'MEDIUM', '', '1', '1', '', 'SUCCESS', 'jdupont', '08/12/2026 11:20', 'Fonctionnel', 'Recette', 'Approuvé'],
    ['2', 'Sprint 2', '110', 'Stockage sécurisé de l\'historique', 'TC-010', 'HIGH', '', '0', '1', '', 'READY', '', '', 'Sécurité', 'Recette', 'Approuvé'],
    ['2', 'Sprint 2', '111', 'Routage longue distance', 'TC-011', 'LOW', '', '1', '2', '', 'SUCCESS', 'mpetit', '08/12/2026 14:05', 'Fonctionnel', 'Recette', 'Approuvé'],
    ['2', 'Sprint 2', '120', 'Mise à jour des cartes', 'TC-020', 'LOW', '', '1', '0', '', 'FAILURE', 'mpetit', '09/12/2026 16:45', 'Fonctionnel', 'Recette', 'En cours'],
]
with open(os.path.join(T, 'squash', 'EXPORT_CPG_S_Navigation_10122026_101500.csv'), 'w', encoding='cp1252', newline='') as f:
    for r in [hdr] + rows:
        f.write(';'.join(r) + '\r\n')

# ---------------------------------------------------------------- Configuration
cfg = {
    "levels": [
        {"name": "Système", "documents": ["SYS_*.docx"], "applicabilityAttribute": "Applicabilité"},
        {"name": "Logiciel", "documents": [{"files": "SRS_Navigation*.docx", "alias": "Navigation"}, {"files": "SRS_IHM*.docx", "alias": "IHM"}]},
        {"name": "Conception", "documents": ["SDD_*.pdf"]}
    ],
    "matrices": [
        {"file": "tracabilite/matrices/Matrice_SRS_vs_SYS.xlsx"},
        {"file": "tracabilite/matrices/Matrice_IHM_vs_SYS.xlsx", "child": "SRS_IHM*.docx"},
        {"file": "tracabilite/matrices/Matrice_SDD_vs_SRS.pdf", "parent": "SRS_Navigation*.docx", "child": "SDD_*.pdf"}
    ],
    "tests": {
        "robot": ["tracabilite/tests/**/*.robot"],
        "robotResults": ["tracabilite/resultats/**/output.xml"],
        "reports": [{"files": "tracabilite/rapports/**/*.pdf"}],
        "tables": [{"files": "tracabilite/squash/*.xlsx", "source": "Squash TM (export)"}],
        "campaigns": [{"files": "tracabilite/squash/EXPORT_CPG_*.csv"}]
    }
}
json.dump(cfg, open(os.path.join(ROOT, '.specnav', 'traceability.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print('Exemple de traçabilité généré dans', os.path.abspath(T))
