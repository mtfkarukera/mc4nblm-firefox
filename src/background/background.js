// background.js : Event Page MV3, Routeur central Asynchrone
import { getPersonalAuthCookies, fetchCSRFToken } from './api/auth_personal.js';
import { createPersonalNotebook, uploadPersonalSource, addTextSource, addUrlSource, addYouTubeSource, addDriveSource, RpcApiChangedError } from './api/rpc_client.js';
import { INJECTION_PIPELINE, INJECTION_SENTINELS, InjectionError, isScriptInjected, injectScriptsSequentially } from './injection.js';
import { BINARY_MIME_PREFIXES, DIRECT_IMPORT_TYPES, guessMimeFromTitle, detectFileType, isLocalOrPrivateHost } from './detection.js';
import { isCapturing, setCapturing, acquireCaptureLock, releaseCaptureLock, saveCapture, getCapture, clearCapture } from './capture_store.js';
import { uploadFileBlob } from './upload.js';
import { getActiveAuthuser, base64ToUint8Array, buildNotebookUrl } from '../shared/utils.js';

/**
 * Normalise un titre pour produire un nom de fichier système valide et non vide.
 * Retire les caractères interdits, compacte les espaces et évite les noms réduits à des points.
 *
 * @param  {string} raw               - Titre brut.
 * @param  {string} [fallback='capture'] - Nom de repli si le résultat est vide.
 * @param  {number} [maxLen=100]      - Longueur maximale autorisée.
 * @returns {string}
 */
