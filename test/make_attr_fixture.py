#!/usr/bin/env python3
"""Fixture : attributs sur plusieurs lignes, sous toutes leurs formes (test/fixtures/attributes_multiline.docx / .pdf).
Usage : python3 test/make_attr_fixture.py (nécessite python-docx et LibreOffice)."""
import os
import subprocess
from docx import Document

FIX = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures')
d = Document()
P = d.add_paragraph
# 1. lignes simples
P('[MLA-001/1] (Lignes simples)'); P('Texte.'); P('Description: première ligne'); P('deuxième ligne'); P('Statut: Validé'); P('[ReqEnd]')
# 2. retour à la ligne manuel (Maj+Entrée) dans le paragraphe
P('[MLA-002/1] (Retour manuel)'); P('Texte.')
p = d.add_paragraph(); r = p.add_run('Description: première ligne'); r.add_break(); p.add_run('deuxième ligne')
P('Statut: Validé'); P('[ReqEnd]')
# 3. clé seule de 3 mots, valeur sur les lignes suivantes
P('[MLA-003/1] (Clé longue seule)'); P('Texte.'); P('Critère de validation:'); P('mesure au banc'); P('sur 3 essais'); P('Statut: Validé'); P('[ReqEnd]')
# 4. ligne de suite contenant « : »
P('[MLA-004/1] (Deux-points dans la suite)'); P('Texte.'); P('Description: le seuil est fixé'); P('selon la règle suivante : 3 essais'); P('Statut: Validé'); P('[ReqEnd]')
# 5. tableau clé / valeur, valeur sur plusieurs paragraphes
P('[MLA-005/1] (Tableau)'); P('Texte.')
t = d.add_table(rows=0, cols=2); t.style = 'Table Grid'
c = t.add_row().cells; c[0].text = 'Description'; c[1].text = 'première ligne'; c[1].add_paragraph('deuxième ligne')
c = t.add_row().cells; c[0].text = 'Statut'; c[1].text = 'Validé'
P('[ReqEnd]')
# 6. liste à puces dans la valeur
P('[MLA-006/1] (Puces)'); P('Texte.'); P('Critères: les conditions suivantes'); P('- condition A'); P('- condition B'); P('Statut: Validé'); P('[ReqEnd]')
# 7. phrase d'introduction « … doit : » suivie d'une liste : reste du texte
P('[MLA-007/1] (Phrase introductive)'); P('Texte.'); P('Le système doit :'); P('- démarrer'); P('- s\'arrêter'); P('Statut: Validé'); P('[ReqEnd]')
path = os.path.join(FIX, 'attributes_multiline.docx')
d.save(path)
subprocess.run(['soffice', '--headless', '--convert-to', 'pdf', '--outdir', FIX, path], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print('Fixtures générées dans', FIX)
