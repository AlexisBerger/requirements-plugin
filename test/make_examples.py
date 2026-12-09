#!/usr/bin/env python3
"""Génère les spécifications d'exemple (Word + PDF) du dossier examples/.

Usage : python3 test/make_examples.py   (nécessite python-docx ; LibreOffice pour les PDF)
"""
import os
import subprocess
import sys

from docx import Document
from docx.shared import Pt

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'examples')
os.makedirs(OUT, exist_ok=True)


def new_doc(title, subtitle):
    d = Document()
    d.styles['Normal'].font.name = 'Calibri'
    d.styles['Normal'].font.size = Pt(11)
    d.add_heading(title, 0)
    d.add_paragraph(subtitle)
    return d


def req(d, rid, title, text, attrs=(), style='lines'):
    """rid : « ID/version ». style: 'lines' (clé : valeur), 'marker' (« Attributs : » puis lignes), 'table' (tableau 2 colonnes)."""
    p = d.add_paragraph()
    r = p.add_run(f'[{rid}] ')
    r.bold = True
    r2 = p.add_run(f'({title})')
    r2.bold = True
    for para in text if isinstance(text, (list, tuple)) else [text]:
        d.add_paragraph(para)
    if style == 'marker':
        d.add_paragraph('Attributs :')
    if style == 'table' and attrs:
        t = d.add_table(rows=0, cols=2)
        t.style = 'Table Grid'
        for k, v in attrs:
            row = t.add_row().cells
            row[0].text = k
            row[1].text = v
    else:
        for k, v in attrs:
            d.add_paragraph(f'{k} : {v}')
    d.add_paragraph('[ReqEnd]')


def save(d, name):
    path = os.path.join(OUT, name)
    d.save(path)
    return path


