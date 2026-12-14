# Changelog

## 1.29.0
- Tableau de couverture : **filtre par type d'incohérence** (liste déroulante : toutes les exigences, avec incohérence, sans incohérence, ou un type précis avec le nombre d'exigences concernées ; conservé).
- Vue Incohérences : sous chaque type, les incohérences sont **regroupées par document** (document de l'exigence ; à défaut la matrice ou la source du test), avec leur nombre.

## 1.28.0
- Traçabilité : **filtre de périmètre `filter`** dans `traceability.json` (racine, niveau ou document) — ex. `"filter": "Product Version < 3"` : seules les exigences qui y répondent sont prises en compte ; les autres sont ignorées (ni couverture, ni incohérence, ni comptage ; « n hors périmètre » dans le tableau). Les lignes de matrice et les tests qui citent une exigence hors périmètre ne sont pas signalés comme inconnus.
- Filtres : `<`, `<=`, `>`, `>=` comparent les numéros de version (`V2`, `v3.1`, `2.0.1`, `Version 2.5`, `3` = `3.0`).

## 1.27.0
- Traçabilité : une exigence déclarée **C ou PC** dans la matrice mais qu'**aucune exigence enfant ni aucun test** ne couvre a le statut **« Déclarée sans lien »** (avertissement, couleur d'avertissement) au lieu de C ; elle n'est plus comptée comme conforme. L'incohérence correspondante passe en avertissement et ouvre la ligne de la matrice.

## 1.26.2
- Traçabilité : une exigence **N/A** dans une matrice, sans autre statut déclaré, est non applicable aussi aux documents enfants sans matrice (avant : « Non couverte » quand le niveau inférieur comptait un document sans matrice).
- Matrices : statut suivi d'un commentaire reconnu (`N/A (hors périmètre)`, `N/A - voir SRS`, `NA*`, `C : voir note`, `PC (lot 2)`), ainsi que `N / A` et « Conforme partiellement » (avant : statut non reconnu → exigence « Non couverte »).

## 1.26.1
- Traçabilité : une exigence **TR** sans autre statut déclaré (C, PC, NC) n'attend aucune exigence enfant — elle est non applicable aussi aux documents enfants sans matrice ou dont l'applicabilité n'est pas précisée (avant : « Non couverte » si un autre document enfant n'avait pas de matrice).

## 1.26.0
- Traçabilité : statut **TR** (transférée) dans une matrice → l'exigence n'est **pas applicable** au document enfant de cette matrice (couverture « Non applicable »), comme N/A, même si le filtre la rend applicable. L'information « transférée » et l'incohérence « TR mais liée à une exigence enfant » restent signalées.

## 1.25.0
- Traçabilité : exigence **applicable selon le filtre** mais **N/A dans la matrice** → couverture « Non applicable » (la matrice fait foi) et incohérence « applicabilité » avec la matrice et la ligne.
- PDF : en-têtes / pieds de page mieux retirés — un texte d'en-tête (« Monprojet », « . ») qui apparaît aussi seul dans le corps de quelques pages reste reconnu comme en-tête (il n'est considéré comme contenu que s'il figure dans le corps d'au moins la moitié autant de pages) ; « Page : 50/500 » reconnu comme numéro de page.

## 1.24.1
- Tableau de couverture : la règle d'applicabilité (filtre, attribut) s'affiche dans l'**info-bulle** du statut de couverture (souligné en pointillés) au lieu d'une ligne sous le statut.

## 1.24.0
- Traçabilité : filtre d'applicabilité **par document** (`levels[].documents[]` : `{ "files": "SYS_Ihm*.pdf", "applicability": "Allocation ~ FRONT" }`), prioritaire sur celui du niveau, lui-même prioritaire sur celui par défaut ; `""` = toutes les exigences du document applicables.
- Le filtre sélectionne les exigences applicables (`Allocation ~ BACK` : seulement celles dont Allocation contient BACK). Un filtre de niveau ou de document s'applique aussi aux documents enfants reliés par une matrice (information si la matrice déclare C / PC une exigence hors filtre) ; seul le filtre par défaut laisse la matrice décider.
- La raison affichée indique le document quand le filtre vient de lui.