function sanitizeFilenameTitle(raw, fallback = 'capture', maxLen = 100) {
    const cleaned = String(raw || '')
        .replace(/[<>:"/\\|?*]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^\.+|\.+$/g, '')
        .trim()
        .substring(0, maxLen);
    return cleaned || fallback;
}

/**
 * Classe une erreur technique selon les codes normalisés de l'extension.
 *
 * @param  {Error|string|null} err               - Erreur interceptée.
 * @param  {string}            defaultI18nKey    - Clé i18n de repli.
 * @param  {string}            [defaultCode='UNKNOWN'] - Code machine de repli.
 * @returns {{ i18nKey: string, code: string }}
 */
function classifyError(err, defaultI18nKey, defaultCode = "UNKNOWN") {
    if (err instanceof RpcApiChangedError) {
        return { i18nKey: "errorApiChanged", code: "API_CHANGED" };
    }
    if (err instanceof InjectionError) {
        return { i18nKey: "errorInjectionFailed", code: "INJECTION_FAILED" };
    }
    const msg = String(err?.message || err || '');
    if (err?.name === 'TimeoutError' || /\btimeout\b|timed out|abort/i.test(msg)) {
        return { i18nKey: "errorTimeout", code: "TIMEOUT" };
    }
    if (/401|403|expir|aucun cookie|non finalis/i.test(msg)) {
        return { i18nKey: "errorAuthExpired", code: "AUTH_EXPIRED" };
    }
    if (/x-goog-upload-url|SOURCE_ID|finalisation upload/i.test(msg)) {
        return { i18nKey: "errorUploadSessionMissing", code: "UPLOAD_SESSION_MISSING" };
    }
    return { i18nKey: defaultI18nKey, code: defaultCode };
}

/**
 * Construit une réponse d'erreur normalisée pour sendResponse().
 * Qualifie automatiquement les erreurs RPC, injection, session, upload et timeout.
 *
 * @param {string} defaultI18nKey - Clé i18n de repli.
 * @param {string} [defaultCode]  - Code machine de repli (ex: "UNKNOWN").
 * @param {Error|string} [errOrDetail] - Objet Error ou détail technique (masqué avant journalisation).
 * @returns {{ status: 'error', i18nKey: string, code: string }}
 */
function errorResponse(defaultI18nKey, defaultCode = "UNKNOWN", errOrDetail = null) {
    const { i18nKey, code } = classifyError(errOrDetail, defaultI18nKey, defaultCode);
    const detail = errOrDetail?.message || errOrDetail;
    if (detail) console.error('[MC] Error:', sanitizeErrorMessage(String(detail)));
    return { status: 'error', i18nKey, code };
}

/** Formats raster autorisés pour le proxy FETCH_IMAGE (exclut image/svg+xml). */
const ALLOWED_IMAGE_MIMES = new Set([
    'image/png', 'image/jpeg', 'image/jpg', 'image/gif',
    'image/webp', 'image/avif', 'image/bmp', 'image/x-icon', 'image/vnd.microsoft.icon'
]);
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/**
 * Taille Max de PDF imposée par Google : 200 MB
 * Un octet Base64 pèse plus lourd (ratio ~1.37), cette limite mathématique garantit le quota réel.
 */
const MAX_BASE64_SIZE_BYTES = 200 * 1024 * 1024 * 1.37;

/**
 * Modèles RegEx pour détecter et masquer les données sensibles
 * (cookies de session Google et jeton CSRF) dans les logs d'erreurs.
 */
const SENSITIVE_PATTERNS = [
    /SID=[^;,\s"]+/gi,
    /HSID=[^;,\s"]+/gi,
    /SSID=[^;,\s"]+/gi,
    /APISID=[^;,\s"]+/gi,
    /SAPISID=[^;,\s"]+/gi,
    /OSID=[^;,\s"]+/gi,
    /__Secure-[^=]+=[^;,\s"]+/gi,
    /SIDCC=[^;,\s"]+/gi,
    /SNlM0e[^",\s]+/gi,
    /at=[^&,\s"]+/gi        // Token CSRF encodé dans les payloads
];

/**
 * Purge un message d'erreur de toute donnée d'authentification sensible.
 * Applique une liste de patterns RegEx sur le message brut et remplace
 * les occurrences par "[REDACTED]" avant tout logging.
 *
 * @param  {string|any} message - Le message d'erreur brut (converti en string si nécessaire).
 * @returns {string}             - Le message d'erreur assaini, sans token ni cookie.
 */
function sanitizeErrorMessage(message) {
    if (typeof message !== "string") {
        message = String(message);
    }

    return SENSITIVE_PATTERNS.reduce(
        (msg, pattern) => msg.replace(pattern, "[REDACTED]"),
        message
    );
}

// ═══ Menu Contextuel : Capture de sélection ═══
browser.runtime.onInstalled.addListener(async () => {
    browser.storage.session.remove('nwc_pending_selection').catch(() => {});
    browser.storage.local.remove('nwc_pending_selection').catch(() => {});

    try {
        await browser.contextMenus.removeAll();
        browser.contextMenus.create({
            id: "nwc-clip-selection",
            title: browser.i18n.getMessage("notifSelectionTitle"),
            contexts: ["selection"]
        });
    } catch (e) {
        console.warn('[MC] contextMenus non disponible:', e.message);
    }
});

if (browser.contextMenus?.onClicked) {
    browser.contextMenus.onClicked.addListener(async (info, tab) => {
        if (info.menuItemId === "nwc-clip-selection" && info.selectionText) {
            await browser.storage.session.set({
                nwc_pending_selection: {
                    text: info.selectionText,
                    pageUrl: info.pageUrl || tab?.url || '',
                    pageTitle: tab?.title || '',
                    timestamp: Date.now()
                }
            });
            await browser.storage.local.remove('nwc_pending_selection').catch(() => {});

            try {
                await browser.action.openPopup();
            } catch (e) {
                console.warn('[MC] openPopup() indisponible — notification de repli émise:', e.message);
                browser.notifications.create("nwc-selection-ready", {
                    type: "basic",
                    iconUrl: browser.runtime.getURL("icons/icon.svg"),
                    title: browser.i18n.getMessage("notifSelectionCaptured"),
                    message: browser.i18n.getMessage("notifSelectionMsg")
                });
            }
        }
    });
}

/**
 * Routeur central des messages inter-scripts (popup → background → content).
 * Tous les handlers retournent `true` pour signaler une réponse asynchrone.
 *
 * Handlers disponibles :
 * - GET_AUTH_STATUS     : vérifie la présence de cookies NotebookLM (connexion personnelle).
 * - GET_ACCOUNTS        : liste les comptes Google détectés + index actif.
 * - SET_ACCOUNT         : définit le compte actif (index authuser).
 * - GET_NOTEBOOKS       : liste les carnets du compte actif via RPC.
 * - CREATE_NOTEBOOK     : crée un nouveau carnet vide et retourne son ID.
 * - FETCH_IMAGE         : proxy CORS — télécharge une image et retourne un data URI Base64.
 * - DOWNLOAD_CAPTURE    : génère un Blob local depuis lastCaptureData et lance le téléchargement.
 * - DETECT_FILE_TYPE    : HEAD request pour détecter si une URL pointe vers un fichier importable.
 * - DETECT_MIME         : HEAD request minimale — retourne {isBinary, mime} pour la popup.
 * - START_CAPTURE       : point d'entrée principal — déclenche l'un des 7 pipelines d'import.
 *
 * @param  {Object}   message    - Message reçu (doit contenir message.action).
 * @param  {Object}   sender     - Metadata de l'expéditeur (tab, frameId, etc.).
 * @param  {Function} sendResponse - Callback Firefox pour la réponse synchrone.
 * @returns {true}               - Indique systématiquement une réponse asynchrone.
 */
const POPUP_ONLY_ACTIONS = new Set([
    "GET_AUTH_STATUS", "GET_ACCOUNTS", "SET_ACCOUNT", 
    "GET_NOTEBOOKS", "CREATE_NOTEBOOK", "START_CAPTURE", "DOWNLOAD_CAPTURE",
    "DETECT_FILE_TYPE", "DETECT_MIME"
]);

browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message !== 'object') return false;

    // Sécurité : valider que le message provient bien de cette extension
    if (sender?.id && sender.id !== browser.runtime.id) return false;

    // Sécurité (MAJ-SEC-1) : cloisonner les actions privilégiées réservées à l'UI
    // Dans Firefox WebExtensions, les messages émis par la popup ont sender.tab === undefined
    if (sender?.tab && POPUP_ONLY_ACTIONS.has(message.action)) {
        console.warn(`[MC] Tentative d'accès non autorisée à l'action privilégiée ${message.action} depuis un onglet (tabId: ${sender.tab.id}).`);
        return false;
    }

    if (message.action === "GET_AUTH_STATUS") {
        (async () => {
            try {
                // Vérifier d'abord si la permission hôte pour Google Notebook est accordée
                const hasHostPerm = await browser.permissions.contains({
                    origins: ["*://notebook.google.com/*"]
                });

                if (!hasHostPerm) {
                    sendResponse({ status: "PERMISSION_MISSING", type: null });
                    return;
                }

                // Recherche des cookies de session sur notebook.google.com avec fallback notebooklm.google.com
                let cookies = await browser.cookies.getAll({ url: "https://notebook.google.com/" });
                if (!cookies || cookies.length === 0) {
                    cookies = await browser.cookies.getAll({ url: "https://notebooklm.google.com/" });
                }

                if (cookies && cookies.length > 0) {
                    sendResponse({ status: "CONNECTE", type: "PERSONAL" });
                } else {
                    sendResponse({ status: "DECONNECTE", type: null });
                }
            } catch (err) {
                console.warn("[MC] Erreur lors de la vérification du statut d'authentification :", sanitizeErrorMessage(err?.message || err));
                sendResponse({ status: "DECONNECTE", type: null });
            }
        })();
        return true;
    }

    if (message.action === "GET_ACCOUNTS") {
        (async () => {
            try {
                const { getPersonalAuthCookies, detectGoogleAccounts } = await import('./api/auth_personal.js');
                const cookieString = await getPersonalAuthCookies();
                const accounts = await detectGoogleAccounts(cookieString);

                const activeIndex = await getActiveAuthuser();

                sendResponse({ accounts, activeIndex });
            } catch (err) {
                console.error('[MC] GET_ACCOUNTS:', sanitizeErrorMessage(err.message));
                // Sanitiser err.message avant de l'exposer au popup (peut contenir des tokens)
                sendResponse({ error: sanitizeErrorMessage(err.message), accounts: [] });
            }
        })();
        return true;
    }

    if (message.action === "SET_ACCOUNT") {
        if (!Number.isInteger(message.index) || message.index < 0 || message.index > 20) {
            sendResponse({ ok: false, error: 'Index de compte invalide.' });
            return false;
        }
        browser.storage.local.set({ nblm_active_authuser: message.index }).then(() => {
            sendResponse({ ok: true });
        }).catch(err => {
            sendResponse(errorResponse("errorUnknown", "UNKNOWN", err));
        });
        return true;
    }

    if (message.action === "GET_NOTEBOOKS") {
        (async () => {
            try {
                const { getPersonalAuthCookies, fetchCSRFToken } = await import('./api/auth_personal.js');
                const cookieString = await getPersonalAuthCookies();

                const activeIndex = await getActiveAuthuser();

                await fetchCSRFToken(cookieString, activeIndex);
                const { listPersonalNotebooks } = await import('./api/rpc_client.js');
                const notebooks = await listPersonalNotebooks(activeIndex);

                sendResponse({ notebooks });
            } catch (err) {
                sendResponse(errorResponse("errGetNotebooks", "UNKNOWN", err));
            }
        })();
        return true;
    }

    // Création de carnet à la volée
    if (message.action === "CREATE_NOTEBOOK") {
        (async () => {
            try {
                const cookieString = await getPersonalAuthCookies();
                const activeIndex = await getActiveAuthuser();

                await fetchCSRFToken(cookieString, activeIndex);

                const notebookId = await createPersonalNotebook(message.title, activeIndex);
                sendResponse({ notebookId });
            } catch (err) {
                sendResponse(errorResponse("errCreateNotebook", "UNKNOWN", err));
            }
        })();
        return true;
    }

    // Proxy CORS pour télécharger les images sans bloquer jsPDF
    if (message.action === "FETCH_IMAGE") {
        (async () => {
            const { url } = message;
            // Sécurité (MAJ-SEC-2) : rejeter les schémas non-HTTP et adresses locales/privées (SSRF)
            if (!url || !(/^https?:\/\//i.test(url)) || isLocalOrPrivateHost(url)) {
                sendResponse({ error: 'URL invalide, privée ou schéma non supporté.' });
                return;
            }
            try {
                // Sécurité (SEC-1 & MIN-SEC-1) : credentials omit + vérification anti-redirection SSRF
                const resp = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(10_000) });
                if (resp.url && isLocalOrPrivateHost(resp.url)) {
                    sendResponse({ error: 'Redirection vers une adresse locale ou privée rejetée.' });
                    return;
                }
                if (!resp.ok) { sendResponse({ error: `HTTP ${resp.status}` }); return; }

                const rawType = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
                if (!ALLOWED_IMAGE_MIMES.has(rawType)) {
                    sendResponse({ error: 'Ressource image non supportée rejetée.' });
                    return;
                }

                const contentLen = parseInt(resp.headers.get('content-length') || '0', 10);
                if (contentLen > MAX_IMAGE_BYTES) {
                    sendResponse({ error: 'Image trop volumineuse (> 20 Mo).' });
                    return;
                }

                const blob = await resp.blob();
                if (blob.size > MAX_IMAGE_BYTES) {
                    sendResponse({ error: 'Image trop volumineuse (> 20 Mo).' });
                    return;
                }

                const reader = new FileReader();
                reader.onload = () => sendResponse({ data: reader.result });
                reader.onerror = () => sendResponse({ error: 'Lecture image échouée.' });
                reader.readAsDataURL(blob);
            } catch (err) {
                console.warn('[MC] FETCH_IMAGE échec:', sanitizeErrorMessage(err?.message || err));
                sendResponse({ error: 'Image inaccessible.' });
            }
        })();
        return true;
    }

    // Téléchargement local de la dernière capture (PDF ou Markdown)
    if (message.action === "DOWNLOAD_CAPTURE") {
        (async () => {
            const capture = await getCapture();
            if (!capture) {
                sendResponse({ error: browser.i18n.getMessage('errNoCapture') });
                return;
            }
            let blobUrl = null;
            let downloadId = null;
            let completedImmediate = false;
            const onChanged = (delta) => {
                if (downloadId === null || delta.id !== downloadId) return;
                if (delta.state && (delta.state.current === 'complete' || delta.state.current === 'interrupted')) {
                    if (blobUrl) {
                        try { URL.revokeObjectURL(blobUrl); } catch (_) {}
                        blobUrl = null;
                    }
                    browser.downloads.onChanged.removeListener(onChanged);
                }
            };
            try {
                let ext;

                if (capture.format === "md") {
                    const blob = new Blob([capture.data], { type: 'text/markdown; charset=utf-8' });
                    blobUrl = URL.createObjectURL(blob);
                    ext = '.md';
                } else {
                    const base64 = capture.data.split(',')[1];
                    const byteArr = await base64ToUint8Array(base64);
                    const blob = new Blob([byteArr], { type: 'application/pdf' });
                    blobUrl = URL.createObjectURL(blob);
                    ext = '.pdf';
                }

                const platformInfo = await browser.runtime.getPlatformInfo();
                const isMobile = platformInfo.os === 'android';

                // MIN-ROB-1 : Enregistrer le listener AVANT download() pour éviter toute race condition sur un Blob local
                browser.downloads.onChanged.addListener(onChanged);

                downloadId = await browser.downloads.download({
                    url: blobUrl,
                    filename: (capture.filename || 'capture') + ext,
                    saveAs: !isMobile
                });

                // Vérifier si le téléchargement s'est déjà terminé pendant la résolution de download()
                const items = await browser.downloads.search({ id: downloadId });
                if (items && items[0] && (items[0].state === 'complete' || items[0].state === 'interrupted')) {
                    completedImmediate = true;
                    if (blobUrl) {
                        try { URL.revokeObjectURL(blobUrl); } catch (_) {}
                        blobUrl = null;
                    }
                    browser.downloads.onChanged.removeListener(onChanged);
                }

                sendResponse({ ok: true });
            } catch (err) {
                browser.downloads.onChanged.removeListener(onChanged);
                // MIN-ROB-1 : Révoquer le Blob URL en cas d'échec immédiat
                if (blobUrl && !completedImmediate) {
                    try { URL.revokeObjectURL(blobUrl); } catch (_) {}
                }
                sendResponse({ error: err.message });
            }
        })();
        return true;
    }

    // Détection du type de fichier pour l'Import Direct
    if (message.action === "DETECT_FILE_TYPE") {
        detectFileType(message.url).then(result => {
            sendResponse(result);
        }).catch(() => {
            sendResponse({ directImport: false });
        });
        return true;
    }

    if (message.action === "DETECT_MIME") {
        (async () => {
            const { url } = message;
            if (!url || !(/^https?:\/\//i.test(url)) || isLocalOrPrivateHost(url)) {
                sendResponse({ isBinary: false, mime: '' });
                return;
            }
            try {
                const resp = await fetch(url, {
                    method: 'HEAD',
                    credentials: 'omit',
                    signal: AbortSignal.timeout(5000)
                });
                if (!resp.ok || (resp.url && isLocalOrPrivateHost(resp.url))) {
                    sendResponse({ isBinary: false, mime: '' });
                    return;
                }
                const mime = resp.headers.get('content-type') ?? '';
                const isBinary = BINARY_MIME_PREFIXES.some(p => mime.startsWith(p));
                sendResponse({ isBinary, mime });
            } catch (e) {
                console.warn('[MC] DETECT_MIME — requête échouée:', e?.message);
                sendResponse({ isBinary: false, mime: '' });
            }
        })();
        return true;
    }

    if (message.action === "START_CAPTURE") {
        (async () => {
            const locked = await acquireCaptureLock();
            if (!locked) {
                sendResponse({ status: "error", code: "CAPTURE_IN_PROGRESS", i18nKey: "errCaptureInProgress" });
                return;
            }

            try {
                // Import de sélection : pipeline simplifié (texte → addTextSource)
                if (message.format === 'selection' && message.selectionData) {
                    const sel = message.selectionData;
                    const cookieString = await getPersonalAuthCookies();
                    const activeIndex = await getActiveAuthuser();
                    await fetchCSRFToken(cookieString, activeIndex);

                    let finalNotebookId = message.notebookId;
                    if (finalNotebookId === "CREATE_NEW") {
                        notifyUI("STATUS_UPDATE", { i18nKey: "statusCreatingNb", status: "info" });
                        const title = browser.i18n.getMessage('autoNotebookTitle').replace('{date}', new Date().toLocaleDateString());
                        finalNotebookId = await createPersonalNotebook(title, activeIndex);
                    }
                    if (!finalNotebookId) throw new Error("Échec de la récupération de l'ID du carnet.");

                    notifyUI("STATUS_UPDATE", { i18nKey: "statusUploadSelection", status: "info" });

                    const cleanTitle = sanitizeFilenameTitle(
                        sel.pageTitle || browser.i18n.getMessage('selectionFallbackTitle'),
                        'selection',
                        80
                    );
                    const sourceTitle = `📋 ${cleanTitle}`;

                    const content = [
                        `${browser.i18n.getMessage('labelSource')} ${sel.pageUrl}`,
                        `${browser.i18n.getMessage('labelTitle')} ${sel.pageTitle}`,
                        `${browser.i18n.getMessage('labelCaptureDate')} ${new Date().toLocaleString()}`,
                        '',
                        '---',
                        '',
                        sel.text
                    ].join('\n');

                    await addTextSource(finalNotebookId, sourceTitle, content, activeIndex);

                    // Persister la capture en session pour téléchargement local
                    const saved = await saveCapture(content, cleanTitle, 'md');

                    const notebookUrl = buildNotebookUrl(finalNotebookId);
                    notifyUI("STATUS_UPDATE", {
                        i18nKey: "statusImportedSelection",
                        status: "success",
                        linkUrl: notebookUrl,
                        showDownload: saved,
                        captureFormat: "md"
                    });

                    browser.notifications.create({
                        type: "basic",
                        iconUrl: browser.runtime.getURL("icons/icon.svg"),
                        title: browser.i18n.getMessage("extensionName"),
                        message: browser.i18n.getMessage("notifSuccessMsg")
                            .replace("{title}", cleanTitle)
                            .replace("{format}", browser.i18n.getMessage('selectionFallbackTitle'))
                    });

                    sendResponse({ status: "success" });
                    return;
                }

                // Formats classiques : PDF, MD, URL, Screenshot, Direct, Drive
                const format = message.format || "pdf";
                const scripts = INJECTION_PIPELINE[format] ?? [];

                // BLQ-ROB-2 : Résolution déterministe de l'onglet cible dès le début du traitement
                const tabs = await browser.tabs.query({ active: true, currentWindow: true });
                if (tabs.length === 0) {
                    sendResponse(errorResponse("errWorkflowFailed", "UNKNOWN", "Aucun onglet actif trouvé."));
                    return;
                }
                const targetTab = tabs[0];

                if (scripts.length > 0) {
                    await injectScriptsSequentially(targetTab.id, scripts);
                }

                await executeCaptureAndUploadWorkflow(message.notebookId, format, message.intentNote, targetTab);
                sendResponse({ status: "success" });
            } catch (err) {
                const defaultKey = message.format === 'selection' ? "errSelectionFailed" : "errWorkflowFailed";
                const classified = classifyError(err, defaultKey, "UNKNOWN");
                notifyUI("STATUS_UPDATE", {
                    status: "error",
                    i18nKey: classified.i18nKey,
                    code: classified.code
                });
                sendResponse(errorResponse(defaultKey, "UNKNOWN", err));
            } finally {
                await releaseCaptureLock();
            }
        })();
        return true;
    }

    return false;
});

/**
 * Émet un message vers la popup (si elle est encore ouverte) pour mettre à jour l'UI.
 * Les erreurs de livraison sont silencieusement ignorées : la popup peut être fermée.
 *
 * @param  {string} action  - Type du message (ex: "STATUS_UPDATE").
 * @param  {Object} payload - Corps du message (i18nKey, status, linkUrl, etc.).
 * @returns {void}
 */
function notifyUI(action, payload) {
    browser.runtime.sendMessage({ type: action, ...payload }).catch(() => {
        // La popup est sûrement fermée, on ignore l'erreur
    });
}

/**
 * Listener de connexion Port : maintient l'Event Page actif pendant les captures longues.
 * La popup ouvre un Port nommé "popup-keepalive" avant chaque START_CAPTURE et
 * le ferme dès que la réponse est reçue ou que l'opération échoue.
 */
browser.runtime.onConnect.addListener((port) => {
    if (port.sender && port.sender.tab) return;
    if (port.name !== 'popup-keepalive') return;
    // Pas besoin d'écouter de messages — la connexion ouverte suffit à maintenir le SW actif
    port.onDisconnect.addListener(() => {
        // La popup a fermé le port (capture terminée, erreur, ou popup fermée)
        // Aucune action nécessaire ici
    });
});


/**
 * Prépare le contexte commun à tous les handlers de capture.
 * Interroge l'onglet actif, nettoie le titre et crée le carnet à la volée si besoin.
 *
 * @param {string}      targetNotebookId - ID du carnet cible, ou "CREATE_NEW".
 * @param {string|null} intentNote       - Annotation d'intention optionnelle.
 * @param {number}      activeIndex      - Index du compte Google actif.
 * @param {string}      cookieString     - Cookie de session personnel.
 * @param {Object|null} [targetTab=null] - Onglet cible déterministe (évite race conditions).
 * @returns {Promise<Object>} ctx - Contexte prêt à consommer par les handlers.
 */
async function buildCaptureContext(targetNotebookId, intentNote, activeIndex, cookieString, targetTab = null) {
    let activeTab = targetTab;
    if (!activeTab) {
        const tabs = await browser.tabs.query({ active: true, currentWindow: true });
        if (tabs.length === 0) throw new Error("Aucun onglet actif trouvé.");
        activeTab = tabs[0];
    }
    const pageTitle = activeTab.title || "Capture";
    const pageUrl = activeTab.url;
    const cleanTitle = sanitizeFilenameTitle(pageTitle, "capture", 100);
    let finalNotebookId = targetNotebookId;
    if (finalNotebookId === "CREATE_NEW") {
        notifyUI("STATUS_UPDATE", { i18nKey: "statusCreatingNb", status: "info" });
        const title = browser.i18n.getMessage('autoNotebookTitle').replace('{date}', new Date().toLocaleDateString());
        finalNotebookId = await createPersonalNotebook(title, activeIndex);
    }
    if (!finalNotebookId) throw new Error("Échec de la récupération de l'ID du carnet.");
    return { cookieString, activeIndex, activeTab, pageTitle, pageUrl, cleanTitle, finalNotebookId, intentNote };
}

/**
 * Émet la notification système de succès commune à tous les handlers.
 * @param {string} cleanTitle   - Titre de la capture (affiché dans la notif).
 * @param {string} format       - Format d'import (clé dans formatLabels).
 */
function notifySuccess(cleanTitle, format) {
    const formatLabels = {
        pdf:             browser.i18n.getMessage('btnPdf') || "PDF",
        pdf_rich:        browser.i18n.getMessage('btnPdfRich') || "PDF+",
        pdf_images:      browser.i18n.getMessage('btnPdfImages') || "PDF Img",
        md:              browser.i18n.getMessage('btnMarkdown') || "Markdown",
        md_rich:         browser.i18n.getMessage('btnMdRich') || "Markdown+",
        url:             browser.i18n.getMessage('btnUrl') || "URL",
        screenshot:      browser.i18n.getMessage('btnScreenshot') || "Screenshot",
        screenshot_full: browser.i18n.getMessage('btnScreenshotFull') || "Page",
        drive:           browser.i18n.getMessage('btnDrive') || "Drive",
        direct:          browser.i18n.getMessage('formatLabelDirect') || "Direct"
    };
    browser.notifications.create({
        type: "basic",
        iconUrl: browser.runtime.getURL("icons/icon.svg"),
        title: browser.i18n.getMessage("extensionName"),
        message: browser.i18n.getMessage("notifSuccessMsg")
            .replace("{title}", cleanTitle)
            .replace("{format}", formatLabels[format] || format)
    });
}

// ─── Handlers individuels ────────────────────────────────────────────────────

/**
 * Mesure les dimensions complètes du document dans l'onglet cible et force
 * le chargement eager des images lazy avant une capture plein écran.
 *
 * @param {number} tabId - ID de l'onglet actif.
 * @returns {Promise<{width: number, height: number, dpr: number}>}
 */
async function measurePageDimensions(tabId) {
    try {
        const [{ result }] = await browser.scripting.executeScript({
            target: { tabId },
            func: () => {
                document.querySelectorAll('img[loading="lazy"]').forEach(img => {
                    img.loading = 'eager';
                });
                const docEl = document.documentElement;
                const body = document.body;
                const width = Math.max(
                    docEl ? docEl.clientWidth : 0,
                    window.innerWidth || 1280
                );
                const height = Math.max(
                    body ? body.scrollHeight : 0,
                    docEl ? docEl.scrollHeight : 0,
                    body ? body.offsetHeight : 0,
                    docEl ? docEl.offsetHeight : 0,
                    window.innerHeight || 800
                );
                return {
                    width: Math.round(width),
                    height: Math.round(height),
                    dpr: window.devicePixelRatio || 1
                };
            }
        });
        if (result && result.width > 0 && result.height > 0) {
            return result;
        }
    } catch {
        // Fallback sécurisé si executeScript n'est pas autorisé sur la page
    }
    return { width: 1280, height: 900, dpr: 1 };
}

/**
 * Handler format "screenshot" : capture PNG de l'onglet actif (zone visible) et upload.
 * @param {Object} ctx - Contexte buildCaptureContext().
 */
async function handleScreenshot(ctx) {
    const { finalNotebookId, cleanTitle, activeIndex, activeTab } = ctx;
    notifyUI("STATUS_UPDATE", { i18nKey: "statusScreenshot", status: "info" });

    const dataUrl = await browser.tabs.captureVisibleTab(activeTab?.windowId ?? null, { format: 'png' });
    // MAJ-ROB-4 : Conversion Data URI -> Blob native rapide en C++ avec garantie explicite du MIME type image/png
    const resp = await fetch(dataUrl);
    const rawBlob = await resp.blob();
    const pngBlob = rawBlob.type === 'image/png' ? rawBlob : new Blob([rawBlob], { type: 'image/png' });
    const screenshotFilename = `${cleanTitle}.png`;

    notifyUI("STATUS_UPDATE", { i18nKey: "statusUploadScreenshot", status: "info" });
    await uploadFileBlob(finalNotebookId, pngBlob, screenshotFilename, activeIndex);

    const notebookUrl = buildNotebookUrl(finalNotebookId);
    notifyUI("STATUS_UPDATE", {
        i18nKey: "statusImportedScreenshot",
        status: "success",
        linkUrl: notebookUrl,
        showDownload: false
    });
    notifySuccess(cleanTitle, "screenshot");
}

/**
 * Handler format "screenshot_full" : capture PNG de la page entière via l'option
 * native Firefox `rect` + `scale` (avec plafonnement de sécurité WebRender à 16 380 px
 * et repli automatique sur le viewport visible).
 * @param {Object} ctx - Contexte buildCaptureContext().
 */
async function handleScreenshotFull(ctx) {
    const { finalNotebookId, cleanTitle, activeIndex, activeTab } = ctx;
    notifyUI("STATUS_UPDATE", { i18nKey: "statusScreenshot", status: "info" });

    const { width, height, dpr } = await measurePageDimensions(activeTab.id);
    const safeWidth = Math.min(Math.max(width, 320), 8190);
    const safeHeight = Math.min(Math.max(height, 200), 20000);
    const safeScale = Number(
        Math.max(0.5, Math.min(dpr, 2, 16380 / safeWidth, 16380 / safeHeight)).toFixed(2)
    );

    let dataUrl;
    try {
        dataUrl = await browser.tabs.captureVisibleTab(activeTab?.windowId ?? null, {
            format: 'png',
            rect: { x: 0, y: 0, width: safeWidth, height: safeHeight },
            scale: safeScale
        });
    } catch {
        // Fallback transparent sur la capture du viewport si rect échoue
        dataUrl = await browser.tabs.captureVisibleTab(activeTab?.windowId ?? null, { format: 'png' });
    }

    const resp = await fetch(dataUrl);
    const rawBlob = await resp.blob();
    const pngBlob = rawBlob.type === 'image/png' ? rawBlob : new Blob([rawBlob], { type: 'image/png' });
    const screenshotFilename = `${cleanTitle}.png`;

    notifyUI("STATUS_UPDATE", { i18nKey: "statusUploadScreenshot", status: "info" });
    await uploadFileBlob(finalNotebookId, pngBlob, screenshotFilename, activeIndex);

    const notebookUrl = buildNotebookUrl(finalNotebookId);
    notifyUI("STATUS_UPDATE", {
        i18nKey: "statusImportedScreenshot",
        status: "success",
        linkUrl: notebookUrl,
        showDownload: false
    });
    notifySuccess(cleanTitle, "screenshot_full");
}

/**
 * Handler format "pdf_images" : capture la page complète en tranches verticales PNG
 * aux proportions A4, les assemble dans un document PDF multi-pages via jsPDF
 * (avec en-tête de Grounding IA et Intent Note), puis l'uploade comme source PDF.
 * Ce mode préserve le rendu visuel exact de la page tout en limitant les faux positifs
 * d'ingestion appliqués par Google aux images autonomes.
 *
 * @param {Object} ctx - Contexte buildCaptureContext().
 */
async function handlePdfImages(ctx) {
    const { finalNotebookId, cleanTitle, pageTitle, pageUrl, activeTab, intentNote, activeIndex } = ctx;
    notifyUI("STATUS_UPDATE", { i18nKey: "statusScreenshot", status: "info" });

    const { width, height, dpr } = await measurePageDimensions(activeTab.id);
    const safeWidth = Math.min(Math.max(width, 320), 4096);
    const maxTotalHeight = Math.min(Math.max(height, 200), 25000);
    // Hauteur d'une tranche ~ ratio A4 portrait (1.38x la largeur)
    const sliceHeight = Math.max(400, Math.round(safeWidth * 1.38));
    const safeSliceScale = Number(
        Math.max(0.75, Math.min(dpr, 1.5, 8190 / safeWidth, 8190 / sliceHeight)).toFixed(2)
    );

    const slices = [];
    const maxSlices = 15;

    for (let offsetY = 0; offsetY < maxTotalHeight && slices.length < maxSlices; offsetY += sliceHeight) {
        const currentSliceH = Math.min(sliceHeight, maxTotalHeight - offsetY);
        if (currentSliceH < 20) break;

        try {
            const sliceDataUrl = await browser.tabs.captureVisibleTab(activeTab?.windowId ?? null, {
                format: 'png',
                rect: { x: 0, y: offsetY, width: safeWidth, height: currentSliceH },
                scale: safeSliceScale
            });
            slices.push({
                dataUrl: sliceDataUrl,
                width: safeWidth,
                height: currentSliceH
            });
        } catch {
            if (slices.length === 0) {
                const fallbackUrl = await browser.tabs.captureVisibleTab(activeTab?.windowId ?? null, { format: 'png' });
                slices.push({
                    dataUrl: fallbackUrl,
                    width: safeWidth,
                    height: Math.min(sliceHeight, 900)
                });
            }
            break;
        }
    }

    notifyUI("STATUS_UPDATE", { i18nKey: "statusDomCapture", status: "info" });

    const response = await browser.tabs.sendMessage(activeTab.id, {
        action: "GENERATE_PDF_IMAGES",
        slices,
        metadata: {
            title: pageTitle,
            url: pageUrl
        },
        intentNote: intentNote ?? null,
        i18nLabels: {
            untitledDocument: browser.i18n.getMessage('metaUntitledDocument'),
            captureHeader:    browser.i18n.getMessage('metaCaptureHeader'),
            authorPrefix:     browser.i18n.getMessage('metaAuthorPrefix'),
            sitePrefix:       browser.i18n.getMessage('metaSitePrefix'),
            datePrefix:       browser.i18n.getMessage('metaDatePrefix'),
            intentHeader:     browser.i18n.getMessage('intentHeader')
        }
    });

    // MIN-ROB-1 : Libérer immédiatement les tranches PNG Base64 (15-60 Mo) dès la génération terminée
    slices.length = 0;

    if (response?.status !== "SUCCESS") {
        throw new Error("Erreur génération PDF Images : " + (response?.error || "inconnue"));
    }

    const base64Pdf = response.payload;
    const saved = await saveCapture(base64Pdf, cleanTitle, "pdf");

    notifyUI("STATUS_UPDATE", { i18nKey: "statusCheckQuota", status: "info" });
    if (base64Pdf.length > MAX_BASE64_SIZE_BYTES) {
        throw new Error("Upload refusé : Le fichier PDF dépasse la limite de 200 MB.");
    }

    notifyUI("STATUS_UPDATE", { i18nKey: "statusSendPdf", status: "info" });
    await uploadPersonalSource(finalNotebookId, base64Pdf, cleanTitle, activeIndex);

    const notebookUrl = buildNotebookUrl(finalNotebookId);
    notifyUI("STATUS_UPDATE", {
        i18nKey: "statusImportedPdf",
        status: "success",
        linkUrl: notebookUrl,
        showDownload: saved,
        captureFormat: "pdf"
    });
    notifySuccess(cleanTitle, "pdf_images");
}

/**
 * Handler format "direct" : téléchargement du fichier depuis l'URL courante et upload.
 * @param {Object} ctx - Contexte buildCaptureContext().
 */
async function handleDirect(ctx) {
    const { finalNotebookId, cleanTitle, pageUrl, activeIndex } = ctx;
    notifyUI("STATUS_UPDATE", { i18nKey: "statusDownloadFile", status: "info" });

    // Vérification préalable de la taille via Content-Length (avant téléchargement)
    let headResponse;
    try {
        headResponse = await fetch(pageUrl, {
            method: 'HEAD',
            credentials: 'include',
            signal: AbortSignal.timeout(10_000)
        });
    } catch {
        // HEAD non supporté — on continue sans vérification préalable
    }
    if (headResponse?.ok) {
        const contentLength = parseInt(headResponse.headers.get('content-length') || '0', 10);
        if (contentLength > 200 * 1024 * 1024) {
            throw new Error("Upload refusé : Le fichier dépasse la limite de 200 MB.");
        }
    }

    let fileResponse;
    try {
        fileResponse = await fetch(pageUrl, {
            credentials: 'include',
            signal: AbortSignal.timeout(120_000)
        });
    } catch {
        throw new Error("Impossible de récupérer le fichier. Le serveur bloque le téléchargement.");
    }
    if (!fileResponse.ok) throw new Error(`Échec téléchargement: HTTP ${fileResponse.status}`);

    const fileBlob = await fileResponse.blob();
    const mimeType = (fileBlob.type || 'application/octet-stream').split(';')[0].trim().toLowerCase();
    const typeInfo = DIRECT_IMPORT_TYPES[mimeType];
    const ext = typeInfo ? typeInfo.ext : '';
    const directFilename = `${cleanTitle}${ext}`;

    if (fileBlob.size > 200 * 1024 * 1024) {
        throw new Error("Upload refusé : Le fichier dépasse la limite de 200 MB.");
    }

    const extLabel = ext.replace('.', '').toUpperCase() || 'FILE';
    notifyUI("STATUS_UPDATE", { i18nKey: "statusUploadFile", i18nSubs: [extLabel], status: "info" });
    await uploadFileBlob(finalNotebookId, fileBlob, directFilename, activeIndex);

    const notebookUrl = buildNotebookUrl(finalNotebookId);
    notifyUI("STATUS_UPDATE", {
        i18nKey: "statusImportedFile",
        status: "success",
        linkUrl: notebookUrl,
        showDownload: false
    });
    notifySuccess(cleanTitle, "direct");
}

/**
 * Handler format "drive" : ajout d'un fichier Google Drive / Workspace.
 * @param {Object} ctx - Contexte buildCaptureContext().
 */
async function handleDrive(ctx) {
    const { finalNotebookId, cleanTitle, pageUrl, pageTitle, activeIndex } = ctx;
    notifyUI("STATUS_UPDATE", { i18nKey: "statusDrive", status: "info" });

    let fileId, mimeType = '';

    const workspaceMatch = pageUrl.match(/\/(document|spreadsheets|presentation)\/d\/([a-zA-Z0-9-_]+)/);
    if (workspaceMatch) {
        fileId = workspaceMatch[2];
        const typeStr = workspaceMatch[1];
        if (typeStr === 'document')      mimeType = 'application/vnd.google-apps.document';
        else if (typeStr === 'spreadsheets') mimeType = 'application/vnd.google-apps.spreadsheet';
        else if (typeStr === 'presentation') mimeType = 'application/vnd.google-apps.presentation';
    }

    if (!fileId) {
        const driveMatch = pageUrl.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9-_]+)/);
        if (driveMatch) {
            fileId = driveMatch[1];
            mimeType = guessMimeFromTitle(pageTitle);
        }
    }

    if (!fileId) throw new Error("URL Google Drive non reconnue ou invalide.");

    const driveTitle = pageTitle.replace(/ - Google (Docs|Sheets|Slides|Drive)$/i, '').trim();
    await addDriveSource(finalNotebookId, fileId, mimeType, driveTitle, activeIndex);

    const notebookUrl = buildNotebookUrl(finalNotebookId);
    notifyUI("STATUS_UPDATE", {
        i18nKey: "statusImportedDrive",
        status: "success",
        linkUrl: notebookUrl,
        showDownload: false
    });
    notifySuccess(cleanTitle, "drive");
}

/**
 * Handler format "url" : import d'une URL web ou YouTube.
 * @param {Object} ctx - Contexte buildCaptureContext().
 */
async function handleUrl(ctx) {
    const { finalNotebookId, cleanTitle, pageUrl, activeIndex } = ctx;
    const isYouTube = /(?:youtube\.com\/watch|youtu\.be\/|youtube\.com\/shorts\/)/.test(pageUrl);

    if (isYouTube) {
        notifyUI("STATUS_UPDATE", { i18nKey: "statusYoutube", status: "info" });
        await addYouTubeSource(finalNotebookId, pageUrl, activeIndex);
    } else {
        notifyUI("STATUS_UPDATE", { i18nKey: "statusSendUrl", status: "info" });
        await addUrlSource(finalNotebookId, pageUrl, activeIndex);
    }

    const notebookUrl = buildNotebookUrl(finalNotebookId);
    notifyUI("STATUS_UPDATE", {
        i18nKey: isYouTube ? "statusImportedYoutube" : "statusImportedUrl",
        status: "success",
        linkUrl: notebookUrl,
        showDownload: false
    });
    notifySuccess(cleanTitle, "url");
}

/**
 * Handler formats PDF et Markdown : capture via content script et upload.
 * @param {Object} ctx    - Contexte buildCaptureContext().
 * @param {string} format - "pdf" ou "md".
 */
async function handleContent(ctx, format) {
    const { finalNotebookId, cleanTitle, activeTab, intentNote, activeIndex } = ctx;

    // ═══ Pipelines PDF / Markdown : content script requis ═══
    notifyUI("STATUS_UPDATE", { i18nKey: "statusDomCapture", status: "info" });

    // CAPTURE_CONTENT : action distincte de START_CAPTURE (popup→background)
    // pour lever l'ambiguïté sur les deux flux de messagerie.
    const response = await browser.tabs.sendMessage(activeTab.id, {
        action: "CAPTURE_CONTENT",
        format: format,
        intentNote: intentNote ?? null,
        i18nLabels: {
            untitledDocument:       browser.i18n.getMessage('metaUntitledDocument'),
            captureHeader:          browser.i18n.getMessage('metaCaptureHeader'),
            authorPrefix:           browser.i18n.getMessage('metaAuthorPrefix'),
            sitePrefix:             browser.i18n.getMessage('metaSitePrefix'),
            datePrefix:             browser.i18n.getMessage('metaDatePrefix'),
            intentHeader:           browser.i18n.getMessage('intentHeader'),
            emailFromPrefix:        browser.i18n.getMessage('metaEmailFromPrefix'),
            emailToPrefix:          browser.i18n.getMessage('metaEmailToPrefix'),
            emailCcPrefix:          browser.i18n.getMessage('metaEmailCcPrefix'),
            emailDatePrefix:        browser.i18n.getMessage('metaEmailDatePrefix'),
            emailAttachmentsPrefix: browser.i18n.getMessage('metaEmailAttachmentsPrefix'),
            emailClientPrefix:      browser.i18n.getMessage('metaEmailClientPrefix'),
            emailCollapsedSingular: browser.i18n.getMessage('metaEmailCollapsedSingular'),
            emailCollapsedPlural:   browser.i18n.getMessage('metaEmailCollapsedPlural'),
            emailQuoteDedup:        browser.i18n.getMessage('metaEmailQuoteDedup')
        }
    });
    if (response?.status !== "SUCCESS") throw new Error("Erreur Content Script : " + response?.error);

    const resolvedCleanTitle = (typeof response.resolvedTitle === 'string' && response.resolvedTitle.trim())
        ? sanitizeFilenameTitle(response.resolvedTitle, cleanTitle, 100)
        : '';
    const effectiveTitle = resolvedCleanTitle || cleanTitle;

    const capturedData = response.payload;
    const capturedFormat = response.format || format;
    const isMarkdown = capturedFormat === "md" || capturedFormat === "md_rich";

    const saved = await saveCapture(capturedData, effectiveTitle, isMarkdown ? "md" : "pdf");

    if (isMarkdown) {
        notifyUI("STATUS_UPDATE", { i18nKey: "statusSendMarkdown", status: "info" });
        await addTextSource(finalNotebookId, effectiveTitle, capturedData, activeIndex);

        const notebookUrl = buildNotebookUrl(finalNotebookId);
        notifyUI("STATUS_UPDATE", {
            i18nKey: "statusImportedMarkdown",
            status: "success",
            linkUrl: notebookUrl,
            showDownload: saved,
            captureFormat: "md"
        });
        notifySuccess(effectiveTitle, capturedFormat);

    } else {
        notifyUI("STATUS_UPDATE", { i18nKey: "statusCheckQuota", status: "info" });

        if (capturedData.length > MAX_BASE64_SIZE_BYTES) {
            throw new Error("Upload refusé : Le fichier PDF dépasse la limite de 200 MB.");
        }

        notifyUI("STATUS_UPDATE", { i18nKey: "statusSendPdf", status: "info" });
        await uploadPersonalSource(finalNotebookId, capturedData, effectiveTitle, activeIndex);

        const notebookUrl = buildNotebookUrl(finalNotebookId);
        notifyUI("STATUS_UPDATE", {
            i18nKey: "statusImportedPdf",
            status: "success",
            linkUrl: notebookUrl,
            showDownload: saved,
            captureFormat: "pdf"
        });
        notifySuccess(effectiveTitle, capturedFormat);
    }
}

// ─── Orchestrateur ────────────────────────────────────────────────────────────

/**
 * Orchestre le workflow complet de capture et d'upload pour les formats
 * PDF, PDF Riche, PDF Images, Markdown, Markdown Riche, URL, Screenshot,
 * Screenshot Page entière, Import Direct et Google Drive.
 * Gère la création à la volée d'un carnet si notebookId === "CREATE_NEW".
 * Émet des STATUS_UPDATE vers la popup à chaque étape du pipeline.
 *
 * @param  {string}      targetNotebookId - ID du carnet cible, ou "CREATE_NEW".
 * @param  {string}      format           - Format d'import.
 * @param  {string|null} [intentNote]     - Annotation d'intention optionnelle (§8 AGENTS.md).
 * @param  {Object|null} [targetTab]      - Onglet cible résolu (optionnel).
 * @returns {Promise<void>}
 * @throws  {Error} - Si l'onglet actif est absent, le carnet introuvable, ou l'upload échoue.
 */
async function executeCaptureAndUploadWorkflow(targetNotebookId, format, intentNote = null, targetTab = null) {
    notifyUI("STATUS_UPDATE", { i18nKey: "statusFetchSession", status: "info" });
    const cookieString = await getPersonalAuthCookies();
    const activeIndex = await getActiveAuthuser();
    await fetchCSRFToken(cookieString, activeIndex);
    const ctx = await buildCaptureContext(targetNotebookId, intentNote, activeIndex, cookieString, targetTab);

    const PIPELINE = {
        screenshot:      () => handleScreenshot(ctx),
        screenshot_full: () => handleScreenshotFull(ctx),
        pdf_images:      () => handlePdfImages(ctx),
        direct:          () => handleDirect(ctx),
        drive:           () => handleDrive(ctx),
        url:             () => handleUrl(ctx),
    };
    if (PIPELINE[format]) {
        await PIPELINE[format]();
    } else {
        await handleContent(ctx, format); // pdf, pdf_rich, md, md_rich
    }
}