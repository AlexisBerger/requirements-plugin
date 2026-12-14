# Spec Navigator — exigences Word & PDF pour VS Code

[![CI](https://github.com/AlexisBerger/requirements-plugin/actions/workflows/ci.yml/badge.svg)](https://github.com/AlexisBerger/requirements-plugin/actions/workflows/ci.yml)

Extension VS Code pour travailler avec des documents de spécification au format **Word (.docx)** et **PDF** :

- **indexe les exigences** de tous les documents de l'espace de travail, selon des **expressions régulières configurables** ;
- **compare deux versions** d'une spécification exigence par exigence, dans un style `git diff` (ajoutées, modifiées, supprimées, renommées, déplacées) ;
- **navigue dans la traçabilité** entre spécifications (identifiants cités dans le contenu des exigences), notamment via un **graphe interactif** ;
- **mode traçabilité** : couverture des exigences sur toute la chaîne, des spécifications de plus haut niveau jusqu'aux tests (matrices de compliance Excel / PDF, Robot Framework, Squash TM, rapports de test PDF), avec la liste des incohérences.

Aucune dépendance à installer : la lecture des .docx est intégrée et PDF.js est embarqué.

---

## Installation

- **Depuis le fichier `.vsix`** : vue Extensions → menu `…` → *Installer depuis le VSIX…*, ou
  `code --install-extension spec-navigator-1.1.0.vsix`
- **En développement** : ouvrir ce dossier dans VS Code puis `F5` (lance une fenêtre avec le dossier `examples/`).

VS Code ≥ 1.85. Pour les PDF, PDF.js est utilisé ; si l'hôte d'extensions est trop ancien pour lui, l'extension se rabat sur `pdftotext` (poppler-utils) s'il est installé.

## Format des exigences (par défaut)

```
[SRS-NAV-001/2] (Algorithme de routage)      ← en-tête : [<id>/<version>] (<titre>)
Le logiciel doit calculer l'itinéraire…      ← texte (une ou plusieurs lignes)
Il respecte SYS-001.                         ← un identifiant cité = une référence
Priorité : Haute                             ← attributs « clé : valeur »
Statut : Validé
Parent : SYS-001/1                           ← référence vers la version 1 de SYS-001
[ReqEnd]                                     ← fin
```

L'en-tête est **strict** : version obligatoire, titre entre parenthèses (ou absent, il est alors lu sur la ligne suivante), rien d'autre sur la ligne. Un texte comme `[Text-test].` ou `[Voir annexe]` n'est donc jamais pris pour un en-tête. Pour accepter aussi l'ancien format `[SRS-NAV-001] Titre` (sans version), dans `settings.json` :

```jsonc
"specNav.requirement.startPattern": "^\\s*\\[(?<id>[A-Za-z][\\w.\\-]*?)(?:\\s*/\\s*(?<version>[^\\]\\s/]+))?\\]\\s*(?<title>.*?)\\s*$"
```

### Versions des exigences
- La version (`/2`, `/1.3`, `/B`…) est affichée partout : arbre, survol, plan, graphe, rapport de comparaison.
- **Références versionnées** : `SYS-001/1` cite la version 1. Si `SYS-001` est passée en version 2, la référence est **obsolète** : diagnostic dans *Problèmes*, CodeLens « N vers une ancienne version », ⚠ dans l'arbre et lien orange en tirets dans le graphe. Une référence sans version (`SYS-001`) suit toujours la version courante.
- **Comparaison** : un changement de version est un changement à part entière (catégorie *version*), et le rapport signale les incohérences :
  - contenu modifié **sans changement de version** ;
  - version qui **diminue** ;
  - version modifiée sans changement de contenu (information).

  Le filtre « ⚠ incohérence(s) de version » n'affiche qu'elles ; l'export CSV contient l'ancienne et la nouvelle version.
- Case **« Seulement les exigences ayant changé de version »** dans le rapport de comparaison : seules les modifications des exigences dont le numéro de version a changé sont prises en compte (les ajouts et suppressions restent affichés). Une exigence modifiée ou renommée sans changement de version compte alors comme inchangée — dans les compteurs, le sommaire et les exports `.diff` et CSV. Le choix est mémorisé.
- Désactivable avec `specNav.references.checkReferenceVersions` ; gravité réglable avec `specNav.diagnostics.staleReferences`.

Les attributs sont reconnus :
- en fin d'exigence, sous la forme `<clé>: <texte>` (clé de 1 à 4 mots, pouvant contenir `( ) & # + . / -`, ex. `Product Option(s)`, `R&D Owner`). **Le texte peut s'étendre sur plusieurs lignes** : toute ligne qui n'est pas un nouvel attribut prolonge le précédent (y compris une liste à puces, ou une ligne contenant `:` qui commence par une minuscule), et le texte peut commencer à la ligne suivante :
  ```
  Priorité: Haute
  Description: Le temps est mesuré
  depuis la mise sous tension.
  Critère de validation:
  mesure au banc, selon la règle suivante : 3 essais.
  [ReqEnd]
  ```
  Une ligne du type « Le système doit : » ou « Il faut : » reste du texte (phrase d'introduction, pas une clé). Les retours à la ligne manuels de Word (Maj+Entrée) sont respectés.
  Les attributs commencent à la première ligne `<clé>: <texte>` qui suit la première ligne du texte de l'exigence. Si votre texte contient des phrases avec `:` (« Remarque : … »), renseignez `specNav.requirement.attributeKeys` (ex. `["Priorité", "Statut", "Description"]`) : seules ces clés ouvriront alors un attribut ;
- dans un **tableau à 2 colonnes** (clé | valeur), en Word comme en PDF ; une valeur sur plusieurs paragraphes garde ses lignes. Les tableaux de 3 colonnes ou plus restent du texte ;
- après un marqueur `Attributs :` (tout ce qui suit est un attribut).

Le dossier `examples/` contient 5 spécifications d'exemple (3 Word, 2 PDF) dont deux versions de la même SRS.

## Configuration des expressions régulières

Tous les paramètres sont sous `specNav.*` (commande **Spec : Paramètres de Spec Navigator**).

> **Les `\` dans `settings.json`** : c'est du JSON, chaque `\` d'une regex doit être **doublé** (`\s` s'écrit `"\\s"`, `\[` s'écrit `"\\["`). L'écran des paramètres, lui, affiche et accepte la regex avec des `\` simples : une regex copiée de l'un vers l'autre perd donc ses `\`. La commande **Spec : Écrire les regex par défaut dans les paramètres** écrit les regex par défaut dans `settings.json` avec le bon échappement, comme point de départ ; et l'extension avertit si une regex semble avoir perdu ses `\` (`s*` au lieu de `\s*`). Ils peuvent être définis par projet dans `.vscode/settings.json`. Un changement de regex ré-analyse instantanément les documents (le texte extrait est en cache).

| Paramètre | Rôle | Groupes |
|---|---|---|
| `specNav.requirement.startPattern` | ligne d'en-tête | `id` (obligatoire), `version`, `title` |
| `specNav.requirement.endPattern` | ligne de fin | — |
| `specNav.requirement.attributePattern` | ligne d'attribut | `key`, `value` |
| `specNav.requirement.attributesStartPattern` | marqueur optionnel avant les attributs | — |
| `specNav.requirement.referencePattern` | identifiants cités (références) | `id`, `version` |
| `specNav.requirement.regexFlags` | drapeaux communs (`i`, `u`…) | — |
| `specNav.extraction.ignoreLinePatterns` | lignes ignorées (pieds de page PDF…) | — |

Sans groupes nommés, le groupe 1 est l'identifiant et le groupe 2 le titre (resp. clé / valeur).

Exemple pour un format `REQ_0012 - Titre` … `END` avec des attributs `@clé: valeur` :

```jsonc
{
  "specNav.requirement.startPattern": "^(?<id>REQ_\\d{4})\\s+-\\s+(?<title>.+)$",
  "specNav.requirement.endPattern": "^END$",
  "specNav.requirement.attributePattern": "^@(?<key>\\w+):\\s*(?<value>.+)$",
  "specNav.requirement.referencePattern": "(?<id>(?:REQ|SYS)_\\d{4})"
}
```

### Regex différentes selon le fichier

`specNav.requirement.fileOverrides` associe des regex à certains fichiers. Chaque règle a un motif `files` (glob) et ne redéfinit que les options voulues ; tout le reste vient des paramètres globaux. Un motif sans `/` est comparé au seul nom du fichier ; sinon au chemin relatif à l'espace de travail (ou au chemin complet pour un fichier ajouté hors de l'espace de travail). Si plusieurs règles correspondent, elles s'appliquent dans l'ordre et la dernière l'emporte.

```jsonc
"specNav.requirement.fileOverrides": [
  {
    "name": "Client X",
    "files": "specs/clientX/**",
    "startPattern": "^(?<id>REQ_\\d{4})\\s+-\\s+(?<title>.+)$",
    "endPattern": "^END$",
    "attributePattern": "^@(?<key>\\w+):\\s*(?<value>.+)$"
  },
  { "files": ["SRS_*.docx", "SRS_*.pdf"], "endPattern": "^\\s*\\[Fin\\]\\s*$" }
]
```

Options redéfinissables : `startPattern`, `endPattern`, `attributePattern`, `attributesStartPattern`, `referencePattern`, `regexFlags`, `trailingAttributes`, `allowImplicitEnd`, `titleOnNextLine`, `ignoreLinePatterns`. Les références entre documents fonctionnent quel que soit le format de chacun. L'infobulle d'un document dans l'arbre indique les règles appliquées (mention « regex dédiées »), et une regex invalide dans une règle est signalée avec le nom de la règle.

Autres options utiles :

- `references.matchKnownIds` : tout identifiant d'exigence **connu** cité dans un texte est une référence, même s'il ne respecte pas `referencePattern`.
- `references.unresolvedRequireKnownPrefix` : une référence introuvable n'est signalée que si sa famille existe (`SRS-NAV-099` oui, `AES-256` ou `ISO-9001` non).
- `references.preferLatestVersion` : si `SRS_v1.docx` et `SRS_v2.docx` sont indexés, les références pointent vers la v2.
- `requirement.allowImplicitEnd` : un `[ReqEnd]` oublié est toléré (avertissement) au lieu d'absorber l'exigence suivante.
- `extraction.ignoreHeadersFooters` (**activé par défaut**) : retire les en-têtes et pieds de page des PDF, pour qu'ils ne s'insèrent pas au milieu d'une exigence coupée par un saut de page. Une ligne est retirée si elle se trouve dans le haut ou le bas de la page (15 %) et revient **à la même hauteur** sur au moins un quart des pages (chiffres ignorés : numéros de page, dates) ; les numéros de page seuls sont toujours retirés. La position réelle sur la page est utilisée : l'ordre du texte dans le PDF, les en-têtes de plusieurs lignes et les pieds de page différents sur les pages paires / impaires ne posent pas de problème. Un texte qui apparaît aussi dans le corps d'une page n'est jamais retiré, ni les marqueurs d'exigence. Les en-têtes / pieds de page Word, stockés à part, ne sont jamais lus.
- `extraction.headerMarginMm` / `extraction.footerMarginMm` : si un en-tête résiste à la détection (texte différent à chaque page, par exemple le titre du chapitre), indiquez la hauteur de la zone en mm : tout ce qui s'y trouve est ignoré. Réglable aussi par fichier dans `fileOverrides` (avec `ignoreHeadersFooters`).
- `extraction.ignorePages` : **pages à ignorer** (page de garde, sommaire, annexes) : `1`, `1-3, -1` (trois premières et dernière), `-2--1` (deux dernières), `40-` (de la 40e à la fin) ; un nombre négatif compte depuis la fin. Le plus souvent défini **par document** dans `fileOverrides` :
  ```json
  "specNav.requirement.fileOverrides": [{ "files": "SYS_*.docx", "ignorePages": "1-2, -1" }]
  ```
  PDF : pages réelles. Word : pagination enregistrée par Word au dernier enregistrement du document ; à défaut (document produit par un outil), sauts de page explicites. Texte : pages séparées par un saut de page. Le journal (*Spec : Afficher le journal*) indique les pages retirées.
- `files.include` / `files.exclude` : quels fichiers indexer (défaut `**/*.{docx,docm,pdf}`).

## Utilisation

### Vue « Spécifications » (barre d'activité)
Documents → exigences → attributs, **Références** (→) et **Citée par** (←). Un clic ouvre le **texte extrait** du document sur l'exigence. Les documents hors espace de travail s'ajoutent avec `+`.

### Texte extrait (document virtuel en lecture seule)
Le texte est **coloré selon le rôle** de chaque partie : identifiant, version et titre de l'en-tête ; marqueurs (`[`, `/`, `( )`, `[ReqEnd]`) atténués ; clés et valeurs d'attributs ; libellé et texte des notes ; références soulignées — bleu si à jour, jaune ondulé si elles citent une ancienne version, rouge pointillé si introuvables ; texte hors exigence estompé. Le texte de l'exigence garde la couleur normale. Couleurs adaptées aux thèmes clair, sombre et contrasté, personnalisables :

```jsonc
"workbench.colorCustomizations": {
  "specNav.id": "#00B4FF",
  "specNav.attributeKey": "#569CD6",
  "specNav.note": "#B0B0B0"
}
```

Couleurs disponibles : `specNav.id`, `version`, `title`, `marker`, `attributeKey`, `attributeValue`, `noteLabel`, `note`, `reference`, `referenceStale`, `referenceUnresolved`, `requirementBorder`. Désactivable avec `specNav.display.highlight`. Une barre verticale borde les lignes de chaque exigence ; l'espace entre cette barre et le texte se règle avec `specNav.display.barSpacing` (6 px par défaut).

- **Survol** d'un identifiant : titre, texte, attributs, liens ;
- **F12 / Ctrl+clic** : aller à la définition (aperçu avec `Alt+F12`) ;
- **Maj+F12** : toutes les exigences qui citent cet identifiant ;
- **Plan** (Outline), fil d'Ariane, `Ctrl+Maj+O` ; **`Ctrl+T`** : recherche dans toutes les spécifications ;
- **CodeLens** au-dessus de chaque exigence : références, citations, graphe ;
- **Problèmes** : `[ReqEnd]` manquant, doublons, références introuvables.

Le survol et F12 fonctionnent aussi dans le code source et le Markdown (`navigation.enableInAllFiles`) : pratique pour la traçabilité code → exigences.

### Filtrer par attributs
Bouton **⛃ Filtrer** de la vue *Spécifications* (ou commande **Spec : Filtrer par attributs…**) : un assistant liste les attributs présents dans vos documents avec leurs valeurs et le nombre d'exigences ; cochez une ou plusieurs valeurs, ou saisissez une expression. Le filtre s'applique à l'**arbre** (documents « 3/7 exigences »), au **graphe** (bouton *Filtrer…* et puce ✕ dans la barre d'outils), à **Aller à une exigence** et pré-remplit le champ de filtre du **rapport de comparaison**. Il est mémorisé par espace de travail.

| Expression | Signification |
|---|---|
| `Statut = Validé` | égal (casse et accents ignorés) |
| `Statut = Validé \| En revue` | l'une des valeurs |
| `Priorité != Basse` | différent (vrai si l'attribut est absent) |
| `Description ~ capteur` / `!~` | contient / ne contient pas |
| `Version >= 2` | comparaison numérique ou de version (`>`, `>=`, `<`, `<=`) |
| `Justification` / `!Justification` | attribut présent / absent |
| `Statut = Validé; Priorité = Haute` | toutes les conditions (`;` ou `&&`) |
| `Statut = NC \|\| Priorité = Haute; Lot = 1` | l'un des groupes (`\|\|` = ou entre groupes ; `;` est prioritaire : « NC » ou « Haute et lot 1 ») |

Champs utilisables en plus des attributs : `id`, `version`, `titre`, `texte`, `note`, `document`. Dans le rapport de comparaison, une exigence est retenue si son ancienne **ou** sa nouvelle version satisfait le filtre ; les exports `.diff` et CSV en tiennent compte.

### Comparer deux versions
- Explorateur : sélectionner deux fichiers → **Comparer les spécifications sélectionnées**, ou clic droit → **Comparer avec…** ;
- ou commande **Spec : Comparer deux versions d'une spécification…**.

La version la plus ancienne est déduite du nom (`v1` < `v2`), sinon de la date ; bouton **Inverser** au besoin.
Le rapport affiche un sommaire, des filtres par statut, les vues **unifiée** et **côte à côte**, le surlignage **mot à mot**, et permet d'exporter un **`.diff`** (format git), un **CSV** (Excel), ou d'ouvrir l'**éditeur de diff natif** de VS Code.
Le mode `diff.granularity = sentence` (défaut) compare phrase par phrase : les retours à la ligne différents d'un PDF à l'autre ne créent pas de faux changements.

### Graphe de traçabilité
**Spec : Afficher le graphe de traçabilité** (ou CodeLens « Graphe », clic droit → *Afficher dans le graphe*).
- vue **Exigences** (couleur = document) ou **Documents** (liens agrégés avec leur nombre) ;
- clic : détail de l'exigence et de ses liens ; double-clic : ouvrir dans le document ;
- **Voisinage** : n'afficher que les exigences à N niveaux de la sélection, dans un sens ou les deux ;
- filtres par document, références introuvables (pointillés), nœuds isolés ; export **SVG / PNG**.

## Mode traçabilité (vue « Traçabilité » de la barre d'activité)

Couverture des exigences niveau par niveau, de la spécification de plus haut niveau jusqu'aux tests. Chaque niveau peut contenir plusieurs documents.

### Configuration : `.specnav/traceability.json`
Commande **Traçabilité : Créer la configuration** : génère le fichier à partir de l'espace de travail (niveaux ordonnés d'après les références entre documents, matrices, fichiers Robot Framework, résultats, rapports et exports Squash trouvés). Complétion et validation dans l'éditeur (schéma JSON fourni). Emplacement réglable : `specNav.traceability.configFile`.

```jsonc
{
  "levels": [
    { "name": "Système",    "documents": ["SYS_*.docx"], "applicabilityAttribute": "Applicabilité" },
    { "name": "Logiciel",   "documents": [{ "files": "SRS_Navigation*.docx", "alias": "Navigation" },
                                          { "files": "SRS_IHM*.docx", "alias": "IHM" }] },
    { "name": "Conception", "documents": ["SDD_*.pdf"] }
  ],
  "matrices": [
    { "file": "matrices/Matrice_SRS_vs_SYS.xlsx" },                              // colonne « exigences enfants » présente
    { "file": "matrices/Matrice_IHM_vs_SYS.xlsx", "child": "SRS_IHM*.docx" },
    { "file": "matrices/Matrice_SDD_vs_SRS.pdf", "parent": "SRS_*.docx", "child": "SDD_*.pdf" }  // lien défini à la main
  ],
  "tests": {
    "robot": ["tests/**/*.robot"], "robotResults": ["resultats/**/output.xml"],
    "reports": [{ "files": "rapports/**/*.pdf" }],
    "tables": [{ "files": "squash/test-case-export-*.xls", "requirements": "squash/requirement-export-*.xls" }],
    "campaigns": [{ "files": "squash/EXPORT_CPG_*.csv" }],
    "squash": { "url": "https://squash.exemple.fr/squash", "projectName": "Navigation" }
  }
}
```

- **Chemins** : relatifs au dossier de l'espace de travail (`tests/**/*.robot` ; sans dossier, `*.robot` = n'importe où), ou absolus, y compris hors de l'espace de travail (`C:/tests/**/*.robot`). Dans le JSON, un chemin Windows s'écrit avec des `\\` doublés (`"C:\\tests\\**\\*.robot"`) ou avec des `/`.
- **Niveaux** : du plus haut au plus bas ; seule la version la plus récente de chaque document est prise (`allVersions: true` pour toutes).
- **Périmètre (`filter`)** : seules les exigences qui répondent au filtre sont prises en compte ; les autres sont ignorées, sans couverture, sans incohérence et sans être comptées (le tableau indique « n hors périmètre »). Par défaut à la racine, par niveau, ou par document (le plus précis l'emporte ; `""` = toutes). Les comparaisons `<`, `<=`, `>`, `>=` comprennent les numéros de version (`V2`, `2.0.1`, `Version 2.5` ; `3` = `3.0`) :
  ```json
  { "filter": "Product Version < 3",
    "levels": [{ "name": "Système", "documents": ["SYS_*.pdf", { "files": "SYS_Old*.pdf", "filter": "" }] }] }
  ```
  À la différence d'`applicability`, qui garde les exigences en « Non applicable ».
- **Applicabilité, entre chaque document parent et chaque document enfant** : une exigence n'a à être couverte que par les documents enfants auxquels elle s'applique. Elle est déterminée par :
  - la **matrice de compliance** : statut `N/A` ou `TR` (transférée) → non applicable aux documents enfants de cette matrice (couverture « Non applicable ») ; une exigence **N/A ou TR** sans autre statut déclaré n'attend aucune exigence enfant : non applicable aussi aux documents enfants sans matrice. Un statut suivi d'un commentaire est reconnu (`N/A (hors périmètre)`, `N/A - voir SRS`, `NA*`, `N / A`) ; une ligne dont la colonne **exigence enfant** ne cite que des exigences de certains documents → non applicable aux autres documents de la matrice ; tout autre statut → applicable ;
  - un **attribut de l'exigence parent** (`applicabilityAttribute`, ex. `Applicabilité : Navigation, IHM`) : `Oui` / `Non`, ou la liste des documents enfants concernés (nom, famille ou `alias` du document) ;
  - un filtre (`applicability`, syntaxe du filtre par attributs) qui **sélectionne les exigences applicables** : `"applicability": "Allocation ~ BACK"` → seules les exigences dont l'attribut Allocation contient BACK sont applicables, les autres non. Il se déclare par défaut (racine), par niveau, ou **par document** (le plus précis l'emporte ; `""` = toutes applicables) :
    ```json
    { "name": "Système", "applicability": "Allocation ~ BACK",
      "documents": ["SYS_Nav*.pdf", { "files": "SYS_Ihm*.pdf", "applicability": "Allocation ~ FRONT" }] }
    ```
    Le filtre **par défaut** ne s'applique pas aux documents enfants reliés par une matrice (la matrice décide, N/A pour exclure) ; un filtre de niveau ou de document s'applique partout.

  La matrice l'emporte sur l'attribut ; un désaccord entre les deux est signalé.
- **Sans matrice** entre un document et un document enfant, la compliance découle de la **traçabilité définie dans le document enfant** : une exigence citée (dans sa version courante) par une exigence enfant est conforme (C), affichée « traçabilité » dans la colonne des statuts de matrice. Citée seulement dans une version obsolète : simple lien (« Liée ») et avertissement. Dès qu'une matrice est déclarée pour ce couple de documents, c'est elle qui fait foi (`"complianceWithoutMatrix": false` pour revenir au simple lien).
- **Trace directe** : une exigence de bas niveau peut citer directement une exigence de haut niveau en sautant des niveaux. Le lien est affiché (exigences parents / enfants) et compte comme « Liée » ; il est aussi listé dans les incohérences, à titre d'information. Sans aucune information, une exigence est couverte dès qu'un document enfant la couvre. Avec plusieurs documents applicables, son statut est le plus défavorable d'entre eux.
- **Matrices de compliance** (`.xlsx`, `.xls`, `.csv`, `.pdf`) : colonnes **identifiant de l'exigence parent** et **statut de couverture** `C`, `PC`, `NC`, `N/A`, `TR` (ou Conforme, Partiellement conforme, Non conforme, Sans objet, Transféré…), détectées d'après les en-têtes et le contenu, ou imposées (`columns`). Le document couvrant est donné par une colonne **exigences enfants** si elle existe, sinon par `child`. Une colonne **version** (ou `SYS-001/2` dans la colonne parent) permet de détecter une couverture d'une version obsolète. **Toutes les autres colonnes** sont affichées et filtrables.
- **Tests** :
  - **Robot Framework** : exigences citées dans `[Documentation]` et `[Tags]` des cas de test (et `Force Tags` / `Test Tags`), verdicts lus dans `output.xml` (lu en flux : taille illimitée) ;
  - **export des cas de test Squash TM** (`tables`, *Exporter* dans l'espace Cas de test, `.xls` ou `.xlsx`) : exigences vérifiées lues dans l'onglet `LINK_REQ_TC`. Une exigence est reconnue par l'identifiant présent dans son nom (`/Projet/SRS/SRS-NAV-001 Routage`) ; sinon, indiquez l'export des exigences Squash (`requirements`, onglet `REQUIREMENT`) pour utiliser leur **référence**. Les exigences non reconnues sont signalées ;
  - **Squash TM** : API REST (commande **Traçabilité : Définir le jeton Squash TM**, jeton stocké dans le trousseau de VS Code ; ou `username` + mot de passe) ou **export Excel** (`tables`) ;
  - **exports d'exécution de campagne Squash TM** (`campaigns`, CSV *Exporter la campagne* simple / standard / complet, ou export personnalisé) : verdict de la **dernière exécution** de chaque cas de test (date d'exécution, toutes itérations et tous fichiers confondus ; un cas replanifié mais pas réexécuté garde son résultat précédent), rattaché aux tests par référence `TC_REF`, sinon par nom. Statuts Squash en anglais ou en français, fichiers UTF-8 ou Windows-1252 ;
  - **rapports PDF** : identifiant du test et verdict sur une même ligne (PASS/FAIL, OK/KO, Réussi/Échec, Bloqué, Non exécuté ; regex réglables `testPattern` / `verdictPattern`).

### Vues
- **Couverture** : niveaux → documents (taux de couverture) → exigences avec leur statut, puis toute la chaîne en dessous (exigences enfants, statut de la matrice, tests et verdicts). Quand le niveau suivant compte plusieurs documents, une branche par document indique l'applicabilité (et d'où elle vient) et le statut. Les tests se parcourent aussi par source.
- **Déclarée sans lien** (⚠) : exigence déclarée C ou PC dans la matrice alors qu'aucune exigence enfant ne la cite, qu'aucune exigence plus bas ne la trace directement et qu'aucun test ne la vérifie ; la couverture n'est pas comptée comme conforme.
- **Statuts des tests** : réussi, **réussi sur une version obsolète** (⚠ : le test cite une version antérieure de l'exigence, à revoir), échec, bloqué, non exécuté, non testée ; pour une exigence, le plus défavorable de ses tests.
- **Incohérences** (regroupées par type, puis par document, matrice ou source de test) : exigences non couvertes, absentes de la matrice, couvertes par une version obsolète (matrice, référence ou test), déclarées N/A, TR ou NC dans une matrice alors qu'une exigence enfant est liée (citation ou colonne enfant de la matrice), C / PC sans lien, applicabilité contradictoire, identifiants de matrice ou de test introuvables, doublons, statuts illisibles, tests en échec / bloqués / non exécutés, exigences non testées.
- **Tableau de couverture** (icône tableau) : chaîne des niveaux avec barres de répartition (zone redimensionnable par le séparateur, repliable avec « Documents »), puis tableau du document choisi (statuts, colonnes des matrices, enfants, tests, incohérences). Filtres par statut, recherche, **filtre par expression** (`Lot = Lot 1; Couverture ~ NC; Non applicable à ~ IHM` : attributs, colonnes des matrices, `Couverture`, `Statut matrice`, `Parent`, `Test`, `Applicable`, `Applicable à`, `Non applicable à`, `Niveau`, `Incohérences`), colonne **Par document** (statut et applicabilité pour chaque document enfant), colonne **Exigences parents** pour les niveaux inférieurs, clic sur une cellule pour ajouter une condition, **filtre par type d'incohérence** (liste déroulante : avec / sans incohérence, ou un type précis), export CSV. Clic sur une exigence, une ligne de matrice ou un test : ouverture à l'endroit concerné.

Les fichiers sont surveillés : la couverture est recalculée à chaque modification. Les matrices et rapports PDF ne sont pas indexés comme spécifications.

## Limites connues
- PDF scannés (images) : pas d'OCR.
- PDF multi-colonnes : l'ordre de lecture dépend du PDF ; essayer `extraction.pdfEngine = pdftotext`.
- La numérotation automatique Word (listes, titres) n'est pas extraite ; les en-têtes / pieds de page Word sont ignorés.
- `.doc`, `.odt`, `.rtf` nécessitent LibreOffice (`extraction.libreOfficePath`).
- Une exigence entièrement contenue dans une seule ligne de tableau multi-colonnes n'est pas découpée.
- Matrices : les matrices PDF doivent avoir une ligne d'en-tête de colonnes.

## Développement

```
src/core/       parseur, modèle de traçabilité, diff — sans dépendance à VS Code
src/extract/    lecture .docx (ZIP + XML), PDF (PDF.js / pdftotext), LibreOffice
src/            extension : index, arbre, fournisseurs de langage, commandes
src/trace/      mode traçabilité : tableaux (xlsx/xls/csv/pdf), matrices, tests (Robot, rapports, Squash), moteur, vues
src/ui/         panneaux webview (graphe, diff) ; media/ : leur code et styles
vendor/pdfjs/   PDF.js (Apache-2.0)
test/           tests (VS Code simulé) et générateur des exemples
```

- `npm test` : 85 tests (parseur, extraction Word/PDF, traçabilité, diff, matrices, tests, couverture, extension simulée).
- `npm run sync` : recopie `src/configSchema.js` dans `package.json` après modification des paramètres.
- `npm run package` : construit le `.vsix` sans outil externe (ou `npx @vscode/vsce package`).

### Intégration continue (`.github/workflows/ci.yml`)
- À chaque push / pull request : tests sur Linux et Windows (Node 22), vérification de la synchronisation de `package.json` et de la syntaxe, puis construction du `.vsix` (téléchargeable dans les artefacts du run).
- Sur un tag `X.Y.Z` ou `vX.Y.Z` (égal à la version de `package.json`) : création d'une release GitHub avec le `.vsix` attaché.
  ```
  git tag v1.0.0 && git push origin v1.0.0
  ```
