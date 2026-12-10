// @ts-check
'use strict';

const { DEFAULT_OPTIONS: D } = require('./core/defaults');

/**
 * Schéma des paramètres `specNav.*`.
 * `option` : nom de l'option correspondante pour le parseur / le diff (src/core).
 * Ce tableau est la source de vérité : `node scripts/sync-package.js` recopie la section
 * contributes.configuration de package.json à partir de lui.
 */
const SETTINGS = [
  // --- Délimitation des exigences
  { key: 'requirement.startPattern', option: 'startPattern', type: 'string', default: D.startPattern, order: 1,
    md: 'Regex de la **ligne d\'en-tête** d\'une exigence. Groupes nommés `id` (obligatoire), `version` et `title` (optionnels) — sans groupes nommés : groupe 1 = id, groupe 2 = titre. Des parenthèses entourant tout le titre sont retirées.\n\nDéfaut : `[REQ-001/2] (Titre)` — version obligatoire, titre entre parenthèses, rien d\'autre sur la ligne (un texte comme `[Texte-test].` n\'est pas un en-tête).\n\n**Dans `settings.json`, chaque `\\` doit être doublé** (`\\\\s`, `\\\\[`…) ; la commande *Spec : Écrire les regex par défaut dans les paramètres* le fait pour vous.' },
  { key: 'requirement.endPattern', option: 'endPattern', type: 'string', default: D.endPattern, order: 2,
    md: 'Regex de la **ligne de fin** d\'une exigence (défaut : `[ReqEnd]`).' },
  { key: 'requirement.attributePattern', option: 'attributePattern', type: 'string', default: D.attributePattern, order: 3,
    md: 'Regex de la **première ligne d\'un attribut** `<clé>: <texte>` (groupes nommés `key` et `value`). Les lignes suivantes qui ne sont pas un nouvel attribut prolongent la valeur : le texte d\'un attribut peut s\'étendre sur **plusieurs lignes**, et peut aussi commencer à la ligne suivante (`Description:` seul). Par défaut : clé de 1 à 4 mots, séparateur `:` (ou `|` / tabulation pour les tableaux Word à 2 colonnes).' },
  { key: 'requirement.notePattern', option: 'notePattern', type: 'string', default: D.notePattern, order: 3.2,
    md: 'Regex de la première ligne d\'une **note** `Note : <texte>` (groupe nommé `text`). Le texte peut s\'étendre sur plusieurs lignes, jusqu\'à la note ou l\'attribut suivant. Les notes sont distinctes des attributs. Vide = pas de notes.' },
  { key: 'requirement.attributeKeys', option: 'attributeKeys', type: 'array', items: { type: 'string' }, default: D.attributeKeys, order: 3.5,
    md: 'Liste des **clés d\'attribut** autorisées (ex. `["Priorité", "Statut", "Description"]`, casse ignorée). Si elle est renseignée, seules ces clés ouvrent un attribut : une phrase du texte contenant `:` n\'est jamais prise pour un attribut. Vide = toute clé reconnue par `attributePattern`.' },
  { key: 'requirement.attributesStartPattern', option: 'attributesStartPattern', type: 'string', default: D.attributesStartPattern, order: 4,
    md: 'Regex optionnelle d\'un **marqueur** séparant le texte des attributs (ex. `Attributs :`). Laisser vide pour la désactiver.' },
  { key: 'requirement.trailingAttributes', option: 'trailingAttributes', type: 'boolean', default: D.trailingAttributes, order: 5,
    md: 'Sans marqueur, considérer les **dernières lignes** de l\'exigence qui correspondent à `attributePattern` comme ses attributs.' },
  { key: 'requirement.referencePattern', option: 'referencePattern', type: 'string', default: D.referencePattern, order: 6,
    md: 'Regex des **identifiants cités** dans une exigence (références vers d\'autres exigences). Groupe nommé `id` (ou la correspondance entière) et `version` optionnel : `SYS-001/2` cite la version 2 de `SYS-001`.' },
  { key: 'requirement.regexFlags', option: 'regexFlags', type: 'string', default: D.regexFlags, order: 7,
    md: 'Drapeaux appliqués à toutes les regex ci-dessus, ex. `i` (insensible à la casse) ou `u` (Unicode).' },
  { key: 'requirement.allowImplicitEnd', option: 'allowImplicitEnd', type: 'boolean', default: D.allowImplicitEnd, order: 8,
    md: 'Si le marqueur de fin manque, un nouvel en-tête ferme l\'exigence en cours (un avertissement est émis). Sinon l\'en-tête est traité comme du texte.' },
  { key: 'requirement.titleOnNextLine', option: 'titleOnNextLine', type: 'boolean', default: D.titleOnNextLine, order: 9,
    md: 'Si l\'en-tête ne contient pas de titre, utiliser la première ligne non vide qui suit.' },
  { key: 'requirement.fileOverrides', option: 'fileOverrides', type: 'array', default: D.fileOverrides, order: 9.5,
    items: {
      type: 'object',
      required: ['files'],
      properties: {
        name: { type: 'string', description: 'Nom de la règle (affiché dans les messages).' },
        files: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'Motif(s) glob des fichiers concernés, relatifs à l\'espace de travail (ex. « specs/client/**/*.pdf »). Sans « / », comparé au seul nom du fichier (ex. « SRS_*.docx »).' },
        startPattern: { type: 'string', description: 'Regex d\'en-tête (groupes id, version, title).' },
        endPattern: { type: 'string', description: 'Regex de fin d\'exigence.' },
        attributePattern: { type: 'string', description: 'Regex d\'attribut (groupes key, value).' },
        attributesStartPattern: { type: 'string', description: 'Regex du marqueur précédant les attributs (vide = aucun).' },
        referencePattern: { type: 'string', description: 'Regex des références (groupes id, version).' },
        regexFlags: { type: 'string', description: 'Drapeaux des regex (ex. « i »).' },
        notePattern: { type: 'string', description: 'Regex des notes (groupe text).' },
        ignorePages: { type: 'string', description: 'Pages à ignorer (ex. « 1-2, -1 » : deux premières et dernière ; -1 = dernière page).' },
        ignoreHeadersFooters: { type: 'boolean', description: 'Détection automatique des en-têtes / pieds de page (PDF).' },
        headerMarginMm: { type: 'number', minimum: 0, description: 'Zone d\'en-tête ignorée, en mm depuis le haut de la page (PDF).' },
        footerMarginMm: { type: 'number', minimum: 0, description: 'Zone de pied de page ignorée, en mm depuis le bas de la page (PDF).' },
        attributeKeys: { type: 'array', items: { type: 'string' }, description: 'Clés d\'attribut autorisées (vide = toutes).' },
        trailingAttributes: { type: 'boolean' },
        allowImplicitEnd: { type: 'boolean' },
        titleOnNextLine: { type: 'boolean' },
        ignoreLinePatterns: { type: 'array', items: { type: 'string' }, description: 'Remplace la liste globale des lignes ignorées.' }
      },
      additionalProperties: false
    },
    md: 'Regex **propres à certains fichiers**. Chaque règle a un motif `files` et redéfinit les options voulues ; les autres restent celles des paramètres globaux. Si plusieurs règles correspondent, elles s\'appliquent dans l\'ordre (la dernière l\'emporte).\n\n```json\n[{ "name": "Client X", "files": "specs/clientX/**", "startPattern": "^(?<id>REQ_\\\\d+)\\\\s+-\\\\s+(?<title>.+)$", "endPattern": "^END$" }]\n```' },
  { key: 'references.matchKnownIds', option: 'matchKnownIds', type: 'boolean', default: D.matchKnownIds, order: 10,
    md: 'Détecter aussi comme références tous les identifiants **connus** cités dans le texte, même s\'ils ne respectent pas `referencePattern`.' },
  { key: 'references.unresolvedRequireKnownPrefix', option: 'unresolvedRequireKnownPrefix', type: 'boolean', default: D.unresolvedRequireKnownPrefix, order: 11,
    md: 'Ne signaler une référence introuvable que si son préfixe existe déjà (ex. `SRS-NAV-099` si des `SRS-NAV-xxx` existent). Évite les faux positifs comme `AES-256` ou `ISO-9001`.' },
  { key: 'references.preferLatestVersion', option: 'preferLatestVersion', type: 'boolean', default: D.preferLatestVersion, order: 11.5,
    md: 'Si un identifiant est défini dans plusieurs **versions** d\'un même document (ex. `SRS_v1.docx` et `SRS_v2.docx`), les références pointent uniquement vers la plus récente (tri naturel des noms de fichier).' },
  { key: 'references.checkReferenceVersions', option: 'checkReferenceVersions', type: 'boolean', default: D.checkReferenceVersions, order: 11.7,
    md: 'Signaler les références qui citent une **version** d\'exigence différente de sa version courante (ex. `SYS-001/1` alors que `SYS-001` est en version 2) : lien suspect à revoir.' },
  { key: 'extraction.ignoreLinePatterns', option: 'ignoreLinePatterns', type: 'array', items: { type: 'string' }, default: D.ignoreLinePatterns, order: 12,
    md: 'Regex de lignes à ignorer dans le contenu des exigences (numéros de page, en-têtes / pieds de page répétés des PDF…).' },
  // --- Fichiers
  { key: 'files.include', type: 'string', default: '**/*.{docx,docm,pdf}', order: 20,
    md: 'Motif glob des spécifications indexées dans l\'espace de travail. Ajoutez `txt`, `md`, `doc`, `odt` ou `rtf` si besoin (les trois derniers via LibreOffice).' },
  { key: 'files.exclude', type: 'string', default: '**/{node_modules,.git,.vscode-test,out,dist}/**', order: 21,
    md: 'Motif glob des fichiers à exclure de l\'indexation.' },
  { key: 'files.indexOnStartup', type: 'boolean', default: true, order: 22,
    md: 'Indexer automatiquement les spécifications à l\'ouverture de l\'espace de travail.' },
  // --- Extraction
  { key: 'extraction.ignoreHeadersFooters', option: 'ignoreHeadersFooters', type: 'boolean', default: true, order: 29,
    md: 'Ignorer les **en-têtes et pieds de page** des PDF (détection automatique) : une ligne située dans le haut ou le bas de la page (15 %) et qui revient **à la même hauteur** sur au moins un quart des pages (chiffres ignorés : numéros de page, dates) est retirée, ainsi que les numéros de page seuls. L\'ordre du texte dans le PDF n\'a pas d\'importance. Si un en-tête résiste, fixez des marges avec `specNav.extraction.headerMarginMm` / `footerMarginMm`. Les en-têtes / pieds de page Word, stockés à part, ne sont jamais lus.' },
  { key: 'extraction.ignorePages', option: 'ignorePages', type: 'string', default: '', order: 28.9,
    md: '**Pages à ignorer** dans chaque document (page de garde, sommaire, annexes…) : numéros séparés par des virgules, plages, nombres négatifs comptés depuis la fin. Exemples : `1` (page de garde), `1-3, -1` (trois premières et dernière), `-2--1` (deux dernières), `40-` (de la 40e à la fin). PDF : pages réelles ; Word : pagination enregistrée par Word au dernier enregistrement, sinon sauts de page explicites. Généralement défini **par document** via `fileOverrides` (`"ignorePages": "1-2"`).' },
  { key: 'extraction.headerMarginMm', option: 'headerMarginMm', type: 'number', default: 0, minimum: 0, order: 29.1,
    md: 'Hauteur (en mm) de la **zone d\'en-tête** des PDF : tout le texte situé à moins de cette distance du **haut** de la page est ignoré, répété ou non. 0 = détection automatique seule. Exemple : `25`. Peut être défini par fichier via `fileOverrides`.' },
  { key: 'extraction.footerMarginMm', option: 'footerMarginMm', type: 'number', default: 0, minimum: 0, order: 29.2,
    md: 'Hauteur (en mm) de la **zone de pied de page** des PDF : tout le texte situé à moins de cette distance du **bas** de la page est ignoré. 0 = détection automatique seule. Peut être défini par fichier via `fileOverrides`.' },
  { key: 'extraction.pdfEngine', type: 'string', enum: ['auto', 'pdfjs', 'pdftotext'], default: 'auto', order: 30,
    enumDescriptions: ['PDF.js (embarqué), puis pdftotext en secours', 'PDF.js uniquement', 'pdftotext (poppler) uniquement'],
    md: 'Moteur d\'extraction du texte des PDF.' },
  { key: 'extraction.pdftotextPath', type: 'string', default: 'pdftotext', order: 31,
    md: 'Chemin de l\'exécutable `pdftotext` (poppler-utils / Xpdf).' },
  { key: 'extraction.libreOfficePath', type: 'string', default: '', order: 32,
    md: 'Chemin de LibreOffice (`soffice`) pour lire les formats `.doc`, `.odt`, `.rtf`. Vide = désactivé.' },
  // --- Comparaison
  { key: 'diff.granularity', option: 'diffGranularity', type: 'string', enum: ['sentence', 'line'], default: D.diffGranularity, order: 40,
    enumDescriptions: ['Texte re-segmenté en phrases : insensible aux retours à la ligne (recommandé pour les PDF)', 'Lignes / paragraphes tels qu\'extraits'],
    md: 'Unité de comparaison du texte des exigences.' },
  { key: 'diff.ignoreWhitespace', option: 'diffIgnoreWhitespace', type: 'boolean', default: D.diffIgnoreWhitespace, order: 41,
    md: 'Ignorer les différences d\'espaces.' },
  { key: 'diff.ignoreCase', option: 'diffIgnoreCase', type: 'boolean', default: D.diffIgnoreCase, order: 42,
    md: 'Ignorer les différences de casse.' },
  { key: 'diff.contextLines', option: 'diffContextLines', type: 'number', default: D.diffContextLines, order: 43,
    md: 'Lignes de contexte autour des modifications dans l\'export `.diff`.' },
  { key: 'diff.showUnchanged', type: 'boolean', default: false, order: 44,
    md: 'Afficher par défaut les exigences inchangées dans le rapport de comparaison.' },
  // --- Navigation / affichage
  { key: 'diagnostics.unresolvedReferences', type: 'string', enum: ['off', 'hint', 'information', 'warning', 'error'], default: 'warning', order: 50,
    md: 'Gravité des diagnostics pour les références vers des exigences introuvables.' },
  { key: 'diagnostics.staleReferences', type: 'string', enum: ['off', 'hint', 'information', 'warning', 'error'], default: 'warning', order: 50.5,
    md: 'Gravité des diagnostics pour les références vers une **ancienne version** d\'une exigence.' },
  { key: 'display.highlight', type: 'boolean', default: true, order: 50.8,
    md: 'Colorer le texte extrait selon le **rôle** de chaque partie de l\'exigence : identifiant, version, titre, marqueurs, clés et valeurs d\'attributs, notes, références (à jour, vers une ancienne version, introuvables). Couleurs personnalisables avec `workbench.colorCustomizations` (`specNav.id`, `specNav.version`, `specNav.title`, `specNav.attributeKey`, …).' },
  { key: 'display.barSpacing', type: 'number', default: 6, minimum: 0, order: 50.9,
    md: 'Espace (en pixels) entre la **barre verticale** qui borde les lignes d\'une exigence et le texte. 0 = texte collé à la barre.' },
  { key: 'traceability.configFile', type: 'string', default: '.specnav/traceability.json', order: 60,
    md: 'Fichier de configuration du **mode traçabilité** (niveaux de spécification, matrices de compliance, sources de tests), relatif au dossier de l\'espace de travail. Commande *Traçabilité : créer la configuration* pour le générer.' },
  { key: 'navigation.enableInAllFiles', type: 'boolean', default: true, order: 51,
    md: 'Activer survol et « Atteindre la définition » (F12) sur les identifiants d\'exigence dans **tous** les fichiers (code source, Markdown…), pour la traçabilité.' },
  { key: 'graph.showUnresolved', type: 'boolean', default: true, order: 52,
    md: 'Afficher dans le graphe les références introuvables (nœuds en pointillés).' }
];

module.exports = { SETTINGS };
