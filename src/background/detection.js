// detection.js : Détection de types MIME et de fichiers importables

export const BINARY_MIME_PREFIXES = [
  'application/pdf',
  'audio/',
  'video/',
  'image/',
  'application/msword',
  'application/vnd.openxmlformats',
  'application/vnd.ms-',
  'application/epub'
];

/**
 * Types de fichiers supportés pour l'Import Direct.
 * Liste complète des formats acceptés par NotebookLM.
 * Mapping MIME type → { label, extension, category }
 */
export const DIRECT_IMPORT_TYPES = {
    // Documents
    'application/pdf': { label: 'PDF', ext: '.pdf', category: 'document' },
    'text/plain': { label: 'TXT', ext: '.txt', category: 'document' },
    'text/markdown': { label: 'MD', ext: '.md', category: 'document' },
    'text/csv': { label: 'CSV', ext: '.csv', category: 'document' },
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { label: 'DOCX', ext: '.docx', category: 'document' },
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': { label: 'PPTX', ext: '.pptx', category: 'document' },
    'application/epub+zip': { label: 'EPUB', ext: '.epub', category: 'document' },
    // Images
    'image/png': { label: 'PNG', ext: '.png', category: 'image' },
    'image/jpeg': { label: 'JPEG', ext: '.jpg', category: 'image' },
    'image/gif': { label: 'GIF', ext: '.gif', category: 'image' },
    'image/bmp': { label: 'BMP', ext: '.bmp', category: 'image' },
    'image/webp': { label: 'WebP', ext: '.webp', category: 'image' },
    'image/avif': { label: 'AVIF', ext: '.avif', category: 'image' },
    'image/tiff': { label: 'TIFF', ext: '.tiff', category: 'image' },
    'image/x-icon': { label: 'ICO', ext: '.ico', category: 'image' },
    'image/jp2': { label: 'JP2', ext: '.jp2', category: 'image' },
    'image/heic': { label: 'HEIC', ext: '.heic', category: 'image' },
    'image/heif': { label: 'HEIF', ext: '.heif', category: 'image' },
    // Audio
    'audio/mpeg': { label: 'MP3', ext: '.mp3', category: 'audio' },
    'audio/wav': { label: 'WAV', ext: '.wav', category: 'audio' },
    'audio/x-wav': { label: 'WAV', ext: '.wav', category: 'audio' },
    'audio/ogg': { label: 'OGG', ext: '.ogg', category: 'audio' },
    'audio/aac': { label: 'AAC', ext: '.aac', category: 'audio' },
    'audio/mp4': { label: 'M4A', ext: '.m4a', category: 'audio' },
    'audio/x-m4a': { label: 'M4A', ext: '.m4a', category: 'audio' },
    'audio/aiff': { label: 'AIFF', ext: '.aiff', category: 'audio' },
    'audio/x-aiff': { label: 'AIFF', ext: '.aiff', category: 'audio' },
    'audio/midi': { label: 'MIDI', ext: '.mid', category: 'audio' },
    'audio/x-midi': { label: 'MIDI', ext: '.mid', category: 'audio' },
    'audio/opus': { label: 'OPUS', ext: '.opus', category: 'audio' },
    'audio/amr': { label: 'AMR', ext: '.amr', category: 'audio' },
    'audio/x-ms-wma': { label: 'WMA', ext: '.wma', category: 'audio' },
    'audio/x-pn-realaudio': { label: 'RA', ext: '.ra', category: 'audio' },
    'audio/basic': { label: 'AU', ext: '.au', category: 'audio' },
    // Vidéo
    'video/mp4': { label: 'MP4', ext: '.mp4', category: 'video' },
    'video/mpeg': { label: 'MPEG', ext: '.mpeg', category: 'video' },
    'video/x-msvideo': { label: 'AVI', ext: '.avi', category: 'video' },
    'video/3gpp': { label: '3GP', ext: '.3gp', category: 'video' },
    'video/3gpp2': { label: '3G2', ext: '.3g2', category: 'video' },
};

/**
 * Devine le MIME type d'un fichier Drive hébergé à partir du titre de l'onglet Firefox.
 * Format attendu du titre : "nomfichier.ext - Google Drive".
 * Fallback à 'application/pdf' si l'extension est inconnue ou absente.
 *
 * @param  {string} title - Titre de l'onglet tel que retourné par tabs.query().
 * @returns {string}       - MIME type détecté (ex: 'image/png') ou 'application/pdf'.
 */
export function guessMimeFromTitle(title) {
    const EXTENSION_MAP = {
        'pdf': 'application/pdf', 'txt': 'text/plain', 'md': 'text/markdown',
        'csv': 'text/csv', 'epub': 'application/epub+zip',
        'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'png': 'image/png', 'jpg': 'image/jpeg', 'jpeg': 'image/jpeg',
        'gif': 'image/gif', 'webp': 'image/webp', 'svg': 'image/svg+xml',
        'mp3': 'audio/mpeg', 'wav': 'audio/wav', 'mp4': 'video/mp4',
    };
    const cleaned = title.replace(/\s*-\s*Google Drive\s*$/i, '').trim();
    const dotIndex = cleaned.lastIndexOf('.');
    if (dotIndex > 0) {
        const ext = cleaned.substring(dotIndex + 1).toLowerCase();
        if (EXTENSION_MAP[ext]) return EXTENSION_MAP[ext];
    }
    return 'application/pdf';
}

/**
 * Mapping extension → MIME type pour la détection par URL (fichiers locaux surtout).
 */
