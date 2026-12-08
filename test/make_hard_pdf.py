#!/usr/bin/env python3
"""Fixture « difficile » pour les en-têtes / pieds de page (test/fixtures/header_footer_hard.pdf) :
- l'en-tête est dessiné APRÈS le corps dans le flux du PDF (ordre d'extraction ≠ ordre visuel) ;
- en-tête de 4 lignes, pieds de page différents sur les pages paires et impaires ;
- page de garde sans en-tête ; exigences coupées par les sauts de page.
Usage : python3 test/make_hard_pdf.py (nécessite reportlab)."""
import os
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'header_footer_hard.pdf')
W, H = A4
body = []
for k in range(1, 9):
    body += [f'[HRD-{k:03d}/2] (Exigence difficile {k})',
             'Le logiciel doit acquérir les mesures du capteur à la fréquence nominale,',
             'filtrer les valeurs aberrantes et publier la moyenne glissante sur le bus.',
             'Il doit signaler toute perte de capteur en moins de 200 ms au superviseur.',
             'La configuration du filtre est chargée au démarrage depuis la mémoire non volatile.',
             'Note : la fréquence nominale est définie',
             'dans le document d\'interface.',
             'Priorité: Haute',
             'Description: Le temps de détection est mesuré',
             'entre la perte du signal et l\'émission de l\'alarme.',
             'Statut: Validé',
             '[ReqEnd]', '']
c = canvas.Canvas(OUT, pagesize=A4)
c.setTitle('Spécification difficile')
# Page de garde : pas d'en-tête ni de pied de page
c.setFont('Helvetica-Bold', 20); c.drawString(72, H / 2, 'Spécification difficile — page de garde')
c.showPage()
lines_per_page, page, i = 30, 2, 0
total = 1 + (len(body) + lines_per_page - 1) // lines_per_page
while i < len(body):
    # 1) le corps d'abord
    c.setFont('Helvetica', 10)
    y = H - 130
    for line in body[i:i + lines_per_page]:
        c.drawString(72, y, line); y -= 20
    i += lines_per_page
    # 2) puis l'en-tête (4 lignes) et le pied de page, dessinés après le corps
    c.setFont('Helvetica', 8)
    for j, h in enumerate(['ACME Systèmes — Direction technique', 'Spécification difficile',
                           'Réf. DOC-HARD-007 — Révision C', 'Diffusion restreinte']):
        c.drawString(72, H - 40 - j * 10, h)
    if page % 2:
        c.drawRightString(W - 72, 40, f'Page {page} / {total}')
    else:
        c.drawString(72, 40, f'Édition du 08/12/2026 — page {page}')
    c.showPage(); page += 1
c.save()
print('Fixture générée :', OUT, '-', total, 'pages')
