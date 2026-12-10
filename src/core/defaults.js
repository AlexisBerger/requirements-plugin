// @ts-check
'use strict';

/**
 * Valeurs par défaut des options de parsing / diff.
 * Elles sont dupliquées dans package.json (contributes.configuration) :
 * test/defaults.test.js vérifie que les deux restent synchronisées.
 */
const DEFAULT_OPTIONS = {
  // ---- Délimitation des exigences -------------------------------------
  /**
   * Ligne d'en-tête « [<id>/<version>] (<titre>) » : groupes nommés `id`, `version` et `title`.
   * La version est obligatoire et le titre, entre parenthèses, est le seul contenu autorisé après le crochet :
   * un texte comme « [Texte-test]. » n'est donc pas pris pour un en-tête. Les parenthèses du titre sont retirées.
   */
  startPattern: '^\\s*\\[(?<id>[A-Za-z][\\w.\\-]*)\\s*/\\s*(?<version>[^\\]\\s/]+)\\]\\s*(?<title>\\(.*\\))?\\s*$',
  /** Ligne de fin d'exigence. */
  endPattern: '^\\s*\\[ReqEnd\\]\\s*$',
  /** Marqueur optionnel séparant le texte des attributs (ex. « Attributs : »). */
  attributesStartPattern: '^\\s*(?:Attributs?|Attributes)\\s*:?\\s*$',
  /**
   * Première ligne d'un attribut « <clé>: <texte> » : groupes nommés `key` (1 à 4 mots) et `value`.
   * Les lignes suivantes qui ne sont pas un nouvel attribut prolongent la valeur (texte sur plusieurs lignes).
   * « | » et la tabulation sont aussi acceptés (tableaux Word à 2 colonnes).
   */
  attributePattern: "^\\s*(?<key>[A-Za-zÀ-ÿ][\\wÀ-ÿ'’.\\/\\-()&#+]*(?: [\\wÀ-ÿ'’.\\/\\-()&#+]+){0,3})\\s*(?::|\\||\\t)(?!//)\\s*(?<value>.*?)\\s*$",
  /** Note « Note : <texte> » (texte sur une ou plusieurs lignes), distincte des attributs : groupe nommé `text`. Vide = désactivé. */
  notePattern: '^\\s*(?:[Nn]otes?|NOTES?)\\s*:\\s*(?<text>.*?)\\s*$',
  /** Si non vide, seules ces clés (insensible à la casse) ouvrent un attribut : évite qu'une phrase « … : … » du texte soit prise pour un attribut. */
  attributeKeys: [],
  /** Identifiants cités dans le contenu (références) : groupe nommé `id`, et `version` optionnel (« SYS-001/2 » cite la version 2). */
  referencePattern: '\\b(?<id>[A-Z][A-Z0-9]*(?:[-_.][A-Z0-9]+)*[-_.]\\d+)(?:/(?<version>[0-9A-Za-z]+(?:\\.[0-9A-Za-z]+)*))?(?![\\w/])',
  /** Drapeaux appliqués à toutes les regex ci-dessus (ex. « i », « u »). */
  regexFlags: '',
  /** Sans marqueur, les dernières lignes « clé: valeur » d'une exigence sont des attributs. */
  trailingAttributes: true,
  /** Un nouvel en-tête ferme l'exigence courante si [ReqEnd] a été oublié (avec avertissement). */
  allowImplicitEnd: true,
  /** Si l'en-tête n'a pas de titre, la première ligne non vide devient le titre. */
  titleOnNextLine: true,
  /** Détecte aussi tout identifiant d'exigence connu cité dans le texte, même hors referencePattern. */
  matchKnownIds: true,
  /** Une référence introuvable n'est signalée que si son préfixe (ex. « SRS-NAV ») existe déjà : évite les faux positifs (« AES-256 », « ISO-9001 »). */
  unresolvedRequireKnownPrefix: true,
  /** Si un identifiant est défini dans plusieurs versions d'un même document (SRS_v1, SRS_v2), les références pointent vers la plus récente. */
  preferLatestVersion: true,
  /** Avertit quand une référence cite une version (« SYS-001/1 ») différente de la version courante de l'exigence. */
  checkReferenceVersions: true,
  /**
   * Regex propres à certains fichiers : [{ files: "SRS_*.docx", startPattern: "…", … }].
   * Les règles qui correspondent au fichier s'appliquent dans l'ordre par-dessus les options globales.
   */
  fileOverrides: [],
  /** PDF : détection automatique des en-têtes / pieds de page (lignes répétées à la même hauteur). */
  ignoreHeadersFooters: true,
  /** PDF : zones fixes ignorées, en mm depuis le haut / le bas de la page (0 = aucune). */
  ignorePages: '',
  headerMarginMm: 0,
  footerMarginMm: 0,
  /** Lignes ignorées (en-têtes / pieds de page PDF, numéros de page…). */
  ignoreLinePatterns: [
    '^\\s*(?:Page|p\\.)\\s*\\d+(?:\\s*(?:/|sur|of|de)\\s*\\d+)?\\s*$',
    '^\\s*-?\\s*\\d+\\s*(?:/\\s*\\d+)?\\s*-?\\s*$'
  ],

  // ---- Comparaison ------------------------------------------------------
  /** « sentence » : le texte est re-segmenté en phrases (robuste aux retours à la ligne PDF) ; « line » : lignes brutes. */
  diffGranularity: 'sentence',
  diffIgnoreCase: false,
  diffIgnoreWhitespace: true,
  diffContextLines: 3
};

module.exports = { DEFAULT_OPTIONS };

/**
 * Anciennes valeurs par défaut : un paramètre resté à l'une d'elles (écrit par la commande « écrire les regex
 * par défaut » d'une version précédente) est remplacé par la valeur par défaut actuelle.
 * @type {Record<string, string[]>}
 */
const LEGACY_DEFAULTS = {
  // < 1.14 : parenthèses, « & », « # », « + » refusés dans la clé (« Product Option(s) »)
  attributePattern: ["^\\s*(?<key>[A-Za-zÀ-ÿ][\\wÀ-ÿ'’.\\/\\-]*(?: [\\wÀ-ÿ'’.\\/\\-]+){0,3})\\s*(?::|\\||\\t)(?!//)\\s*(?<value>.*?)\\s*$"]
};

module.exports.LEGACY_DEFAULTS = LEGACY_DEFAULTS;
