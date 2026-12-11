"""PDF de 40 pages (dont 3 en paysage) avec un en-tête « . / Monprojet / Page : n/N » ; « Monprojet » et « . »
apparaissent aussi seuls dans le corps de quelques pages."""
import os
from reportlab.lib.pagesizes import A4, landscape
from reportlab.pdfgen import canvas

c = canvas.Canvas(os.path.join(os.path.dirname(__file__), 'fixtures', 'header_body.pdf'), pagesize=A4)
N = 40
for p in range(1, N + 1):
    size = landscape(A4) if p in (10, 11, 25) else A4
    c.setPageSize(size); w, h = size
    c.setFont('Helvetica', 9)
    c.drawString(40, h - 30, '.'); c.drawString(40, h - 42, 'Monprojet'); c.drawString(40, h - 54, f'Page : {p}/{N}')
    c.setFont('Helvetica', 11)
    y = h - 120
    if p == 1:
        c.drawString(60, y, 'Monprojet'); c.drawString(60, y - 20, 'Specification systeme')
    else:
        for k in range(3):
            i = (p - 2) * 3 + k
            for line in [f'[SYS-{i:03d}/1] (Exigence {i})', 'Le systeme doit faire une chose importante.', 'Allocation : BACK;', '[ReqEnd]']:
                c.drawString(60, y, line); y -= 16
            y -= 10
        if p == 5: c.drawString(60, y, '.'); y -= 16
        if p == 6: c.drawString(60, y, 'Monprojet'); y -= 16
    c.showPage()
c.save()