const EXT_TO_MIME = {
    // Documents
    'pdf': 'application/pdf', 'txt': 'text/plain', 'md': 'text/markdown',
    'csv': 'text/csv', 'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'epub': 'application/epub+zip',
    // Images
    'png': 'image/png', 'jpg': 'image/jpeg', 'jpeg': 'image/jpeg', 'jpe': 'image/jpeg',
    'gif': 'image/gif', 'bmp': 'image/bmp', 'webp': 'image/webp', 'avif': 'image/avif',
    'tif': 'image/tiff', 'tiff': 'image/tiff', 'ico': 'image/x-icon',
    'jp2': 'image/jp2', 'heic': 'image/heic', 'heif': 'image/heif',
    // Audio
    'mp3': 'audio/mpeg', 'wav': 'audio/wav', 'ogg': 'audio/ogg', 'aac': 'audio/aac',
    'm4a': 'audio/mp4', 'aif': 'audio/aiff', 'aifc': 'audio/aiff', 'aiff': 'audio/aiff',
    'mid': 'audio/midi', 'opus': 'audio/opus', 'amr': 'audio/amr', 'wma': 'audio/x-ms-wma',
    'ra': 'audio/x-pn-realaudio', 'ram': 'audio/x-pn-realaudio', 'au': 'audio/basic',
    'snd': 'audio/basic', 'cda': 'audio/mpeg',
    // Vidéo
    'mp4': 'video/mp4', 'mpeg': 'video/mpeg', 'avi': 'video/x-msvideo',
    '3gp': 'video/3gpp', '3g2': 'video/3gpp2',
};

/** Regex d'extensions pour la détection rapide par URL */
const SUPPORTED_EXT_REGEX = /\.(pdf|txt|md|docx|csv|pptx|epub|avif|bmp|gif|ico|jp2|png|webp|tif|tiff|heic|heif|jpe?g|3g2|3gp|aac|aif|aifc|aiff|amr|au|avi|cda|m4a|mid|mp3|mp4|mpeg|ogg|opus|ra|ram|snd|wav|wma)$/i;

/**
 * Vérifie si une URL cible une adresse locale, loopback ou une plage IP privée (protection SSRF).
 * Couvre IPv4 (127.0.0.0/8, 0.0.0.0, 10/8, 172.16/12, 192.168/16, 169.254/16)
 * et IPv6 (::1, ::, fe80::/10, fc00::/7, ::ffff:0:0/96).
 *
 * @param {string} urlStr - URL à analyser.
 * @returns {boolean} true si l'hôte est local, privé ou invalide.
 */
export function isLocalOrPrivateHost(urlStr) {
    try {
        const u = new URL(urlStr);
        const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
        if (!host) {
            return true;
        }
        if (
            host === 'localhost' ||
            host.endsWith('.localhost') ||
            host.endsWith('.local') ||
            /^0\./.test(host) ||
            /^127\./.test(host)
        ) {
            return true;
        }
        if (
            /^10\./.test(host) ||
            /^192\.168\./.test(host) ||
            /^169\.254\./.test(host) ||
            /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)
        ) {
            return true;
        }
        if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) {
            return true;
        }
        if (
            host === '::' ||
            host === '::1' ||
            /^(?:0+:){0,7}0*(?:0|1)$/.test(host) ||
            /^::ffff:/i.test(host) ||
            /^::(?:[0-9a-f]{1,4}:[0-9a-f]{1,4}|(?:\d+\.){3}\d+)$/i.test(host) ||
            /^f[cd][0-9a-f]{0,2}:/i.test(host) ||
            /^fe[89ab][0-9a-f]{0,1}:/i.test(host)
        ) {
            return true;
        }
        return false;
    } catch {
        return true;
    }
}

/**
 * Détecte si une URL pointe vers un fichier directement importable dans NotebookLM.
 * Combine l'analyse de l'extension URL (heuristique rapide) et une requête HEAD
 * pour confirmer le Content-Type réel. Retourne directImport: false pour toute
 * URL non HTTP(S) ou dont le type est non supporté.
 *
 * @param  {string} url - URL complète à analyser.
 * @returns {Promise<{directImport: boolean, mimeType?: string, label?: string, category?: string}>}
 */
export async function detectFileType(url) {
    if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
        return { directImport: false };
    }

    // 1. Heuristique rapide : extension URL
    let extMatch = null;
    try {
        const urlPath = new URL(url).pathname.toLowerCase();
        extMatch = urlPath.match(SUPPORTED_EXT_REGEX);
    } catch {
        return { directImport: false };
    }

    // 2. Pour les URLs HTTP(S) publiques, confirmer via HEAD request sans cookies (protection SSRF)
    let detectedMime = null;
    if (!isLocalOrPrivateHost(url)) {
        try {
            // ROB-5 & MAJ-SEC-1 : timeout de 5s + credentials omit + anti-redirection SSRF
            const headResp = await fetch(url, {
                method: 'HEAD',
                credentials: 'omit',
                redirect: 'follow',
                signal: AbortSignal.timeout(5000)
            });
            if (headResp.ok && (!headResp.url || !isLocalOrPrivateHost(headResp.url))) {
                const contentType = headResp.headers.get('content-type') || '';
                detectedMime = contentType.split(';')[0].trim().toLowerCase();
            }
        } catch (e) {
            console.warn('[MC] detectFileType — HEAD request échouée:', e.message);
        }
    }

    // 3. Tenter de résoudre à partir de l'extension si HEAD n'a rien donné
    if (!detectedMime && extMatch) {
        detectedMime = EXT_TO_MIME[extMatch[1].toLowerCase()];
    }

    // 4. Vérifier si le type est supporté
    if (detectedMime && DIRECT_IMPORT_TYPES[detectedMime]) {
        const typeInfo = DIRECT_IMPORT_TYPES[detectedMime];
        return {
            directImport: true,
            mimeType: detectedMime,
            label: typeInfo.label,
            category: typeInfo.category
        };
    }

    return { directImport: false };
}
