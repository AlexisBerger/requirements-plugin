# Changelog

## 1.0.1
- Lecture des PDF : corrige l'erreur « The API version … does not match the Worker version … » quand une autre extension (visionneuse PDF…) a chargé sa propre version de PDF.js dans VS Code. L'extension utilise désormais toujours son propre worker, sans perturber l'autre extension.
- Lecture des PDF sous Windows : chemin des cmaps PDF.js.
- CI : release sur les tags `X.Y.Z` / `vX.Y.Z`, y compris si la release existe déjà.

## 1.0.0
- Indexation des exigences dans les documents Word (.docx/.docm) et PDF (PDF.js embarqué, pdftotext en secours), plus .txt/.md et .doc/.odt/.rtf via LibreOffice.
- Expressions régulières configurables : en-tête, fin, attributs, marqueur d'attributs, références, lignes ignorées.
- Arbre des exigences, texte extrait navigable (survol, F12, Maj+F12, plan, CodeLens, Ctrl+T), diagnostics.
- Comparaison de deux versions façon `git diff` : ajoutées, modifiées, supprimées, renommées, déplacées ; vue unifiée / côte à côte, surlignage mot à mot, export `.diff` et CSV, éditeur de diff natif.
- Graphe de traçabilité inter-documents (vue exigences / documents, voisinage, filtres, export SVG/PNG).
