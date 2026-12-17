# CONTRIBUTING.md — Magic Clipper for Gemini Notebook
## Guide de contribution et de livraison

---

## 1. Pièges Connus & Anti-Patterns

1. **Détection YouTube (`popup.js`)** : `isYouTubeWatch()` cible uniquement `/watch`, `youtu.be/` et `/shorts/`. L'accueil `youtube.com`, YouTube Music et YouTube Studio sont traités comme des pages web ordinaires — ne pas élargir sans validation fonctionnelle.
2. **Requête HEAD `DETECT_MIME`** : doit toujours être émise depuis `background.js` (exempt CORS), jamais depuis `popup.js` ou un content script.
3. **Curseur `y` & encodage WinAnsi dans jsPDF (`pdf_generator.js`)** : `doc.y` n'existe pas dans jsPDF 2.5.2 (utiliser la variable locale `y`). La police `helvetica` utilise WinAnsi : ne jamais injecter d'emojis ou symboles hors WinAnsi (`ℹ️`, `↩️`, `▼`, `↓`) dans les chaînes rendues en PDF.
4. **Cohérence de domaine Scotty & protocole 3 étapes (`rpc_client.js`)** : toutes les étapes de `uploadBlob()` ciblent `https://notebook.google.com` avec `credentials: 'include'`. Étape 1 : `o4cbdc` (template imbriqué 3 éléments #1546) ; Étape 2 (`start`) : déclare `'x-goog-upload-header-content-type'` ; Étape 3 (`upload, finalize`) : conserve `'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8'`.
5. **Payload Google Drive (`izAoDd`)** : utilise un format direct à 11 éléments, jamais le wrapper 8-slots de Texte/URL.
6. **Décodeurs RPC (`rpc_client.js`)** : `parseChunkedResponse`, `stripAntiXssi` et `extractRpcResult` sont des traductions fidèles de `decoder.py` — toute réécriture partielle casse les JSONs multi-lignes.
7. **Faux positifs sur images autonomes (`SourceStatus.ERROR`)** : le classifieur Google rejette parfois des images autonomes (visages, portraits, aperçus de messagerie). Privilégier `pdf_rich` ou `pdf_images` pour les contenus documentaires illustrés.
8. **Lecteur `<source-viewer>` en mode `md_rich` (`md_generator.js`)** : Gemini Notebook filtre les balises `<img>` distantes. Toujours émettre le couple `![alt](url)` + légende cliquable `*[🖼️ alt](url)*`.
9. **Clones DOM détachés (`webmail_extractor.js`)** : ne jamais tester `node.isConnected` sur un clone détaché (toujours `false`) — vérifier l'appartenance via `bodyClone.contains(node)`.
10. **Sélecteurs Webmail (`webmail_extractor.js`)** : ne jamais utiliser d'`aria-label` localisé sur Outlook Web (casse hors anglais). Protéger tout accès à `iframe.contentDocument` (Roundcube, Zimbra) par `try/catch` en cas d'iframe `sandbox` sans `allow-same-origin`.

---

## 2. Règles de Code

- **Vanilla JS pur sans bundler** : ES modules dans `src/background/` et `src/popup/`, scripts classiques avec sentinelle globale (`window.nwc*`) dans `src/content/`.
- **Sécurité DOM & CSP MV3** : zéro `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `eval()`, `new Function()`, ni dialogues bloquants (`alert`, `confirm`, `prompt`). Construire le DOM exclusivement via `createElement`, `textContent`, `replaceChildren` et `DOMParser`.
- **Messagerie & namespace** : utiliser systématiquement `browser.*` (jamais `chrome.*`) et retourner `true` de façon synchrone dans tout listener `onMessage` asynchrone.
- **Internationalisation (7 langues : `en`, `fr`, `de`, `es`, `pt`, `vi`, `gcf`)** :
  - Dans `popup.js` : passer exclusivement par `t()` et `applyI18n()` (`src/shared/utils.js`) afin de prendre en charge la locale hybride `gcf` (`loadLocaleMessages()`).
  - Dans `background.js` : utiliser `browser.i18n.getMessage()` et transmettre les libellés nécessaires aux content scripts via `i18nLabels`.
- **Mémoire volatile & secrets** : stocker cookies maîtres, jetons CSRF et cache de capture en `browser.storage.session` (jamais en `storage.local`, jamais en clair dans les logs — assainissement via `sanitizeErrorMessage()`).
- **Codes d'erreur normalisés** : `API_CHANGED`, `AUTH_EXPIRED`, `UPLOAD_SESSION_MISSING`, `TIMEOUT`, `INJECTION_FAILED`, `UNKNOWN`.

---

## 3. Checklist de Livraison

1. Lire `manifest.json` en premier pour vérifier la version réelle.
2. Synchroniser `manifest.json`, `README.md`, `CHANGELOG.md`, `ARCHITECTURE.md`, `PRIVACY_POLICY.md` et `submission_kit.md` (triple invariance : permissions, version, confidentialité).
3. Vérifier qu'aucun fichier privé ou de build n'apparaît dans `git status` (`AGENTS.md`, `API-REFERENCE.md`, `spec.md`, `plan.md`, `tasks.md`, `task.md`, `submission_kit.md`, `tools/`, `dist/`).
4. Utiliser des commits conventionnels (`feat(scope): ...`, `fix(scope): ...`, `docs(scope): ...`, `chore(release): vX.Y.Z`).

---

## 4. Build, Lint & Test

### Commandes de validation automatisée

```bash
node tools/check-rpc-contract.js
node tools/check-i18n.js
node tools/test-webmail-extractor.js
npx web-ext lint --source-dir .
./build.sh
```

- `./build.sh` exécute `tools/check-rpc-contract.js`, compile l'extension et génère `dist/magic_clipper_for_gemini_notebook-<version>.xpi`.
- **Base de référence `web-ext lint`** : `0 erreur`, `0 notice`. Seuls les 8 avertissements connus issus des bibliothèques tierces non modifiées (`lib/Readability.js`, `lib/jspdf.umd.min.js`) et `ICON_NOT_SQUARE` (`icons/icon.svg`) sont tolérés.

### Procédure de test manuel (Firefox Desktop)

1. Ouvrir `about:debugging` → **Ce Firefox** → **Charger un module complémentaire temporaire…** → sélectionner `manifest.json`.
2. Vérifier la connexion sur `https://notebook.google.com/` et l'affichage des carnets dans la popup.
3. Tester les modes principaux (`PDF`, `PDF+`, `PDF Img`, `MD`, `MD+`, `URL`, `Écran`, `Page`) sur une page web standard et sur un e-mail ouvert (Gmail, Outlook Web, Roundcube).

---

*Maintenu par **MTF Karukera**.*