## 1.23.0
- Traçabilité : le filtre d'applicabilité (`applicability`, par niveau ou par défaut) ne s'applique plus aux documents enfants **reliés par une matrice** : la matrice décide de l'applicabilité (N/A pour exclure). Plus d'incohérence « non applicable (filtre) mais déclarée C / citée » pour ces documents. Le filtre reste actif pour les documents enfants sans matrice.

## 1.22.1
- Retour arrière du changement de la 1.20.0 : un attribut placé **avant** le texte de l'exigence n'est plus reconnu ; la première ligne du corps reste du texte (comportement antérieur). Les attributs se placent après le texte.

## 1.22.0
- Traçabilité : incohérence « statut contradictoire » pour chaque ligne de matrice **N/A, TR ou NC** alors qu'une exigence enfant est liée — par citation dans la spec enfant ou par la colonne « exigence enfant » de la matrice (avant : N/A et NC seulement, et seulement par citation). Le message indique la matrice et la ligne, qui s'ouvre au clic.

## 1.21.1
- Traçabilité : un attribut d'applicabilité dont la valeur ne désigne aucun document enfant ni Oui / Non (ex. `Product Version Applicability : 1.0`) est **ignoré** (avertissement) au lieu de rendre l'exigence non applicable à tous les documents.
- Création de la configuration : `applicabilityAttribute` n'est proposé que pour un attribut dont les valeurs sont des Oui / Non ou des noms de documents.

## 1.21.0
- Tableau de couverture : la **zone des documents** (chaîne des niveaux) est **redimensionnable** — séparateur à glisser entre les documents et le tableau, bouton « Documents (n) » pour la replier / l'afficher, double-clic pour revenir à la taille automatique (au plus 38 % de la hauteur). Taille et état conservés. La zone défile si elle contient beaucoup de documents.

## 1.20.0
- Attributs placés **en tête** de l'exigence (juste après l'en-tête, avant le texte) reconnus, y compris sur plusieurs lignes (`Allocation :` / `BACK;` / `FRONT;`). Avant, la première ligne du corps était toujours du texte : l'attribut était invisible pour les filtres, dont le filtre d'applicabilité (`Allocation ~ BACK || Req Allocation ~ BACK` ne retenait aucune exigence de ces documents).

## 1.19.0
- Traçabilité : quand **aucune matrice n'est déclarée** entre un document et un document enfant, la compliance découle de la traçabilité définie dans le document enfant — exigence citée dans sa version courante → **C** (« traçabilité » dans le tableau, « par traçabilité » dans l'arbre) au lieu de « Liée ». Citée seulement dans une version obsolète : « Liée » avec avertissement. Une matrice déclarée pour ce couple de documents reste prioritaire. Option `complianceWithoutMatrix: false` pour l'ancien comportement.

## 1.18.0
- Extraction : **pages à ignorer** (`specNav.extraction.ignorePages`, ou `ignorePages` par document dans `fileOverrides`) — `1`, `1-3`, `-1` (dernière), `-2--1`, `40-`… PDF : pages réelles (la détection des en-têtes / pieds de page porte sur les pages restantes) ; Word : pagination enregistrée par Word, sinon sauts de page explicites ; texte : sauts de page. Pages retirées indiquées dans le journal.

## 1.17.0
- Traçabilité : un test **réussi sur une version obsolète** de l'exigence est affiché en **avertissement** (⚠, couleur d'avertissement) et non plus comme réussi : nouveau statut « Test réussi sur une version obsolète », retenu pour l'exigence s'il n'y a pas de résultat plus grave (échec, bloqué, non exécuté). Visible dans l'arbre, le tableau (pastille, légende, barre de répartition) et l'export CSV.

