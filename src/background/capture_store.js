// capture_store.js : Persistance des captures et verrou anti-concurrent en browser.storage.session

// Garde synchrone immédiate (anti-double-clic) couplée à browser.storage.session (compatibilité Service Worker)
let capturePendingSync = false;
let captureStartTimeSync = 0;
const CAPTURE_LOCK_KEY = 'nwc_capture_lock';
const CAPTURE_TIMEOUT_MS = 240_000;

/**
 * Tente d'acquérir le verrou anti-capture concurrente (RAM synchrone + storage.session).
 * Réinitialise automatiquement tout verrou expiré (> 4 min).
 *
 * @returns {Promise<boolean>} true si le verrou est acquis, false si une capture est déjà active.
 */
export async function acquireCaptureLock() {
    const now = Date.now();
    if (capturePendingSync) {
        if (now - captureStartTimeSync <= CAPTURE_TIMEOUT_MS) {
            return false;
        }
        capturePendingSync = false;
        captureStartTimeSync = 0;
    }

    // Poser la garde synchrone immédiatement avant le premier await
    capturePendingSync = true;
    captureStartTimeSync = now;

    try {
        const stored = await browser.storage.session.get(CAPTURE_LOCK_KEY);
        const lock = stored[CAPTURE_LOCK_KEY];
        if (lock && lock.active && (now - (lock.ts || 0) <= CAPTURE_TIMEOUT_MS)) {
            capturePendingSync = false;
            captureStartTimeSync = 0;
            return false;
        }
        await browser.storage.session.set({
            [CAPTURE_LOCK_KEY]: { active: true, ts: now }
        });
    } catch {
        // Fallback transparent sur la garde synchrone si storage.session est indisponible
    }
    return true;
}

/**
 * Libère le verrou anti-capture concurrente (RAM + storage.session).
 * @returns {Promise<void>}
 */
export async function releaseCaptureLock() {
    capturePendingSync = false;
    captureStartTimeSync = 0;
    try {
        await browser.storage.session.remove(CAPTURE_LOCK_KEY);
    } catch {
        // Ignorer si storage.session est indisponible
    }
}

export function isCapturing() {
    if (capturePendingSync && (Date.now() - captureStartTimeSync > CAPTURE_TIMEOUT_MS)) {
        console.warn('[MC] Verrou de capture auto-réinitialisé après expiration du délai de 4 min.');
        capturePendingSync = false;
        captureStartTimeSync = 0;
    }
    return capturePendingSync;
}

export function setCapturing(val) {
    capturePendingSync = Boolean(val);
    captureStartTimeSync = capturePendingSync ? Date.now() : 0;
}

/**
 * Stocke une capture dans browser.storage.session pour survivre aux rechargements
 * de l'Event Page. TTL de 10 minutes pour éviter les fuites mémoire.
 * En cas de QuotaExceededError, purge l'ancienne capture et retourne false.
 *
 * @param {string|null} data     - Données de capture (base64 PDF ou texte MD).
 * @param {string|null} filename - Nom de fichier sans extension.
 * @param {string|null} format   - "pdf" ou "md".
 * @returns {Promise<boolean>}   - true si la capture a bien été sauvegardée.
 */
export async function saveCapture(data, filename, format) {
    try {
        await browser.storage.session.set({
            nwc_last_capture: { data, filename, format, ts: Date.now() }
        });
        return true;
    } catch (err) {
        console.warn('[MC] Impossible de sauvegarder la capture en session (quota possible) :', err.message);
        await clearCapture().catch(() => {});
        return false;
    }
}

/**
 * Récupère la dernière capture depuis browser.storage.session.
 * Retourne null si absente ou expirée (> 10 minutes).
 *
 * @returns {Promise<{data: string, filename: string, format: string}|null>}
 */
export async function getCapture() {
    const { nwc_last_capture } = await browser.storage.session.get('nwc_last_capture');
    if (!nwc_last_capture) return null;
    if (Date.now() - nwc_last_capture.ts > 10 * 60 * 1000) {
        await browser.storage.session.remove('nwc_last_capture');
        return null;
    }
    return nwc_last_capture;
}

/**
 * Efface la capture stockée en session.
 */
export async function clearCapture() {
    await browser.storage.session.remove('nwc_last_capture');
}
