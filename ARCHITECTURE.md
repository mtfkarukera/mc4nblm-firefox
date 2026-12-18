# 🏗️ Architecture Technique — Magic Clipper for Gemini Notebook

> **Extension Firefox (Manifest V3)**  
> **Auteur & Conception** : MTF Karukera  
> **Version de référence** : v6.4.0 (Décembre 2026)

---

## 1. Vue d'Ensemble

**Magic Clipper for Gemini Notebook** est une extension WebExtension Manifest V3 pour Mozilla Firefox (compatible Desktop & Android 142.0+). Elle permet d'extraire le contenu de n'importe quelle page web et de l'importer de manière structurée dans Google Gemini Notebook (anciennement NotebookLM).

```
   ┌─────────────────────────────────────────────────────────┐
   │                      POPUP UI                           │
   │  (popup.html / popup.js / popup.css / 7 locales)         │
   └───────────────────────────┬─────────────────────────────┘
                               │ (browser.runtime.sendMessage)
                               ▼
   ┌─────────────────────────────────────────────────────────┐
   │                  BACKGROUND SCRIPT                      │
   │  (background.js — MV3 Event Page, non permanent)        │
   │  ├── auth_personal.js (Cookies SID/HSID + CSRF SNlM0e)  │
   │  └── rpc_client.js    (batchexecute LabsTailwindUi)      │
   └──────────────┬──────────────────────────┬───────────────┘
                  │                          │
 (browser.scripting.executeScript)      (fetch / CORS-exempt)
                  │                          │
                  ▼                          ▼
   ┌─────────────────────────────┐   ┌───────────────────────┐
   │    ACTIVE TAB CONTENT       │   │ GOOGLE GEMINI NOTEBOOK│
   │  orchestrator.js            │   │  notebook.google.com  │
   │  ├── Readability.js         │   └───────────────────────┘
   │  ├── jspdf.umd.min.js       │
   │  ├── webmail_extractor.js   │
   │  ├── serializer.js          │
   │  ├── pdf_generator.js       │
   │  └── md_generator.js        │
   └─────────────────────────────┘
```

---

## 2. Composants Principaux

### 2.1 Background Script (`src/background/`)

- **`background.js`** : Routeur central et chef d'orchestre des 11 formats d'import (8 modes personnalisables + 3 contextuels).
  - Déclare les scripts en tant qu'Event Page MV3 (`background.scripts` avec `"type": "module"`).
  - Reçoit les messages `START_CAPTURE`, `GET_NOTEBOOKS`, `CLIP_SELECTION`, etc.
  - Résout l'onglet cible `targetTab` de manière déterministe dès l'initiation de la capture (suppression de race condition).
  - Cloisonne strictement les messages d'administration : seules les requêtes provenant de la popup (`!sender.tab`) peuvent exécuter les actions privilégiées.
  - Injecte les scripts de génération à la demande (Lazy Loading).
  - Proxy les requêtes HTTP d'images (`FETCH_IMAGE`) avec protection SSRF étendu (blocage IP privées/loopback, CGNAT `100.64.0.0/10`, `0.0.0.0/8`, `*.localhost`, point final, IPv6 compressé/mappé), liste blanche stricte des types MIME raster (exclusion SVG), plafond de 20 Mo et `credentials: 'omit'` (conforme SEC-1).
  - Normalise les erreurs applicatives via `classifyError()` (`API_CHANGED`, `AUTH_EXPIRED`, `UPLOAD_SESSION_MISSING`, `TIMEOUT`, `INJECTION_FAILED`, `UNKNOWN`).
  - Gère les menus contextuels universels ("Clip selection").

- **`api/auth_personal.js`** :
  - Interroge le cookie jar Firefox (`https://notebook.google.com/`) pour récupérer la session active (SID, HSID, SSID, etc.).
  - Extrait le token CSRF dynamique (`SNlM0e`) depuis la page d'accueil de NotebookLM.
  - Enregistre les cookies maîtres et jetons CSRF exclusivement en mémoire vive volatile (`browser.storage.session`) sans jamais les écrire sur disque (`storage.local`).