## 1.16.0
- Traçabilité : **export des cas de test Squash TM** (classeur d'export, onglets `TEST_CASES` et `LINK_REQ_TC`) reconnu automatiquement : les exigences vérifiées par chaque cas de test sont lues dans `LINK_REQ_TC` (avant : aucune exigence détectée). Identifiant lu dans le nom de l'exigence, sinon dans sa référence via l'export des exigences Squash (`requirements`, onglet `REQUIREMENT`) ; exigences non reconnues signalées.
- Lecture des classeurs **Excel 97-2003 (`.xls`)**, format d'export par défaut de Squash TM, pour les tests et les matrices ; le format est déterminé par le contenu (un `.xlsx` nommé `.xls` est accepté).
- Création de la configuration : détection des exports `test-case-export-*` et `requirement-export-*`.

## 1.15.0
- Traçabilité : **exports CSV d'exécution de campagne Squash TM** comme rapports de test (`tests.campaigns`) — exports simple, standard, complet (une ligne par pas, regroupée) ou personnalisé. Verdict de la dernière exécution de chaque cas de test (date, toutes itérations et tous fichiers confondus), rattaché par `TC_REF`, sinon par nom ; statuts anglais (`SUCCESS`, `FAILURE`, `BLOCKED`, `READY`, `UNTESTABLE`…) ou français.
- Tableaux CSV : encodage détecté (UTF-8, UTF-16, sinon Windows-1252).
- Verdict d'une source : un résultat daté l'emporte sur un résultat sans date.
- Création de la configuration : détection des exports `EXPORT_CPG_*`.

## 1.14.0
- Attributs : la clé peut contenir des parenthèses et `& # +` (`Product Option(s): …`, `Allocation (SW): …`, `R&D Owner: …`). Avant, la ligne était rattachée au texte ou à l'attribut précédent, et l'attribut était invisible pour les filtres (dont le filtre d'applicabilité).
- Un paramètre `attributePattern` resté à l'ancienne valeur par défaut (recopiée dans settings.json ou dans une règle `fileOverrides`) est remplacé automatiquement par la nouvelle.

## 1.13.0
- Filtres (attributs, comparaison, traçabilité) : **`||`** = ou entre groupes de conditions, `;` restant prioritaire : `Couverture ~ NC || Test ~ FAIL; Lot = Lot 1` = « NC » ou « échec du lot 1 ».
- Assistant de filtre : choix « Ajouter comme alternative (OU) » ; ajout d'une condition (assistant, clic sur une cellule du tableau de couverture) appliqué à chaque groupe.

## 1.12.0
- Traçabilité : une exigence de bas niveau peut tracer **directement** une exigence de haut niveau, en sautant un ou plusieurs niveaux (ex. conception → système).
  - Elle apparaît dans la colonne **Exigences parents** (en italique, avec le niveau dans l'info-bulle) et, côté haut niveau, dans **Exigences enfants** et dans l'arbre.
  - Une exigence tracée seulement de cette façon est « Liée » et non plus « Non couverte » (sauf si un document du niveau suivant est explicitement applicable).
  - Nouvelle catégorie d'incohérence (information) « Tracées en sautant un niveau » ; version citée obsolète signalée.

## 1.11.0
- Tableau de couverture : colonne **Exigences parents** pour les documents des niveaux inférieurs (lien par référence ou par matrice, version citée obsolète signalée, clic pour ouvrir l'exigence parent) ; champ de filtre `Parent` ; colonne ajoutée à l'export CSV et à l'info-bulle de l'arbre.
- Correction : exigences enfants absentes de la spécification de haut niveau quand le document enfant recopie l'en-tête de l'exigence parent (même format `[ID/version] (titre)`) — la référence était rattachée à cette copie locale. Les exigences enfants sont désormais trouvées directement par l'identifiant cité, et la double définition est signalée (incohérence « Identifiant défini dans plusieurs niveaux »).

## 1.10.2
- Traçabilité : chemins **absolus** et **hors de l'espace de travail** dans la configuration (`C:\\tests\\**\\*.robot`, `C:/tests/**/*.robot`, `/data/tests/**/*.robot`) pour les fichiers Robot, les résultats, les matrices et les rapports ; avant, seul un chemin absolu vers un fichier précis était accepté. Les fichiers correspondants sont surveillés.
- Les `\` des chemins Windows sont acceptés aussi dans les motifs relatifs et ceux des documents.
- Configuration JSON invalide à cause de `\` non doublés : message expliquant comment écrire le chemin.

## 1.10.1
- Traçabilité : `output.xml` Robot Framework lu en flux, sans être chargé en mémoire (fichiers de plusieurs centaines de Mo).
- Ouverture d'un fichier de plus de 50 Mo : confiée directement à l'éditeur (VS Code ne transmet pas ces fichiers aux extensions — erreur « files above 50MB cannot be synchronized with extensions »).
- Un test présent seulement dans `output.xml` ouvre sa source `.robot` (chemin et ligne enregistrés par Robot) au lieu du fichier de résultats ; rapprochement des résultats et des tests insensible à la casse et aux espaces, comme Robot.

## 1.10.0
- Traçabilité : **applicabilité entre chaque document parent et chaque document enfant**.
  - Matrice de compliance : `N/A` → non applicable aux documents enfants de la matrice ; colonne « exigence enfant » ne citant que certains documents → non applicable aux autres. N/A n'est plus signalé comme une incohérence.
  - Attribut de l'exigence parent (`applicabilityAttribute`) : Oui / Non ou liste des documents enfants (nom, famille ou `alias`).
  - Couverture évaluée document par document : exigence non couverte par un document auquel elle s'applique, absente d'une matrice seulement si elle concerne ses documents, désaccord matrice / attribut, valeur d'attribut inconnue, N/A ou non applicable mais citée.
  - Vue Couverture : une branche par document enfant ; tableau : colonne « Par document », champs de filtre `Applicable à` / `Non applicable à`.
- Exemple : deuxième document du niveau Logiciel (SRS IHM) et sa matrice.

## 1.9.0
- **Mode traçabilité** : nouveau conteneur **Traçabilité** dans la barre d'activité (vues *Couverture* et *Incohérences*) et **tableau de couverture**.
  - Plusieurs niveaux de spécification, chacun avec plusieurs documents, décrits dans `.specnav/traceability.json` (commande de création, schéma JSON).
  - Matrices de compliance **Excel, CSV ou PDF** : identifiant parent + statut `C` / `PC` / `NC` / `N/A` / `TR`, exigences enfants par colonne ou par lien défini dans la configuration ; les autres colonnes sont affichées et filtrables.
  - Tests **Robot Framework** (exigences dans la documentation / les tags, verdicts de `output.xml`), **Squash TM** (API REST avec jeton dans le trousseau, ou export Excel), **rapports PDF** (identifiant + verdict).
  - Détection des exigences non couvertes, couvertes par une version obsolète, des statuts contradictoires, des problèmes d'applicabilité, des identifiants inconnus, des tests en échec ou absents.
- Rapports de test : verdicts accentués (`Échec`, `Bloqué`) reconnus.

## 1.8.2
- Texte extrait : espace de 6 px entre la barre verticale de chaque exigence et le texte (réglable : `specNav.display.barSpacing`).

## 1.8.1
- **Attributs sur plusieurs lignes** : corrige 4 cas mal reconnus :
  - clé seule de 3 ou 4 mots (`Critère de validation:` puis la valeur sur les lignes suivantes) ; une phrase d'introduction (« Le système doit : ») reste du texte ;
  - ligne de suite contenant `:` (« selon la règle suivante : 3 essais ») : n'ouvre plus un nouvel attribut si elle commence par une minuscule ;
  - tableau Word clé / valeur dont la valeur a plusieurs paragraphes : les lignes sont conservées ;
  - même tableau dans un PDF : colonnes détectées (PDF.js : grand écart ou blanc étiré ; pdftotext : mode `-layout`), séparées par une tabulation. Les tableaux de 3 colonnes ou plus ne sont pas pris pour des attributs.

## 1.8.0
- **Coloration du texte extrait selon le rôle** de chaque partie de l'exigence : identifiant, version, titre, marqueurs, clés / valeurs d'attributs (y compris sur plusieurs lignes), libellé / texte des notes, références (à jour, ancienne version, introuvable), texte hors exigence. 12 couleurs de thème `specNav.*` personnalisables (`workbench.colorCustomizations`) ; paramètre `specNav.display.highlight`.

## 1.7.0
- **Filtre par attributs** (`Statut = Validé; Priorité != Basse`, opérateurs `=` `!=` `~` `!~` `>` `>=` `<` `<=`, présence / absence, alternatives `a | b`, champs `id`, `version`, `titre`, `texte`, `note`, `document`) : assistant listant attributs et valeurs, appliqué à l'arbre, au graphe, à « Aller à une exigence » et au rapport de comparaison (avec ses exports). Mémorisé par espace de travail.

## 1.6.0
- **En-tête strict par défaut** `[<id>/<version>] (<titre>)` : version obligatoire, titre entre parenthèses, rien d'autre sur la ligne. Un texte comme `[Text-test].` n'est plus pris pour un en-tête. L'ancien format `[id] Titre` n'est plus reconnu par défaut (regex de compatibilité dans le README).
- Nouvelle commande **Spec : Écrire les regex par défaut dans les paramètres** : écrit les regex dans `settings.json` avec les `\` correctement doublés.
- Avertissement quand une regex semble avoir perdu ses `\` (`s*` au lieu de `\s*`), y compris dans `fileOverrides`.

## 1.5.0
- Comparaison : case **« Seulement les exigences ayant changé de version »**. Les exigences modifiées ou renommées sans changement de numéro de version sont comptées comme inchangées (compteurs, sommaire, exports `.diff` et CSV) ; ajouts et suppressions conservés. Choix mémorisé.

## 1.4.0
- **En-têtes / pieds de page des PDF** : détection d'après la position réelle des lignes sur la page (PDF.js) et non plus l'ordre du texte. Corrige les cas où ils n'étaient pas ignorés : en-tête placé après le corps dans le flux PDF, en-têtes de plus de 3 lignes, pieds de page différents sur les pages paires / impaires, page de garde sans en-tête. Un texte présent dans le corps d'une page n'est jamais retiré ; numéros de page seuls toujours retirés.
- Nouveaux paramètres `specNav.extraction.headerMarginMm` / `footerMarginMm` (zones fixes en mm), réglables aussi par fichier dans `fileOverrides`, comme `ignoreHeadersFooters`.
- Changer ces réglages ou `fileOverrides` ré-extrait les documents concernés.

## 1.3.0
- **Attributs sur plusieurs lignes** au format `<clé>: <texte>` : les lignes suivantes prolongent la valeur, qui peut aussi commencer à la ligne suivante (`Description:` seul). Valeurs multi-lignes affichées dans le survol, le plan, l'arbre et le graphe ; références détectées dans toutes les lignes.
- **Notes** `Note : <texte>` sur plusieurs lignes, distinctes des attributs (paramètre `specNav.requirement.notePattern`) : survol, arbre, plan, graphe, comparaison et export CSV.
- Nouveau paramètre `specNav.requirement.attributeKeys` (clés autorisées, aussi utilisable dans `fileOverrides`).
- `attributePattern` par défaut : séparateur `:` (plus `=`), clé de 1 à 4 mots ; `|` et tabulation restent acceptés pour les tableaux Word.

## 1.2.0
- **Regex par fichier** : paramètre `specNav.requirement.fileOverrides` (motif glob + regex redéfinies), règles cumulables, validation avec le nom de la règle fautive, mention « regex dédiées » dans l'arbre. Survol et F12 utilisent la regex de références du fichier.

## 1.1.0
- **Versions des exigences** : nouvel en-tête par défaut `[<id>/<version>] (<titre>)` (l'ancien `[<id>] Titre` reste reconnu ; les parenthèses autour du titre sont retirées).
- Références versionnées (`SYS-001/2`) : détection des liens vers une ancienne version (diagnostic, CodeLens, arbre, graphe).
- Comparaison : changement de version affiché (`v1 → v2`), alertes « contenu modifié sans changement de version », « version en baisse » ; filtre dédié ; colonnes de version dans l'export CSV et le `.diff`.
- Nouveaux paramètres : `specNav.references.checkReferenceVersions`, `specNav.diagnostics.staleReferences`.
- **En-têtes et pieds de page** ignorés dans les PDF (option `specNav.extraction.ignoreHeadersFooters`, activée par défaut) : les lignes répétées en haut / bas des pages ne polluent plus les exigences coupées par un saut de page.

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
