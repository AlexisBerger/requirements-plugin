"""Document Word de 4 pages (sauts de page explicites) : page de garde, sommaire, exigences, annexe."""
import os
from docx import Document

d = Document()
d.add_heading('Page de garde — [GARDE-001/1] (Pas une exigence)', 0)
d.add_paragraph('Diffusion restreinte')
d.add_page_break()
d.add_heading('Sommaire', 1)
d.add_paragraph('[SOM-001/1] (Entrée de sommaire)')
d.add_paragraph('[ReqEnd]')
d.add_page_break()
for i in (1, 2):
    d.add_paragraph(f'[PG-00{i}/1] (Exigence {i})')
    d.add_paragraph(f'Le système doit faire la chose {i}.')
    d.add_paragraph('[ReqEnd]')
d.add_page_break()
d.add_heading('Annexe', 1)
d.add_paragraph('[ANX-001/1] (Exemple en annexe)')
d.add_paragraph('[ReqEnd]')
d.save(os.path.join(os.path.dirname(__file__), 'fixtures', 'pages.docx'))