- **`api/rpc_client.js`** :
  - Client RPC batchexecute envoyant les requêtes vers `https://notebook.google.com/_/LabsTailwindUi/data/batchexecute`.
  - Intègre des timeouts stricts (`AbortSignal.timeout`) de 30s à 180s pour prévenir les requêtes suspendues.
  - Intègre une conversion native Data URI ➔ Blob en C++ sans allocation massive synchrone.
  - Implémente le protocole Google Scotty Resumable Upload en 3 étapes sur `https://notebook.google.com/upload/_/` avec déclaration explicite du MIME type (`x-goog-upload-header-content-type`) à l'étape 2 (`start`) et `'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8'` à l'étape 3 (`upload, finalize`).
  - RPC IDs pris en charge :
    - `wXbhsf` : Listing des carnets
    - `CCqFvf` : Création de carnet
    - `izAoDd` : Import Texte / URL / Google Drive
    - `o4cbdc` : Register upload resumable (template imbriqué 3 éléments #1546 pour fichiers binaires & PNG)

- **`capture_store.js`** :
  - Gère la mise en cache de la dernière capture en `browser.storage.session` avec reprise automatique en cas de `QuotaExceededError`.
  - Gère le verrou anti-concurrent via `acquireCaptureLock()` / `releaseCaptureLock()` persisté en `browser.storage.session` (`nwc_capture_lock`, TTL de 240 s) et les sélections en attente (`nwc_pending_selection`).

- **`detection.js`** :
  - Détecte dynamiquement le type de contenu de l'onglet actif (Page web, PDF, Image, Média, Google Docs/Sheets/Slides, Fichier Drive hébergé).
  - Utilise des requêtes HEAD avec timeout (`AbortSignal.timeout(5000)`) pour identifier le Content-Type.

- **`injection.js`** :
  - Gère le Lazy Loading séquentiel via `INJECTION_PIPELINE` et `INJECTION_SENTINELS` (`injectScriptsSequentially()`, zéro `Promise.all`, zéro `eval()`).

- **`upload.js`** :
  - Encapsule l'envoi des fichiers binaires vers le protocole Scotty (`uploadFileBlob()`).

---

### 2.2 Content Scripts & Lazy Loading (`src/content/`)

Afin d'optimiser l'empreinte mémoire et respecter les directives de performance Firefox MV3, les content scripts fonctionnent selon un modèle de **Lazy Loading séquentiel** :

1. **Statique & Garde de Secours** : `orchestrator.js` est injecté au chargement des pages via `manifest.json` (`window.nwcorchestrator`), enregistré dans `INJECTION_SENTINELS` et pré-injecté en secours dans `INJECTION_PIPELINE` (utile sur onglets déjà ouverts avant installation).
2. **À la demande** : Lors du clic sur "Capturer" dans la popup, `background.js` injecte dynamiquement les modules nécessaires via `browser.scripting.executeScript()` :
   - Pipeline PDF : `orchestrator.js` ➔ `lib/Readability.js` ➔ `lib/jspdf.umd.min.js` ➔ `webmail_extractor.js` ➔ `serializer.js` ➔ `pdf_generator.js`
   - Pipeline Markdown : `orchestrator.js` ➔ `lib/Readability.js` ➔ `webmail_extractor.js` ➔ `serializer.js` ➔ `md_generator.js`
     *(En mode `md_rich`, chaque illustration est émise sous la double forme `![alt](url)` + `*[🖼️ alt](url)*` afin que le lecteur `<source-viewer>` de Gemini Notebook — qui filtre les balises `<img>` — affiche un lien bleu cliquable et indexe la légende de l'image).*
3. **Sentinelles & Assainissement DOM** : Chaque module enregistre une sentinelle sur `window` (`window.nwcorchestrator`, `window.nwcwebmail`, `window.nwcserializer`, etc.) pour éviter toute réinjection multiple sans utiliser `eval()`. Avant tout `document.importNode()` ou fallback DOM, `webmail_extractor.js` et `serializer.js` suppriment les attributs d'événements `on*` et neutralisent les schémas `javascript:`, `vbscript:` et `data:image/svg+xml`.
4. **Extraction Webmail Intelligente (`webmail_extractor.js`)** : Avant d'exécuter `Readability.js`, `serializer.js` interroge `ClipperWebmailExtractor.extract()`. Sur les webmails pris en charge (**Gmail**, **Outlook Web**, **Roundcube**, **Zimbra Classic** bêta), l'extraction s'effectue **100 % localement depuis le DOM** (WYSIWYG sur les seuls messages dépliés, sans mutation de la page hôte ni appel réseau webmail), avec bloc de métadonnées e-mail unifié (`Objet`, `De`, `À`, `Cc`, `Date`, `Pièces jointes`), déduplication conditionnelle à perte zéro des citations imbriquées (3e voie), dépliage des tables HTML de mise en page (`_unwrapLayoutTables()`) préservant les vrais tableaux de données, sérialisation locale `<canvas>` des images inline same-origin en `PDF+` et remontée de `resolvedTitle` comme nom de source/fichier. Hors webmail ou si aucun e-mail n'est ouvert, `extract()` retourne `null` et bascule sans coût sur `Readability.js`.
5. **Résilience Tables Imbriquées & WinAnsi (`pdf_generator.js`, `md_generator.js`)** : `flattenTable()` filtre strictement les lignes (`<tr>`) et cellules (`<th>`/`<td>`) directes (`closest('table')` / `closest('tr')`) pour éviter toute duplication exponentielle sur les tableaux imbriqués, et `ClipperPDFGenerator._sanitizeForPdf()` normalise les chaînes vers le jeu WinAnsi (transcription des flèches/symboles, repli des lettres latines étendues, suppression des emojis/glyphes PUA et caractères de préheader invisibles) afin d'empêcher le basculement interne UTF-16 de jsPDF.

---

### 2.3 Interface Utilisateur (`src/popup/`)

- **`popup.html` / `popup.js` / `popup.css`** :
  - Design Glassmorphism modernisé (`backdrop-filter: blur(12px) saturate(180%)`).
  - Support natif du mode sombre (`prefers-color-scheme`).
  - Matrice de visibilité adaptative masquant ou débloquant les boutons d'import selon le type de page.
  - Champ d'annotation d'intention (*Intent Note*) injecté en en-tête des documents PDF/MD.
  - Internationalisation complète via `t()` et `applyI18n()` (support des locales natifs et de la locale hybride créole `gcf`).
  - Accessibilité WCAG 2.1 AA intégrée : navigation au clavier par Roving Tabindex sur `#notebook-list`, indicateurs `:focus-visible` nets, et bouton Fermer secondaire neutre certifié haute lisibilité (> 5.2:1 en clair, > 6.4:1 en sombre).
  - Bandeau d'alerte et recouvrement d'autorisation 1-clic : si les permissions d'hôtes sont désactivées dans `about:addons` ou absentes, un bandeau d'alerte accessible `#permission-warning-banner` apparaît et permet la réactivation immédiate via `browser.permissions.request()` au premier tick synchrone d'événement utilisateur.

---

### 2.4 Contrat de Messages Inter-Scripts

| Flux | Clé / Port | Actions / Rôle |
|---|---|---|
| **Popup → Background** | `message.action` (`POPUP_ONLY_ACTIONS`, `!sender.tab`) | `GET_AUTH_STATUS`, `GET_ACCOUNTS`, `SET_ACCOUNT`, `GET_NOTEBOOKS`, `CREATE_NOTEBOOK`, `START_CAPTURE`, `DOWNLOAD_CAPTURE`, `DETECT_FILE_TYPE`, `DETECT_MIME` |
| **Content → Background** | `message.action` | `FETCH_IMAGE` (proxy CORS images avec `credentials: 'omit'` et protection anti-SSRF) |
| **Background → Content** | `message.action` (`orchestrator.js`) | `CAPTURE_CONTENT`, `GENERATE_PDF_IMAGES`, `GET_SELECTION_HTML` |
| **Background ↔ Popup** | `message.type` / Port | `STATUS_UPDATE` (émis via `notifyUI()`), Port `popup-keepalive` (maintien Event Page actif) |

---

## 3. Sécurité & Conformité CSP

- **Gestion des permissions hôtes Gecko MV3** : Déclaration explicite des origines indispensables (`*://notebook.google.com/*`, `*://notebooklm.google.com/*`, `<all_urls>`) dans `manifest.json`. Vérification proactive du statut d'autorisation via `browser.permissions.contains()` lors de `GET_AUTH_STATUS` et récupération transparente en 1 clic sans rupture de flux.
- **Zéro `innerHTML`** : La manipulation du DOM s'effectue exclusivement via `createElement`, `textContent` et `replaceChildren`.
- **Conformité CSP MV3** : `script-src 'self'; object-src 'none'`. Aucun `eval()` ou `new Function()`.
- **Isolation Réseau** : Tous les échanges avec l'API Google Gemini Notebook transitent exclusivement par le background script (exempt CORS). Les content scripts n'effectuent aucun appel réseau direct.
- **Protection des identifiants** : Les cookies maîtres Google et jetons CSRF sont manipulés en mémoire vive volatile WebExtension (`browser.storage.session`) et ne sont jamais journalisés en console ni persistés sur disque (`storage.local`).
- **Protection SSRF, Assainissement DOM & Émetteurs** : Le proxy d'images `FETCH_IMAGE` filtre les adresses locales/privées/CGNAT/IPv6 mappées, impose une liste blanche MIME raster (sans SVG) et un plafond de 20 Mo. Les attributs `on*` et URL dangereuses (`javascript:`, `vbscript:`, `data:image/svg+xml`) sont purgés avant `importNode()`. Le routeur de messages bloque les appels de gestion provenant d'onglets (`sender.tab`) et vérifie `port.sender?.tab` sur `onConnect`.

---

## 4. Internationalisation (i18n)

L'extension supporte 7 langues :
- 🇬🇧 Anglais (`en` — locale par défaut)
- 🇫🇷 Français (`fr`)
- 🇩🇪 Allemand (`de`)
- 🇪🇸 Espagnol (`es`)
- 🇵🇹 Portugais (`pt`)
- 🇻🇳 Vietnamien (`vi`)
- 🇬🇵 Créole guadeloupéen (`gcf` — locale hybride avec moteur de chargement custom dans `utils.js`)

---

## 5. Licences & Dépendances Tierces

- **jsPDF 2.5.2** (`lib/jspdf.umd.min.js`) — Licence MIT (génération PDF côté client).
- **Readability.js** (`lib/Readability.js`) — Licence Apache 2.0 (Mozilla article extractor).

---

*Documentation technique maintenue par **MTF Karukera**.*