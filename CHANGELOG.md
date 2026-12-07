# Changelog

## 1.0.0
- Indexation des exigences dans les documents Word (.docx/.docm) et PDF (PDF.js embarqué, pdftotext en secours), plus .txt/.md et .doc/.odt/.rtf via LibreOffice.
- Expressions régulières configurables : en-tête, fin, attributs, marqueur d'attributs, références, lignes ignorées.
- Arbre des exigences, texte extrait navigable (survol, F12, Maj+F12, plan, CodeLens, Ctrl+T), diagnostics.
- Comparaison de deux versions façon `git diff` : ajoutées, modifiées, supprimées, renommées, déplacées ; vue unifiée / côte à côte, surlignage mot à mot, export `.diff` et CSV, éditeur de diff natif.
- Graphe de traçabilité inter-documents (vue exigences / documents, voisinage, filtres, export SVG/PNG).
