# 📜 Journal des Modifications (CHANGELOG)

Toutes les modifications majeures apportées au projet **Magic Clipper for Gemini Notebook** sont répertoriées dans ce fichier par ordre chronologique inversé.

---

## [v6.4.0] — 2026-12-18

### Added
- **Extraction Webmail Intelligente (`src/content/webmail_extractor.js`, `injection.js`, `serializer.js`, `orchestrator.js`, `background.js`)** :
  - Nouveau registre modulaire lazy-loadé (`window.nwcwebmail`, `window.ClipperWebmailExtractor`) injecté avant `serializer.js` pour les modes `pdf`, `pdf_rich`, `md` et `md_rich`, avec repli transparent vers `Readability.js` hors webmail ou en vue boîte de réception.
  - **Adaptateurs Vague 1 & 2** : prise en charge de **Gmail** (`mail.google.com`), **Outlook Web** (`outlook.cloud.microsoft`, `outlook.office.com`, `outlook.office365.com`, `outlook.live.com` — sélecteurs 100 % indépendants de la langue), **Roundcube** (skins Elastic & Larry multi-domaines dont `iframe#messagecontframe`) et **Zimbra Classic** (bêta, d'après `Zimbra/zm-web-client`).
  - **Extraction 100 % DOM pur (WYSIWYG)** : capture strictement les messages dépliés sans mutation du DOM live ni appel réseau webmail, avec notice sobre indiquant le nombre de messages précédents repliés le cas échéant.
  - **Déduplication conditionnelle à perte zéro des citations (3e voie)** : conserve intégralement les citations sur message unique ou contenu inédit (transferts, réponses inline), et remplace uniquement les doublons vérifiés dans les fils multi-messages dépliés par une mention WinAnsi-safe.
  - **Grounding e-mail & titre effectif (`resolvedTitle`)** : bloc `.clipper-meta` dédié (`Objet`, `De`, `À`, `Cc`, `Date de l'e-mail`, `Pièces jointes`, `Webmail`) et utilisation de l'objet réel de l'e-mail comme nom de source Gemini Notebook et nom de fichier téléchargé.
  - **Internationalisation (`_locales/*/messages.json`)** : ajout et validation de 9 nouvelles clés localisées WinAnsi-safe dans les 7 langues supportées (`en`, `fr`, `de`, `es`, `pt`, `vi`, `gcf`).

### Fixed
- **Newsletters & Tickets Helpdesk (tables HTML imbriquées)** : ajout de `_unwrapLayoutTables()` et `_stripInvisibleTextNodes()` dans `webmail_extractor.js` pour déplier les tables de mise en page sans altérer les vrais tableaux de données (`<th>`), et filtrage non-récursif des `<tr>`/`<th>`/`<td>` directs dans `flattenTable()` (`pdf_generator.js`, `md_generator.js`).
- **Destinataires Outlook Web** : suppression des glyphes PUA d'icônes de présence (`.fui-PresenceBadge`, `[\uE000-\uF8FF]`) et des points-virgules résiduels en fin de pastille dans `extractRecipientWell()`.
- **Encodage PDF WinAnsi (`pdf_generator.js`)** : ajout de `ClipperPDFGenerator._sanitizeForPdf()` pour normaliser ou écarter les emojis, glyphes PUA et caractères hors WinAnsi avant appel à `jsPDF` (empêche la corruption et l'espacement anormal de lignes entières sous `Helvetica`/`Courier`).

### Security
- **Images inline same-origin (`PDF+`) & préservation SEC-1** : sérialisation locale en mémoire via `<canvas>` pour les images embarquées same-origin déjà chargées dans les webmails, conservant `FETCH_IMAGE` strictement en `credentials: 'omit'` et sans affaiblir le filtrage anti-SSRF.
- **Cloisonnement & Confidentialité Webmail** : filtrage systématique des barres latérales, libellés privés, panneaux Chat, aperçus/suggestions IA, zones de rédaction `[contenteditable="true"], [role="textbox"]` et pixels de tracking (`cleardot.gif`, `1x1`, pixels CSS inline, images SVG `data:`).
- **Consolidation Sécurité, Robustesse & Accessibilité (`/code-audit` + `/swarm`)** :
  - **Anti-SSRF & Validation MIME (`detection.js`, `background.js`)** : couverture CGNAT `100.64.0.0/10`, `0.0.0.0/8`, `*.localhost`, point final DNS, IPv6 compressé/mappé (`::ffff:`, `::7f00:1`, `fc00::/7`, `fe80::/10`), liste blanche raster (exclusion SVG), plafond 20 Mo sur `FETCH_IMAGE` et suppression définitive du fallback `file://`.
  - **Assainissement DOM & IPC (`webmail_extractor.js`, `serializer.js`, `auth_personal.js`, `rpc_client.js`, `background.js`)** : purge `on*`/`javascript:`/`vbscript:`/`data:image/svg+xml` avant `importNode()`, validation stricte du payload IPC et de l'émetteur `onConnect`, suppression du fallback `storage.local` et du header interdit `User-Agent`, invalidation cache CSRF sur `400/401/403` ou redirection Google, vérification `x-goog-upload-status: final`, et suppression du fichier mort `auth_workspace.js`.
  - **Persistance MV3 & Verrouillage (`capture_store.js`, `injection.js`, `orchestrator.js`)** : `acquireCaptureLock()` / `releaseCaptureLock()` et `nwc_pending_selection` en `browser.storage.session` (TTL 240 s), reprise `QuotaExceededError`, et sentinelle `nwcorchestrator` avec pré-injection dans `INJECTION_PIPELINE`.
  - **Accessibilité WCAG 2.1 AA & i18n (`icons/icon.svg`, `popup.*`, `utils.js`, `_locales/`)** : icône `icon.svg` rendue strictement carrée (zéro `ICON_NOT_SQUARE`), conformité *Label in Name* sur tous les boutons de format dans les 7 locales, navigation clavier `Home`/`End`/`aria-disabled` sans piège de focus, `<button class="download-link">`, contrastes Light/Dark renforcés, substitution `$EXT$`/`$COUNT$` insensible à la casse en `gcf` (`utils.js`) et bornage `colspan`/fences/hard-breaks dans `pdf_generator.js` & `md_generator.js`.

---

## [v6.3.3] — 2026-10-26

### 🛡️ Résilience Permissions Gecko MV3 & Autorisation 1-Clic
- **Sécurisation & Résilience des Permissions Hôtes Gecko MV3 (`manifest.json`, `background.js`, `popup.html`, `popup.js`, `popup.css`, `_locales/`)** :
  - **Déclaration explicite des origines Google** : Ajout de `*://notebook.google.com/*` et `*://notebooklm.google.com/*` dans `host_permissions` aux côtés de `<all_urls>`.
  - **Détection proactive & Fallback domaine** : `GET_AUTH_STATUS` vérifie d'abord `browser.permissions.contains({ origins: ["*://notebook.google.com/*"] })` et renvoie `PERMISSION_MISSING` si l'utilisateur ou le profil Gecko a désactivé l'accès hôte. Recherche des cookies étendue avec fallback transparent sur `notebooklm.google.com`.
  - **Bandeau d'autorisation 1-clic** : Affichage d'un bandeau d'alerte contextuel accessible (`#permission-warning-banner`) dans la popup permettant de réaccorder les permissions nécessaires en 1 clic via `browser.permissions.request()` au premier tick synchrone de l'interaction utilisateur.
  - **Internationalisation complète** : Traduction des 5 nouvelles clés de notification et d'action dans les 7 langues supportées (`fr`, `en`, `de`, `es`, `pt`, `vi`, `gcf`).

---

## [v6.3.2] — 2026-10-26

### 🛡️ Audit Complet (`/code-audit`) — Sécurité, Robustesse, Accessibilité WCAG AA & Finitions
- **Sécurité IPC & Anti-SSRF (`background.js`, `detection.js`, `rpc_client.js`, `popup.js`)** :
  - Ajout de `DETECT_FILE_TYPE` et `DETECT_MIME` à `POPUP_ONLY_ACTIONS`, avec `credentials: 'omit'` et filtrage anti-SSRF étendu (`127.0.0.0/8`, `0.0.0.0`, `[::]`, IPv6 `fe80::/10`, `fc00::/7`, `::ffff:0:0/96`) y compris après redirection HTTP dans `FETCH_IMAGE`.
  - Validation stricte de `x-goog-upload-url` (`https://notebook.google.com/`) et du préfixe `data:application/pdf` dans `rpc_client.js`.
  - Filtrage `if (sender && sender.tab) return;` dans la popup et validation d'origine sur `linkUrl`.
- **Moteur Markdown+ (`✨ MD+`) & Lecteur de Sources Gemini Notebook (`md_generator.js`)** :
  - En mode `✨ MD+` (`md_rich`), ajout d'une légende cliquable `*[🖼️ alt](url)*` sous chaque balise standard `![alt](url)` afin que le lecteur de sources de Gemini Notebook (qui filtre les balises `<img>`) affiche un lien bleu cliquable et indexe le texte alternatif de chaque illustration dans ses réponses.
- **Robustesse des Moteurs PDF & Mémoire (`serializer.js`, `pdf_generator.js`, `background.js`, `popup.js`)** :
  - Détection intrinsèque du format (`PNG`/`JPEG`/`WEBP`) et des dimensions d'images via `doc.getImageProperties()` dans `pdf_generator.js` pour préserver le ratio d'aspect exact, et filtrage de `validSlices` dans `generateFromImageSlices()` pour éviter toute page blanche finale.
  - Support du fallback lazy-load `data-src` et concurrence bornée par lots de 6 dans `_protectTaintedCanvas()` (`serializer.js`), plus libération immédiate de `slices.length = 0` dans `handlePdfImages()`.
  - Réinitialisation complète de l'état UI du mode sélection (`clearSelectionState`) après import réussi dans `popup.js`.
  - Qualification automatique des erreurs RPC vers `"errorApiChanged"` / `"API_CHANGED"` via `errorResponse` dans `background.js`.
- **Accessibilité WCAG 2.1 AA & Design UX (`popup.html`, `popup.css`, `_locales/*/messages.json`)** :
  - Préservation du focus clavier dans `renderSettingsModesList(focusedModeId)`, attributs `aria-expanded` / `aria-controls` / `aria-labelledby`, fermeture par `Escape`, anneaux `:focus-visible` internes adaptés aux conteneurs arrondis et contrastes Light Mode renforcés (`#137333`, `#bf360c`, `#1557b0`).
  - Zone `.settings-modes-list` scrollable avec en-tête fixe, retour à la ligne sur `.settings-mode-desc`, et harmonisation des libellés courts (`MD`, `Écran`/`Screen`/`Bild`/`Pantalla`/`Tela`/`Màn hình`/`Ékran`) et info-bulles (`btnPdfTitle`) dans les 7 langues.
- **Sémantique Documentaire & Anti-Faux Positifs (`README.md`, `submission_kit.md`, `AGENTS.md`)** :
  - Éradication intégrale des termes de « contournement » au profit de la « réduction des faux positifs d'ingestion » sur les images brutes, et documentation pédagogique de la politique de sécurité globale de Google.

---

## [v6.3.1] — 2026-10-25

### Added
- **Localisation Portugaise Complète (`pt`)** : prise en charge intégrale des 7 langues (`en`, `fr`, `de`, `es`, `pt`, `vi`, `gcf`).
- **Barre d'outils personnalisable (`⚙️`) & Nouveaux Modes** : affichage configurable de 2 à 4 modes parmi 8 (`pdf`, `pdf_rich`, `pdf_images`, `md`, `md_rich`, `url`, `screenshot`, `screenshot_full`), 14 icônes vectorielles SVG adaptatives Jour/Nuit et captures PNG pleine page natives.

---

## [v6.2.6] — 2026-10-24

### 🐛 Correctif Critique — Cohérence Domaine Scotty & Finalisation Upload
- **Restauration Domaine Scotty (`notebook.google.com`)** : Correction de l'URL d'initialisation resumable (`https://notebook.google.com/upload/_/`) ainsi que des headers `Origin` et `Referer` dans les étapes 2 et 3 d'`uploadBlob()`. Élimine le décalage de domaine avec l'étape 1 (`o4cbdc` sur `notebook.google.com`) et garantit l'envoi automatique du cookie host-only `OSID` par le moteur réseau de Firefox (`credentials: 'include'`).
- **Conformité Header Finalize (`upload, finalize`)** : Restauration du header `'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8'` sur l'étape 3 (conforme à l'implémentation de référence `notebooklm-py` et aux traces VCR `server_add_file.yaml`), tandis que le type MIME du fichier reste déclaré à l'étape 2 via `'x-goog-upload-header-content-type'`.
- **Contexte RPC `source-path` par Carnet** : Transmission dynamique de `source-path=/notebook/${notebookId}` sur les appels RPC rattachés à un carnet (`o4cbdc`, `izAoDd`).
- **Résolution MIME Déterministe & Capture PNG** : Ajout de `resolveUploadContentType(blob, filename)` avec table d'extensions de secours (`EXTENSION_MIME_FALLBACKS`), parcours exhaustif dans `extractFirstString()`, et ciblage explicite de `activeTab.windowId` avec typage `image/png` garanti dans `handleScreenshot()`.

---

## [v6.2.5] — 2026-10-24

### 🐛 Correctif Critique — Protocole Scotty & Ingestion Multimodale
- **Scotty MIME Header (Upload Initiation)** : Ajout systématique du header `'x-goog-upload-header-content-type': contentType` dans la requête d'initialisation de l'upload resumable (`x-goog-upload-command: start`). Corrige l'erreur d'ingestion asynchrone Google (`SourceStatus.ERROR = 3` / bandeau rouge avec `(i)`) sur les captures d'écran et les imports de fichiers binaires non-PDF.
- **Assainissement Content-Type (Upload Finalize)** : Suppression du header forcé `Content-Type: application/x-www-form-urlencoded;charset=utf-8` lors de l'upload binaire effectif (`upload, finalize`), remplacé par le MIME type réel du blob (`contentType`).
- **Template RPC `o4cbdc` (ADD_SOURCE_FILE)** : Modernisation de la structure des paramètres RPC vers le format imbriqué à 3 éléments unifié Google Gemini 3.5 (`[ [[filename]], notebookId, [2, null, null, [1, null, ..., [1]]] ]`), éliminant l'ancienne structure plate à 4 éléments.
- **Harmonisation Domaine Upload** : Ciblage direct du domaine d'upload canonique `https://notebooklm.google.com/upload/_/` pour l'initialisation resumable.
- **Performance & Capture Native C++** : Simplification du pipeline de capture d'écran dans `handleScreenshot` via la conversion native directe `fetch(dataUrl).then(r => r.blob())`, préservant nativement le MIME type `image/png` sans allocations mémoires superflues.

---

## [v6.2.4] — 2026-10-24

### 🛡️ Sécurité & Cloisonnement
- **SEC-1 (Émetteurs)** : Cloisonnement strict des messages du background script (`!sender.tab`). Les actions de gestion sensibles (`GET_ACCOUNTS`, `GET_NOTEBOOKS`, `CREATE_NOTEBOOK`, `START_CAPTURE`) sont désormais strictement inaccessibles depuis les content scripts des pages web tierces.
- **SEC-2 (SSRF)** : Protection avancée sur le proxy d'images `FETCH_IMAGE` avec blocage des hôtes locaux et adresses IP privées (`localhost`, `127.0.0.1`, `10.*`, `172.16-31.*`, `192.168.*`, `169.254.*`) et validation stricte du header `Content-Type: image/*`.
- **SEC-3 (Confinement RAM)** : Confinement des cookies maîtres Google et des jetons CSRF dans la mémoire vive volatile de l'extension (`browser.storage.session`). Élimination complète de la persistance de cookies sensibles sur le disque (`storage.local`).
- **SEC-4 & SEC-5 (Logs)** : Assainissement étendu des logs d'erreurs et masquage de l'ensemble des cookies de session Google et tokens d'authentification.

### ⚙️ Robustesse & Fiabilité
- **ROB-1 (IPC)** : Résolution systématique de la promesse `START_CAPTURE` via `sendResponse` dans toutes les branches d'exécution, éliminant tout blocage indéfini du canal de communication.
- **ROB-2 (Race Condition)** : Résolution déterministe de l'onglet actif (`targetTab`) dès l'initialisation du workflow, évitant toute bascule vers le mauvais onglet lors de changements rapides de focus.
- **ROB-3 (Réseau)** : Intégration de timeouts `AbortSignal.timeout` sur les appels RPC `batchexecute`, la détection de comptes et l'upload binaire resumable.
- **ROB-4 (Mémoire & Performance)** : Conversion directe Data URI ➔ Blob via l'API `fetch` native en C++, supprimant les ralentissements et pics mémoire de `atob()` sur les documents volumineux.
- **ROB-5 (Storage Quota)** : Protection défensive non-bloquante (`try/catch`) sur `saveCapture` et auto-reset de sécurité (TTL 3 min) sur le verrou de capture.

### ♿ Accessibilité (WCAG 2.1 AA) & Design UX
- **A11Y-1 (Clavier)** : Implémentation du pattern WAI-ARIA Roving Tabindex sur la liste des carnets (`#notebook-list`). Seul le carnet sélectionné porte `tabindex="0"`, permettant de traverser toute la liste en une seule tabulation `Tab`.
- **A11Y-2 & DES-1 (Contraste & Ergonomie)** : Refonte complète du bouton Fermer (`.close-btn`) en style secondaire neutre élégant, supprimant le rouge alerte destructif et garantissant des ratios de contraste certifiés WCAG AA (> 5.2:1 en mode clair, > 6.4:1 en mode sombre).
- **A11Y-3 (Focus)** : Ajout d'indicateurs de focus visibles et nets (`:focus-visible`) sur les éléments de carnets et le bouton Fermer.

---

## [v6.2.3] — 2026-07-31

### 🔴 Correctif Critique — Migration vers notebook.google.com
- **Migration Domaine Google** : Alignement de l'extension Web Clipper Firefox sur le nouveau domaine officiel de Google Gemini Notebook (`notebook.google.com`).
- **RPC & Authentification** : Mise à jour des endpoints RPC `batchexecute`, de l'upload resumable, de la lecture des cookies et du jeton CSRF vers `notebook.google.com` (avec fallback résilient sur `notebooklm.google.com`).

---

## [v6.2.2] — 2026-07-27

### 🐛 Correctifs
- **Authentification & RPC (ROB-2)** : Resolution du mismatch de clés de stockage CSRF entre `auth_personal.js` (`nblm_csrf_${authuserIndex}`) et `rpc_client.js` (`sendBatchExecute`/`uploadBlob`). Le token CSRF est désormais enregistré sous les deux clés (indexée et globale), résolvant définitivement l'erreur *"Impossible de récupérer vos carnets"*.

---

## [v6.2.1] — 2026-07-27

### 🏷️ Rebranding
- **Google Gemini Notebook** : Adoption officielle de la nouvelle dénomination produit (anciennement NotebookLM).
- **i18n & Métadonnées** : Mise à jour des libellés UI, descriptions et traductions dans les 6 langues (FR, EN, GCF, ES, DE, VI).
- **Indexabilité** : Maintien des mots-clés `(anciennement NotebookLM)` / `(formerly NotebookLM)` dans le README, le manifest et les formulaires AMO pour préserver le référencement.

---

## [v6.2.0] — 2026-07-27

### 🛡️ Sécurité & Robustesse
- **SEC-1 (SSRF)** : Ajout de `credentials: 'omit'` sur le proxy d'images CORS dans `background.js` afin d'éviter la transmission non sollicitée des cookies utilisateur aux serveurs tiers.
- **ROB-1 (OOM)** : Conversion asynchrone `base64ToUint8Array` via l'API Fetch native pour supprimer le pic d'allocation mémoire de `atob()` sur les fichiers volumineux.
- **ROB-2 (Multi-comptes)** : Cache des jetons CSRF indexé par `authuserIndex` (`nblm_csrf_${authuserIndex}`).
- **ROB-3 (Téléchargement)** : Suppression du timeout artificiel de 30 secondes pour la révocation des Blobs, désormais confiée exclusivement à l'écouteur `downloads.onChanged`.
- **ROB-5 (Réseau)** : Ajout d'un timeout `AbortSignal.timeout(5000)` sur les requêtes HEAD de détection MIME.

### ♿ Accessibilité (A11Y)
- **A11Y-2** : Ajout de l'attribut `aria-busy="true"` sur le composant `#notebook-list` pendant l'animation skeleton.
- **A11Y-6** : Dimensionnement des zones tactiles (`min-height: 44px`) pour le sélecteur de compte et le sélecteur de locale en mode tactile.

### 🎨 Design & Polish Visuel
- **D1** : Effet glassmorphism renforcé (`backdrop-filter: blur(12px) saturate(180%)`).
- **D2** : Courbes de transition Material Design (`cubic-bezier(0.4, 0, 0.2, 1)`).
- **D3-D4** : Contraste des textes secondaires (`--text-muted: #bdc1c6`) et visibilité des bordures en mode sombre (`rgba(255,255,255,0.15)`).
- **D5** : Ombre portée subtile au survol des boutons primaires.

---

## [v6.1.0] — Juin 2026

### ♿ Accessibilité (WCAG 2.1 AA)
- Labels ARIA, rôles et régions `aria-live` sur tous les éléments interactifs.
- Navigation clavier complète sur tous les boutons et listes.
- Support `prefers-reduced-motion`.
- Toutes les chaînes UI hardcodées migrées vers l'i18n.

### 🛡️ Stabilité & Architecture
- Persistance de session entre les redémarrages Firefox.
- Mécanisme keepAlive du service worker.
- Verrous de concurrence pour prévenir les captures en doublon.
- Timeouts sur tous les appels RPC asynchrones.
- Refactoring complet en ES Modules (popup + background).
- Skeleton loader animé (3 barres pulsantes) pendant le chargement des carnets.
- Layout popup réécrit en Flex colonne à hauteur fixe (580px).

---

## [v6.0.0] — Juin 2026

### 🧹 Contrôle & Sanitarisation
- **Fix `pdf_generator.js`** : Correction du bug `doc.y` au profit de la variable locale `y` dans `injectIntentHeader`.
- **Sanitarisation logs** : Suppression des `console.log` de débogage et préfixage systématique des avertissements conservés avec `[MC]`.
- **Dead code** : Nettoyage des utilitaires obsolètes (`guessMimeFromTitle`, export CJS).
- **CSP & Manifest** : Suppression de la permission `identity` orpheline et déclaration explicite de la CSP MV3 (`script-src 'self'; object-src 'none'`).

---

## [v5.6.0] — Mai 2026

- **YouTube** : Forçage automatique du mode URL sur `youtube.com/watch`, `youtu.be/` et `/shorts/`.
- **Import Direct** : Détection binaire en deux étapes (extension URL puis HEAD Content-Type exempt CORS depuis le background).
- **Clip de sélection** : Option de téléchargement local Markdown post-import.

---

## [v5.5.0] — Mai 2026

- **Tableaux complexes** : Aplatissement algorithmique `flattenTable` des cellules `colspan`/`rowspan` pour un rendu 2D propre en PDF et Markdown pipe-delimited.
- **Fallback tabulaire** : Déclenchement automatique d'un fallback DOM si Readability supprime plus de 50% des tableaux d'une page.

---

## [v5.4.0] — Mai 2026

- **Mode Sombre Natif** : Support 100% CSS via `prefers-color-scheme`.

---

## [v5.3.0] — Avril 2026

- **i18n complète** : Traduction à 100% pour l'allemand (DE), l'espagnol (ES), le vietnamien (VI) et le créole guadeloupéen (GCF).

---

## [v5.0.0] — Avril 2026

- **Lazy Loading (Sprint 3)** : Injection à la demande des modules lourds (`Readability.js`, `jsPDF`, `serializer.js`, `pdf_generator.js`, `md_generator.js`) via `browser.scripting.executeScript()`.
- **Sentinelles globales** : Prévention des réinjections sans recours à `eval()`.

---

## [v4.8.0] — Mars 2026

- **Intent Note** : Ajout du champ d'annotation d'intention de recherche injecté en en-tête des documents PDF et Markdown.

---

## [v4.5.0] — Février 2026

- **☁️ Google Drive** : Support natif de l'import synchronisable de Google Docs, Sheets, Slides et fichiers hébergés sur Drive.

---

## [v1.0.0 - v4.4.0] — 2025-2026

- Création initiale de l'extension, support des 7 modes d'import, double authentification (Cookies + CSRF), support multi-comptes et menu contextuel.