def to_pdf(docx_path):
    subprocess.run(['soffice', '--headless', '--convert-to', 'pdf', '--outdir', OUT, docx_path],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    os.remove(docx_path)


# ---------------------------------------------------------------- Système
d = new_doc('Spécification Système — Navigateur embarqué', 'Référence : SYS-SPEC — Version 1.0')
d.add_heading('1. Exigences fonctionnelles', 1)
req(d, 'SYS-001/1', 'Calcul d\'itinéraire',
    'Le système doit calculer un itinéraire entre une position de départ et une destination saisie par l\'utilisateur.',
    [('Priorité', 'Haute'), ('Statut', 'Validé'), ('Vérification', 'Test'), ('Applicabilité', 'Oui')])
req(d, 'SYS-002/2', 'Positionnement',
    ['Le système doit déterminer sa position avec une précision horizontale meilleure que 3 m dans 95 % des cas.',
     'Note : la précision est mesurée en roulage,',
     'hors tunnels et parkings souterrains (voir SYS-001/1).'],
    [('Priorité', 'Haute'), ('Statut', 'Validé'), ('Vérification', 'Analyse'), ('Applicabilité', 'Oui')])
req(d, 'SYS-003/1', 'Guidage vocal',
    'Le système doit annoncer vocalement chaque manœuvre au moins 200 m avant celle-ci.',
    [('Priorité', 'Moyenne'), ('Statut', 'Validé'), ('Vérification', 'Démonstration'), ('Applicabilité', 'Navigation, IHM')])
req(d, 'SYS-004/1', 'Disponibilité',
    'Le système doit être opérationnel moins de 10 s après la mise sous tension.',
    [('Priorité', 'Haute'), ('Statut', 'En revue'), ('Vérification', 'Test'), ('Applicabilité', 'Navigation')])
d.add_heading('2. Exigences d\'interface', 1)
req(d, 'SYS-005/1', 'Mise à jour cartographique',
    'Le système doit permettre la mise à jour des cartes via une liaison USB ou Wi-Fi.',
    [('Priorité', 'Basse'), ('Statut', 'Validé'), ('Vérification', 'Inspection'), ('Applicabilité', 'Oui')])
req(d, 'SYS-006/1', 'Sécurité des données',
    'Les données de trajets de l\'utilisateur doivent être chiffrées au repos. Voir aussi SYS-005 pour les mises à jour.',
    [('Priorité', 'Haute'), ('Statut', 'Validé'), ('Vérification', 'Inspection'), ('Applicabilité', 'Non')])
save(d, 'SYS_Spec_v1.0.docx')

# ---------------------------------------------------------------- Logiciel v1
d = new_doc('Spécification Logicielle — Module Navigation', 'Référence : SRS-NAV — Version 1.0')
d.add_heading('1. Calcul d\'itinéraire', 1)
req(d, 'SRS-NAV-001/1', 'Algorithme de routage',
    ['Le logiciel doit calculer l\'itinéraire le plus rapide à l\'aide d\'un algorithme A* sur le graphe routier.',
     'Le calcul doit aboutir en moins de 2 s pour un trajet de 500 km.'],
    [('Priorité', 'Haute'), ('Statut', 'Validé'), ('Parent', 'SYS-001/1')])
req(d, 'SRS-NAV-002/1', 'Recalcul automatique',
    'En cas d\'écart de plus de 50 m avec l\'itinéraire, le logiciel doit relancer le calcul (cf. SRS-NAV-001).',
    [('Priorité', 'Haute'), ('Statut', 'Validé'), ('Parent', 'SYS-001/1')], style='table')
req(d, 'SRS-NAV-003/1', 'Fusion GNSS / odométrie',
    'Le logiciel doit fusionner les mesures GNSS et odométriques par un filtre de Kalman étendu.',
    [('Priorité', 'Haute'), ('Statut', 'En revue'), ('Parent', 'SYS-002/1')], style='marker')
req(d, 'SRS-NAV-004/1', 'Annonce des manœuvres',
    'Le logiciel doit déclencher l\'annonce vocale d\'une manœuvre lorsque la distance restante passe sous 250 m.',
    [('Priorité', 'Moyenne'), ('Statut', 'Validé'), ('Parent', 'SYS-003/1')])
req(d, 'SRS-NAV-005/1', 'Démarrage rapide',
    'Le logiciel doit restaurer la dernière position connue au démarrage afin de respecter SYS-004.',
    [('Priorité', 'Haute'), ('Statut', 'Validé'), ('Parent', 'SYS-004/1')])
req(d, 'SRS-NAV-006/1', 'Journalisation',
    'Le logiciel doit journaliser les erreurs de calcul d\'itinéraire dans un fichier circulaire de 1 Mo.',
    [('Priorité', 'Basse'), ('Statut', 'Brouillon')])
req(d, 'SRS-NAV-007/1', 'Chiffrement de l\'historique',
    'L\'historique des trajets doit être chiffré en AES-256 avant écriture sur la mémoire flash.',
    [('Priorité', 'Haute'), ('Statut', 'Validé'), ('Parent', 'SYS-006/1')])
save(d, 'SRS_Navigation_v1.0.docx')

# ---------------------------------------------------------------- Logiciel v2
d = new_doc('Spécification Logicielle — Module Navigation', 'Référence : SRS-NAV — Version 2.0')
d.add_heading('1. Calcul d\'itinéraire', 1)
req(d, 'SRS-NAV-001/2', 'Algorithme de routage',
    ['Le logiciel doit calculer l\'itinéraire le plus rapide à l\'aide d\'un algorithme A* bidirectionnel sur le graphe routier.',
     'Le calcul doit aboutir en moins de 1 s pour un trajet de 500 km.'],
    [('Priorité', 'Haute'), ('Statut', 'Validé'), ('Parent', 'SYS-001/1')])
req(d, 'SRS-NAV-002/1', 'Recalcul automatique',
    'En cas d\'écart de plus de 50 m avec l\'itinéraire, le logiciel doit relancer le calcul (cf. SRS-NAV-001).',
    [('Priorité', 'Haute'), ('Statut', 'Validé'), ('Parent', 'SYS-001/1')], style='table')
req(d, 'SRS-NAV-003/1', 'Fusion GNSS / odométrie',
    'Le logiciel doit fusionner les mesures GNSS et odométriques par un filtre de Kalman étendu.',
    [('Priorité', 'Haute'), ('Statut', 'Validé'), ('Parent', 'SYS-002/2')], style='marker')
req(d, 'SRS-NAV-010/1', 'Annonce des manœuvres',
    'Le logiciel doit déclencher l\'annonce vocale d\'une manœuvre lorsque la distance restante passe sous 250 m.',
    [('Priorité', 'Moyenne'), ('Statut', 'Validé'), ('Parent', 'SYS-003/1')])
req(d, 'SRS-NAV-007/1', 'Chiffrement de l\'historique',
    'L\'historique des trajets doit être chiffré en AES-256 avant écriture sur la mémoire flash.',
    [('Priorité', 'Haute'), ('Statut', 'Validé'), ('Parent', 'SYS-006/1')])
req(d, 'SRS-NAV-005/1', 'Démarrage rapide',
    'Le logiciel doit restaurer la dernière position connue au démarrage afin de respecter SYS-004.',
    [('Priorité', 'Haute'), ('Statut', 'Validé'), ('Parent', 'SYS-004/1')])
req(d, 'SRS-NAV-008/1', 'Mise à jour des cartes',
    'Le logiciel doit vérifier la signature numérique d\'un paquet cartographique avant de l\'installer.',
    [('Priorité', 'Haute'), ('Statut', 'Brouillon'), ('Parent', 'SYS-005/1')])
save(d, 'SRS_Navigation_v2.0.docx')

# ---------------------------------------------------------------- Conception (PDF)
d = new_doc('Document de conception logicielle — Navigation', 'Référence : SDD-NAV — Version 1.0 — couvre SRS-NAV v1.0')
d.add_heading('Composants', 1)
req(d, 'SDD-NAV-001/1', 'Composant RouteEngine',
    ['Le composant RouteEngine implémente l\'algorithme de routage décrit par SRS-NAV-001 ainsi que le recalcul automatique '
     'exigé par SRS-NAV-002. Il expose une interface asynchrone afin de ne pas bloquer l\'interface homme-machine pendant '
     'les calculs longs, et publie la progression du calcul toutes les 100 ms.'],
    [('Statut', 'Validé'), ('Couvre', 'SRS-NAV-001/1, SRS-NAV-002/1')])
req(d, 'SDD-NAV-002/1', 'Composant Localizer',
    'Le composant Localizer réalise la fusion de capteurs spécifiée par SRS-NAV-003 et fournit la position à RouteEngine (SDD-NAV-001).',
    [('Statut', 'Validé'), ('Couvre', 'SRS-NAV-003/1')])
req(d, 'SDD-NAV-003/1', 'Composant VoiceGuide',
    'Le composant VoiceGuide planifie les annonces vocales conformément à SRS-NAV-004.',
    [('Statut', 'En revue'), ('Couvre', 'SRS-NAV-004')])
req(d, 'SDD-NAV-004/1', 'Composant SecureStore',
    'Le composant SecureStore chiffre l\'historique (SRS-NAV-007) et gérera les paquets cartographiques signés (SRS-NAV-099).',
    [('Statut', 'Brouillon'), ('Couvre', 'SRS-NAV-007')])
to_pdf(save(d, 'SDD_Navigation_v1.0.docx'))

# ---------------------------------------------------------------- Plan de test (PDF)
d = new_doc('Plan de test — Module Navigation', 'Référence : TST-NAV — Version 1.0')
req(d, 'TST-NAV-001/1', 'Performance du routage',
    'Mesurer le temps de calcul d\'un trajet de 500 km sur la cible. Vérifie SRS-NAV-001 et SYS-001.',
    [('Méthode', 'Test'), ('Résultat attendu', 'temps < 2 s')])
req(d, 'TST-NAV-002/1', 'Précision de positionnement',
    'Rouler 2 h sur le circuit de référence et comparer à la vérité terrain. Vérifie SRS-NAV-003 et SYS-002.',
    [('Méthode', 'Test'), ('Résultat attendu', 'erreur < 5 m (95 %)')])
req(d, 'TST-NAV-003/1', 'Démarrage à froid',
    'Mettre sous tension et chronométrer la disponibilité. Vérifie SRS-NAV-005.',
    [('Méthode', 'Test'), ('Résultat attendu', 'temps < 10 s')])
to_pdf(save(d, 'TST_Navigation_v1.0.docx'))

print('Exemples générés dans', os.path.abspath(OUT))
for f in sorted(os.listdir(OUT)):
    print(' -', f)

# ---------------------------------------------------------------- Fixture de test : en-têtes / pieds de page (PDF multi-pages)
from docx.oxml.ns import qn
from docx.oxml import OxmlElement


def add_field(paragraph, code):
    run = paragraph.add_run()
    for kind, text in (('begin', None), (None, code), ('separate', None), (None, '1'), ('end', None)):
        if kind:
            el = OxmlElement('w:fldChar'); el.set(qn('w:fldCharType'), kind)
        elif text == code:
            el = OxmlElement('w:instrText'); el.set(qn('xml:space'), 'preserve'); el.text = f' {code} '
        else:
            el = OxmlElement('w:t'); el.text = text
        run._r.append(el)


FIX = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures')
os.makedirs(FIX, exist_ok=True)
d = new_doc('Spécification paginée', 'Document de test : en-têtes et pieds de page')
sec = d.sections[0]
sec.header.paragraphs[0].text = 'Spécification paginée — Réf. DOC-SPEC-042 — Diffusion restreinte'
fp = sec.footer.paragraphs[0]
fp.add_run('Édition 3 du 08/12/2026 — Page ')
add_field(fp, 'PAGE')
fp.add_run(' / ')
add_field(fp, 'NUMPAGES')
long = ('Le logiciel doit traiter chaque message reçu sur le bus de terrain, vérifier son intégrité, '
        'horodater sa réception et le transmettre au module applicatif concerné sans perte ni duplication. ')
for k in range(1, 13):
    req(d, f'PAG-{k:03d}/1', f'Exigence paginée {k}', [long * 3, long * 2],
        [('Priorité', 'Haute'), ('Statut', 'Validé')])
path = os.path.join(FIX, 'header_footer.docx')
d.save(path)
subprocess.run(['soffice', '--headless', '--convert-to', 'pdf', '--outdir', FIX, path],
               check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
os.remove(path)
print('Fixture générée :', os.path.join(FIX, 'header_footer.pdf'))
