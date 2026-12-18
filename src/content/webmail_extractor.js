window.nwcwebmail = true;
// webmail_extractor.js — Extracteur DOM modulaire pour webmails (Gmail, Outlook Web, Roundcube, Zimbra Classic)
// Auteur : MTF Karukera
//
// PRINCIPES DIRECTEURS :
// 1. 100 % DOM pur (WYSIWYG) : capture uniquement les messages dépliés à l'écran,
//    sans jamais muter le DOM live ni émettre d'appel réseau vers le webmail.
// 2. Citations imbriquées — 3e voie (déduplication conditionnelle à perte zéro) :
//    - 1 seul message déplié : citations conservées à 100 %.
//    - Plusieurs messages dépliés : suppression uniquement des doublons vérifiés
//      déjà capturés au-dessus ; conservation intégrale sinon.
// 3. Repli transparent : retourne null hors webmail ou si aucun e-mail n'est ouvert,
//    laissant Readability.js prendre le relais à l'identique.

window.ClipperWebmailExtractor = {

  /** Sélecteur des conteneurs de citations imbriquées multi-clients. */
  QUOTE_SELECTOR: '.gmail_quote, .gmail_quote_container, #divRplyFwdMsg, blockquote[type="cite"], blockquote',

  /** Extensions courantes pour repérer les pièces jointes dans les interfaces webmail. */
  ATTACHMENT_EXT_REGEX: /\.(pdf|docx?|xlsx?|pptx?|csv|txt|zip|rar|7z|png|jpe?g|gif|webp|ics|eml|mp3|mp4)$/i,

  /**
   * Point d'entrée principal de l'extracteur webmail.
   * Parcourt le registre d'adaptateurs et retourne une structure canonique prête
   * pour ClipperSerializer, ou null si aucun e-mail ouvert n'est détecté.
   *
   * @param  {Object} [options={}]    - Options d'extraction ({ includeImages, convertImagesToDataUri }).
   * @param  {Object} [i18nLabels={}] - Libellés localisés transmis par le background.
   * @returns {Object|null}           - Données e-mail normalisées + contentFragment, ou null.
   */
  extract(options = {}, i18nLabels = {}) {
    try {
      const registry = [
        this._adapters.gmail,
        this._adapters.outlook,
        this._adapters.roundcube,
        this._adapters.zimbra
      ];

      for (const adapter of registry) {
        if (!adapter.detect(document, window.location)) continue;

        const raw = adapter.extract(this, document, window, options, i18nLabels);
        if (!raw || !Array.isArray(raw.messages) || raw.messages.length === 0) {
          continue;
        }

        // Application de la 3e voie : déduplication conditionnelle à perte zéro
        this._deduplicateQuotes(raw.messages, i18nLabels);

        // Assemblage du fragment DOM final propre
        const fragment = this._assembleEmailDom(raw, i18nLabels);
        const textLen = this._cleanText(fragment.textContent || '').length;
        const hasImages = Boolean(fragment.querySelector('img'));
        if (textLen === 0 && !hasImages) {
          continue;
        }

        return {
          provider: raw.provider,
          subject: raw.subject || i18nLabels.untitledDocument || 'Document sans titre',
          from: raw.from || null,
          to: raw.to || null,
          cc: raw.cc || null,
          date: raw.date || null,
          attachments: raw.attachments || [],
          collapsedCount: raw.collapsedCount || 0,
          contentFragment: fragment
        };
      }

      return null;
    } catch (err) {
      console.warn('[MC] WebmailExtractor fallback:', err && err.message ? err.message : String(err));
      return null;
    }
  },

  // =========================================================================
  // HELPERS COMMUNS (Nettoyage, Normalisation, Images same-origin, 3e voie)
  // =========================================================================

  /**
   * Nettoie une chaîne de texte (caractères invisibles et espaces multiples).
   *
   * @param  {string} str - Texte brut.
   * @returns {string}    - Texte normalisé.
   */
  _cleanText(str) {
    return String(str || '')
      .replace(/[\u00AD\u034F\u200B-\u200D\u2060\uFEFF\uE000-\uF8FF]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  },

  /**
   * Normalise un texte pour la comparaison sémantique de citations (3e voie).
   * Supprime les préfixes '>', les lignes d'attribution/en-tête de réponse,
   * les diacritiques et la ponctuation non alphanumérique.
   *
   * @param  {string} str - Texte brut d'un message ou d'une citation.
   * @returns {string}    - Empreinte textuelle normalisée.
   */
  _normalizeForCompare(str) {
    const lines = String(str || '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .split('\n');

    const keptLines = [];
    for (const rawLine of lines) {
      // Retirer les chevrons de citation et accents pour test uniforme
      const noChevron = rawLine.replace(/^(?:\s*>+\s*)+/, '').trim();
      if (!noChevron) continue;

      const asciiLine = noChevron
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();

      // Ignorer les lignes d'attribution (« Le ... a écrit : », « On ... wrote: ») et en-têtes inline
      if (/^(?:le\s+.{4,120}\s+a\s+ecrit\s*:|on\s+.{4,120}\s+wrote\s*:)$/i.test(asciiLine)) continue;
      if (/^(?:de|from|a|to|cc|date|sent|envoye|objet|subject)\s*:\s*/i.test(asciiLine)) continue;
      if (/^-{3,}.*-{3,}$/.test(asciiLine)) continue;

      keptLines.push(asciiLine);
    }

    return keptLines
      .join(' ')
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  },

  /**
   * Vérifie si un élément DOM et ses ancêtres directs sont visibles dans le document live (lecture seule).
   *
   * @param  {Element} el  - Élément DOM à tester.
   * @param  {Window}  win - Fenêtre propriétaire de l'élément.
   * @returns {boolean}    - true si visible.
   */
  _isElementVisible(el, win) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return false;
    if (el.closest('[hidden], [aria-hidden="true"]')) return false;

    const targetWin = win || (el.ownerDocument && el.ownerDocument.defaultView) || window;
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === Node.ELEMENT_NODE && depth < 15) {
      try {
        const style = targetWin.getComputedStyle(cur);
        if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) {
          return false;
        }
      } catch {
        // Ignorer si getComputedStyle échoue sur un nœud détaché ou cross-realm
      }
      if (cur.tagName && cur.tagName.toLowerCase() === 'body') break;
      cur = cur.parentElement;
      depth++;
    }
    return true;
  },

  /**
   * Identifie les pixels de tracking ou images parasites (cleardot, badges de sécurité, 1x1, SVG data URI).
   *
   * @param  {HTMLImageElement|null} liveImg  - Image dans le DOM live.
   * @param  {HTMLImageElement}      cloneImg - Image clonée.
   * @returns {boolean}                       - true si l'image doit être écartée.
   */
  _isTrackingOrNoiseImage(liveImg, cloneImg) {
    const rawSrc = (cloneImg.getAttribute('src') || cloneImg.getAttribute('data-src') || '').trim();
    const alt = (cloneImg.getAttribute('alt') || '').trim();

    if (/cleardot\.gif|spacer\.gif|saferwithgoogle|SWG_GShield|\/1x1\./i.test(rawSrc)) {
      return true;
    }
    if (rawSrc.startsWith('data:image/gif;base64,R0lGODlhAQAB') || /^data:image\/svg\+xml/i.test(rawSrc)) {
      return true;
    }
    if (/sécurité renforcée avec google|safer with google/i.test(alt)) {
      return true;
    }

    const attrW = parseInt(cloneImg.getAttribute('width'), 10);
    const attrH = parseInt(cloneImg.getAttribute('height'), 10);
    if ((!Number.isNaN(attrW) && attrW <= 2) || (!Number.isNaN(attrH) && attrH <= 2)) {
      return true;
    }

    const styleAttr = (cloneImg.getAttribute('style') || '').toLowerCase();
    if (/visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?(?:\s*;|$)/i.test(styleAttr)) {
      return true;
    }
    const styleW = styleAttr.match(/(?:^|;)\s*(?:max-)?width\s*:\s*([0-9.]+)\s*px/i);
    const styleH = styleAttr.match(/(?:^|;)\s*(?:max-)?height\s*:\s*([0-9.]+)\s*px/i);
    if ((styleW && parseFloat(styleW[1]) <= 2) || (styleH && parseFloat(styleH[1]) <= 2)) {
      return true;
    }

    if (liveImg && liveImg.complete) {
      if ((liveImg.naturalWidth > 0 && liveImg.naturalWidth <= 2) ||
          (liveImg.naturalHeight > 0 && liveImg.naturalHeight <= 2)) {
        return true;
      }
    }

    return false;
  },

  /**
   * Traite les images du corps de message sur le clone avant nettoyage :
   * - Écarte pixels de tracking et images parasites.
   * - En mode PDF Riche, convertit localement en data URI via <canvas> les images
   *   same-origin déjà chargées (évite d'exposer les cookies dans FETCH_IMAGE).
   * - En mode MD Riche, résout les URLs relatives contre ownerDoc.baseURI.
   *
   * @param  {Element}  liveRoot  - Racine DOM live.
   * @param  {Element}  cloneRoot - Racine DOM clonée.
   * @param  {Document} ownerDoc  - Document propriétaire de liveRoot (onglet ou iframe).
   * @param  {Object}   options   - Options ({ includeImages, convertImagesToDataUri }).
   * @returns {void}
   */
  _inlineSameOriginImages(liveRoot, cloneRoot, ownerDoc, options) {
    const includeImages = options.includeImages !== false;
    const convertImagesToDataUri = options.convertImagesToDataUri !== false;

    const liveImgs = Array.from(liveRoot.querySelectorAll('img'));
    const cloneImgs = Array.from(cloneRoot.querySelectorAll('img'));
    const baseHref = ownerDoc.baseURI || (ownerDoc.location && ownerDoc.location.href) || window.location.href;
    const origin = ownerDoc.location ? ownerDoc.location.origin : window.location.origin;

    for (let i = 0; i < cloneImgs.length; i++) {
      const cloneImg = cloneImgs[i];
      const liveImg = i < liveImgs.length ? liveImgs[i] : null;

      if (this._isTrackingOrNoiseImage(liveImg, cloneImg)) {
        cloneImg.remove();
        continue;
      }

      if (!includeImages) {
        cloneImg.remove();
        continue;
      }

      const rawSrc = (cloneImg.getAttribute('src') || '').trim();
      const dataSrc = (cloneImg.getAttribute('data-src') || '').trim();
      const src = (rawSrc && !rawSrc.startsWith('data:image/gif')) ? rawSrc : (dataSrc || rawSrc);

      if (!src) {
        cloneImg.remove();
        continue;
      }

      // Déjà en data URI : conserver tel quel
      if (src.startsWith('data:')) {
        continue;
      }

      let absUrlObj = null;
      try {
        absUrlObj = new URL(src, baseHref);
      } catch {
        cloneImg.remove();
        continue;
      }

      if (convertImagesToDataUri) {
        const isSameOrigin = (absUrlObj.origin === origin) || src.startsWith('blob:');
        if (isSameOrigin && liveImg && liveImg.complete && liveImg.naturalWidth > 2 && liveImg.naturalHeight > 2) {
          try {
            const maxDim = 1600;
            let drawW = liveImg.naturalWidth;
            let drawH = liveImg.naturalHeight;
            if (Math.max(drawW, drawH) > maxDim) {
              const ratio = maxDim / Math.max(drawW, drawH);
              drawW = Math.max(1, Math.round(drawW * ratio));
              drawH = Math.max(1, Math.round(drawH * ratio));
            }

            const canvas = document.createElement('canvas');
            canvas.width = drawW;
            canvas.height = drawH;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.drawImage(liveImg, 0, 0, drawW, drawH);
              const mime = (drawW * drawH > 160000) ? 'image/jpeg' : 'image/png';
              const dataUri = mime === 'image/jpeg'
                ? canvas.toDataURL('image/jpeg', 0.88)
                : canvas.toDataURL('image/png');

              if (dataUri && dataUri.startsWith('data:image/')) {
                cloneImg.setAttribute('src', dataUri);
                cloneImg.setAttribute('width', String(drawW));
                cloneImg.setAttribute('height', String(drawH));
                cloneImg.removeAttribute('srcset');
                cloneImg.removeAttribute('loading');
                cloneImg.removeAttribute('data-src');
                continue;
              }
            }
          } catch {
            // Repli silencieux sur l'URL absolue si le canvas est teinté (CORS)
          }
        }
      }

      // Conserver une URL HTTP(S) absolue propre (pour md_rich ou fallback FETCH_IMAGE)
      if (/^https?:\/\//i.test(absUrlObj.href)) {
        cloneImg.setAttribute('src', absUrlObj.href);
        cloneImg.removeAttribute('srcset');
      } else {
        cloneImg.remove();
      }
    }
  },

  /**
   * Supprime les attributs événementiels inline (on*) et schémas/data URI risqués
   * (javascript:, vbscript:, data:image/svg+xml) sur un arbre DOM cloné avant importNode().
   *
   * @param  {Element} root - Élément racine cloné.
   * @returns {void}
   */
  _stripEventHandlersAndUnsafeData(root) {
    if (!root || root.nodeType !== Node.ELEMENT_NODE) return;
    const cleanEl = (el) => {
      if (!el || el.nodeType !== Node.ELEMENT_NODE) return;
      if (el.attributes) {
        Array.from(el.attributes).forEach(attr => {
          const name = (attr.name || '').toLowerCase();
          const val = String(attr.value || '').trim();
          if (name.startsWith('on')) {
            el.removeAttribute(attr.name);
            return;
          }
          if ((name === 'href' || name === 'src' || name === 'action' || name === 'xlink:href') &&
              /^(?:javascript|vbscript):/i.test(val)) {
            el.removeAttribute(attr.name);
            return;
          }
          if (name === 'src' && /^data:image\/svg\+xml/i.test(val)) {
            el.removeAttribute(attr.name);
          }
        });
      }
      if (el.childNodes && el.childNodes.length > 0) {
        Array.from(el.childNodes).forEach(cleanEl);
      }
    };
    cleanEl(root);
  },

  /**
   * Supprime les caractères invisibles de préheader (soft hyphens, joiners hors ZWJ \u200D
   * afin de préserver les emojis composés) et les glyphes PUA dans tous les nœuds texte.
   *
   * @param  {Element} root - Élément racine cloné.
   * @returns {void}
   */
  _stripInvisibleTextNodes(root) {
    if (!root || !root.childNodes) return;
    const stripRegex = /[\u00AD\u034F\u200B\u200C\u2060\uFEFF\uE000-\uF8FF]/g;
    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const txt = node.textContent || '';
        const cleaned = txt.replace(stripRegex, '');
        if (cleaned !== txt) {
          node.textContent = cleaned;
        }
        return;
      }
      if (node.childNodes && node.childNodes.length > 0) {
        Array.from(node.childNodes).forEach(walk);
      }
    };
    walk(root);
  },

  /**
   * Déplie les tables HTML de mise en page (newsletters, tickets helpdesk) tout en
   * préservant les vrais tableaux de données (factures, devis, grilles avec <th>).
   *
   * @param  {Element} cloneRoot - Clone du corps de message.
   * @returns {void}
   */
  _unwrapLayoutTables(cloneRoot) {
    if (!cloneRoot) return;
    const tables = Array.from(cloneRoot.querySelectorAll('table'));
    if (tables.length === 0) return;

    const ownerDoc = cloneRoot.ownerDocument || document;
    const layoutTables = new Set();

    // Identifier toutes les tables de mise en page avant toute mutation DOM
    for (const tbl of tables) {
      const directRows = Array.from(tbl.querySelectorAll('tr')).filter(tr => tr.closest('table') === tbl);
      const hasTh = directRows.some(r =>
        Array.from(r.querySelectorAll('th, td'))
          .filter(c => c.closest('tr') === r)
          .some(c => c.tagName && c.tagName.toLowerCase() === 'th')
      );
      const hasNestedTable = tbl.querySelector('table') !== null;
      const role = (tbl.getAttribute('role') || '').trim().toLowerCase();
      const isPresentation = role === 'presentation' || role === 'none';

      let maxNonEmptyCols = 0;
      let hasLongCell = false;
      for (const r of directRows) {
        const directCells = Array.from(r.querySelectorAll('th, td')).filter(c => c.closest('tr') === r);
        let nonEmptyCount = 0;
        for (const cell of directCells) {
          const cellText = this._cleanText(cell.textContent || '');
          if (cellText.length > 220) hasLongCell = true;
          if (cellText.length > 0 || cell.querySelector('img')) {
            nonEmptyCount++;
          }
        }
        if (nonEmptyCount > maxNonEmptyCols) {
          maxNonEmptyCols = nonEmptyCount;
        }
      }

      const hasProseBlocks = tbl.querySelector('p, h1, h2, h3, h4, h5, h6, blockquote, ul, ol, hr, article, section') !== null;

      if (isPresentation || (!hasTh && (hasNestedTable || directRows.length <= 1 || maxNonEmptyCols <= 1 || hasProseBlocks || hasLongCell))) {
        layoutTables.add(tbl);
      }
    }

    // Déplier de l'intérieur vers l'extérieur pour préserver l'ordre de lecture et les vraies tables internes
    for (let i = tables.length - 1; i >= 0; i--) {
      const tbl = tables[i];
      if (!layoutTables.has(tbl) || !tbl.parentNode) continue;

      const directRows = Array.from(tbl.querySelectorAll('tr')).filter(tr => tr.closest('table') === tbl);
      const wrapper = ownerDoc.createElement('div');
      wrapper.className = 'clipper-layout-unwrapped';

      for (const r of directRows) {
        const directCells = Array.from(r.querySelectorAll('th, td')).filter(c => c.closest('tr') === r);
        for (const cell of directCells) {
          const hasContent = this._cleanText(cell.textContent || '').length > 0 ||
                             Boolean(cell.querySelector('img, table'));
          if (!hasContent) continue;

          const cellDiv = ownerDoc.createElement('div');
          Array.from(cell.childNodes).forEach(ch => cellDiv.appendChild(ch));
          wrapper.appendChild(cellDiv);
        }
      }

      if (wrapper.childNodes.length > 0) {
        tbl.replaceWith(wrapper);
      } else {
        tbl.remove();
      }
    }
  },

  /**
   * Nettoie un clone du corps d'e-mail (scripts, attributs on*, éditeurs brouillons,
   * barres d'outils, éléments masqués hors citations, tables de mise en page imbriquées).
   *
   * @param  {Element}  liveRoot  - Élément source live.
   * @param  {Element}  cloneRoot - Élément cloné (muté in-place).
   * @param  {Document} ownerDoc  - Document propriétaire de liveRoot.
   * @param  {Object}   options   - Options de capture.
   * @returns {Element}           - Le clone nettoyé.
   */
  _cleanMessageBody(liveRoot, cloneRoot, ownerDoc, options) {
    // Purger attributs on* et URLs dangereuses avant tout traitement d'image ou importNode
    this._stripEventHandlersAndUnsafeData(cloneRoot);

    // Traiter les images tant que liveRoot et cloneRoot sont en correspondance 1:1
    this._inlineSameOriginImages(liveRoot, cloneRoot, ownerDoc, options);

    const NOISE_SELECTORS = [
      'script', 'noscript', 'style', 'link', 'meta', 'iframe', 'svg', 'canvas',
      'video', 'audio', 'object', 'embed', 'input', 'select', 'textarea', 'button', 'form',
      '[role="toolbar"]', '[role="menu"]', '[role="menubar"]', '[role="tooltip"]', '[role="textbox"]',
      '[contenteditable="true"]', '[aria-hidden="true"]', '[hidden]',
      '.ajR', '.yj6qo', '.aQH',
      '[data-testid*="copilot" i]', '[data-testid*="suggestion" i]'
    ];

    NOISE_SELECTORS.forEach(sel => {
      try {
        cloneRoot.querySelectorAll(sel).forEach(el => el.remove());
      } catch {
        // Sélecteur non supporté ignoré
      }
    });

    // Supprimer les blocs masqués en CSS inline, sauf s'ils portent ou contiennent une citation
    cloneRoot.querySelectorAll('[style]').forEach(el => {
      const styleAttr = el.getAttribute('style') || '';
      if (/display\s*:\s*none/i.test(styleAttr)) {
        if (!el.matches(this.QUOTE_SELECTOR) && !el.querySelector(this.QUOTE_SELECTOR)) {
          el.remove();
        }
      }
    });

    // Nettoyer les caractères invisibles / PUA puis déplier les tables de mise en page imbriquées
    this._stripInvisibleTextNodes(cloneRoot);
    this._unwrapLayoutTables(cloneRoot);

    // Supprimer les tableaux résiduels purement vides (sans texte ni image)
    cloneRoot.querySelectorAll('table').forEach(tbl => {
      if (this._cleanText(tbl.textContent || '').length === 0 && !tbl.querySelector('img')) {
        tbl.remove();
      }
    });

    return cloneRoot;
  },

  /**
   * Retire le masquage CSS éventuel (display:none / hidden) sur un bloc de citation cloné
   * afin qu'une citation repliée mais pertinente reste exploitable par PDF/MD.
   *
   * @param  {Element} el - Nœud de citation cloné.
   * @returns {void}
   */
  _revealQuoteClone(el) {
    if (!el) return;
    el.removeAttribute('hidden');
    if (el.hasAttribute('style')) {
      const cleaned = (el.getAttribute('style') || '').replace(/display\s*:\s*none\s*;?/gi, '').trim();
      if (cleaned) el.setAttribute('style', cleaned);
      else el.removeAttribute('style');
    }
    el.querySelectorAll('[style], [hidden]').forEach(child => {
      child.removeAttribute('hidden');
      if (child.hasAttribute('style')) {
        const cleaned = (child.getAttribute('style') || '').replace(/display\s*:\s*none\s*;?/gi, '').trim();
        if (cleaned) child.setAttribute('style', cleaned);
        else child.removeAttribute('style');
      }
    });
  },

  /**
   * Évalue si une citation normalisée est déjà couverte par un message capturé au-dessus.
   * Double critère : correspondance directe de sous-chaîne OU couverture lexicale >= 70 %
   * accompagnée d'un préfixe significatif de 60 caractères (protège les réponses annotées inline).
   *
   * @param  {string}   qNorm          - Texte normalisé de la citation candidate.
   * @param  {string[]} seenNormalized - Empreintes des messages précédents.
   * @returns {boolean}                - true si doublon vérifié.
   */
  _isQuoteDuplicate(qNorm, seenNormalized) {
    if (!qNorm || qNorm.length < 30 || seenNormalized.length === 0) {
      return false;
    }

    for (const prev of seenNormalized) {
      if (!prev || prev.length < 30) continue;
      if (qNorm === prev || prev.includes(qNorm) ||
          (qNorm.includes(prev) && prev.length >= 60 && prev.length >= qNorm.length * 0.65)) {
        return true;
      }
    }

    const seenConcat = seenNormalized.join(' ');
    const tokens = qNorm.split(' ').filter(tok => tok.length >= 4);
    if (tokens.length < 5) return false;

    let matched = 0;
    for (const tok of tokens) {
      if (seenConcat.includes(tok)) matched++;
    }
    const coverage = matched / tokens.length;
    if (coverage < 0.70) return false;

    const qPrefix = qNorm.slice(0, 60);
    for (const prev of seenNormalized) {
      if (!prev || prev.length < 40) continue;
      const prevPrefix = prev.slice(0, 60);
      if ((qPrefix.length >= 40 && prev.includes(qPrefix)) ||
          (prevPrefix.length >= 40 && qNorm.includes(prevPrefix))) {
        return true;
      }
    }

    return false;
  },

  /**
   * Extrait le texte d'un corps cloné en excluant ses nœuds de citation,
   * pour enregistrer l'empreinte propre d'un message avant analyse des suivants.
   *
   * @param  {Element} bodyClone - Clone du corps de message.
   * @returns {string}           - Texte normalisé hors citations.
   */
  _extractNonQuoteText(bodyClone) {
    const temp = bodyClone.cloneNode(true);
    temp.querySelectorAll(this.QUOTE_SELECTOR).forEach(q => q.remove());
    return this._normalizeForCompare(temp.textContent || '');
  },

  /**
   * 3e voie — Déduplication conditionnelle à perte zéro des citations imbriquées.
   * - Message 0 : conserve 100 % des citations (révèle même les .gmail_quote masquées).
   * - Messages >= 1 : remplace uniquement les citations déjà couvertes par un message
   *   précédent par une mention sobre WinAnsi-safe ; conserve tout le reste intact.
   *
   * @param  {Array<Object>} messages   - Liste ordonnée des messages dépliés.
   * @param  {Object}        i18nLabels - Libellés localisés.
   * @returns {void}
   */
  _deduplicateQuotes(messages, i18nLabels = {}) {
    const dedupLabel = i18nLabels.emailQuoteDedup || '[Citation du message précédent déjà incluse ci-dessus]';
    const seenNormalized = [];

    for (let i = 0; i < messages.length; i++) {
      const bodyClone = messages[i].bodyClone;
      if (!bodyClone) continue;

      if (i === 0) {
        // Un seul message (ou premier d'un fil) : ne jamais supprimer, révéler les citations repliées
        bodyClone.querySelectorAll('.gmail_quote, .gmail_quote_container, .h5, #divRplyFwdMsg, blockquote')
          .forEach(el => this._revealQuoteClone(el));

        const ownNorm = this._extractNonQuoteText(bodyClone);
        const fullNorm = this._normalizeForCompare(bodyClone.textContent || '');
        if (ownNorm.length >= 20) seenNormalized.push(ownNorm);
        if (fullNorm.length >= 20 && fullNorm !== ownNorm) seenNormalized.push(fullNorm);
        continue;
      }

      // Collecter uniquement les conteneurs de citations de premier niveau
      const allQuoteNodes = Array.from(bodyClone.querySelectorAll(this.QUOTE_SELECTOR));
      const topLevelQuotes = allQuoteNodes.filter(node => {
        const parentQuote = node.parentElement ? node.parentElement.closest(this.QUOTE_SELECTOR) : null;
        return !parentQuote || !bodyClone.contains(parentQuote);
      });

      for (const qNode of topLevelQuotes) {
        if (!bodyClone.contains(qNode)) continue;

        // Cas Outlook : #divRplyFwdMsg peut contenir uniquement la barre d'en-tête suivie du corps dans le frère suivant
        let pairedNextSibling = null;
        let evalText = qNode.textContent || '';
        if (qNode.id === 'divRplyFwdMsg') {
          const nextSib = qNode.nextElementSibling;
          if (nextSib && nextSib.id !== 'divRplyFwdMsg' &&
              !nextSib.matches(this.QUOTE_SELECTOR) &&
              this._cleanText(evalText).length < 240) {
            const sibText = nextSib.textContent || '';
            if (this._cleanText(sibText).length > 30) {
              pairedNextSibling = nextSib;
              evalText = `${evalText}\n${sibText}`;
            }
          }
        }

        const qNorm = this._normalizeForCompare(evalText);
        if (this._isQuoteDuplicate(qNorm, seenNormalized)) {
          // Retirer une éventuelle ligne d'attribution isolée immédiatement au-dessus
          const prevSib = qNode.previousElementSibling;
          if (prevSib && (
            prevSib.matches('.gmail_attr, .moz-cite-prefix') ||
            (/(?:ecrit|wrote)\s*:\s*$/i.test(this._cleanText(prevSib.textContent || '')
              .normalize('NFD').replace(/[\u0300-\u036f]/g, '')) &&
             this._cleanText(prevSib.textContent || '').length < 200)
          )) {
            prevSib.remove();
          }

          if (pairedNextSibling) {
            pairedNextSibling.remove();
          }

          const notice = document.createElement('p');
          const em = document.createElement('em');
          em.textContent = dedupLabel;
          notice.appendChild(em);
          qNode.replaceWith(notice);
        } else {
          this._revealQuoteClone(qNode);
        }
      }

      const ownNorm = this._extractNonQuoteText(bodyClone);
      const finalNorm = this._normalizeForCompare(bodyClone.textContent || '');
      if (ownNorm.length >= 20) seenNormalized.push(ownNorm);
      if (finalNorm.length >= 20 && finalNorm !== ownNorm) seenNormalized.push(finalNorm);
    }
  },

  /**
   * Assemble le fragment DOM sémantique final prêt à être inséré dans ClipperSerializer.
   *
   * @param  {Object}           raw        - Résultat brut de l'adaptateur webmail.
   * @param  {Object}           i18nLabels - Libellés localisés.
   * @returns {HTMLDivElement}             - Conteneur DOM autonome de l'e-mail / du fil.
   */
  _assembleEmailDom(raw, i18nLabels = {}) {
    const root = document.createElement('div');
    root.className = 'clipper-webmail-content';

    if (raw.collapsedCount > 0) {
      const singular = i18nLabels.emailCollapsedSingular ||
        'Note : 1 message précédent était replié lors de la capture.';
      const pluralTpl = i18nLabels.emailCollapsedPlural ||
        'Note : {count} messages précédents étaient repliés lors de la capture.';
      const text = raw.collapsedCount === 1
        ? singular
        : pluralTpl.replace('{count}', String(raw.collapsedCount));

      const noteP = document.createElement('p');
      const noteEm = document.createElement('em');
      noteEm.textContent = text;
      noteP.appendChild(noteEm);
      root.appendChild(noteP);
      root.appendChild(document.createElement('hr'));
    }

    const appendMetaLine = (prefix, value) => {
      if (!value) return;
      const p = document.createElement('p');
      const strong = document.createElement('strong');
      strong.textContent = `${prefix} `;
      p.appendChild(strong);
      p.appendChild(document.createTextNode(value));
      root.appendChild(p);
    };

    const isThread = raw.messages.length > 1;
    raw.messages.forEach((msg, idx) => {
      if (isThread) {
        if (idx > 0) {
          root.appendChild(document.createElement('hr'));
        }
        const headingParts = [msg.author || msg.email, msg.date].filter(Boolean);
        if (headingParts.length > 0) {
          const h3 = document.createElement('h3');
          h3.textContent = headingParts.join(' - ');
          root.appendChild(h3);
        }
        appendMetaLine(i18nLabels.emailToPrefix || 'À :', msg.to);
        appendMetaLine(i18nLabels.emailCcPrefix || 'Cc :', msg.cc);
      }

      if (msg.bodyClone) {
        Array.from(msg.bodyClone.childNodes).forEach(child => {
          root.appendChild(child);
        });
      }
    });

    return root;
  },

  /**
   * Formate une liste dédupliquée de chaînes d'en-tête.
   *
   * @param  {string[]} items - Chaînes brutes.
   * @returns {string[]}        - Chaînes nettoyées et uniques.
   */
  _uniqueStrings(items) {
    const seen = new Set();
    const out = [];
    for (const item of items) {
      const cleaned = this._cleanText(item);
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cleaned);
    }
    return out;
  },

  // =========================================================================
  // REGISTRE DES ADAPTATEURS WEBMAIL (Gmail, Outlook Web, Roundcube, Zimbra)
  // =========================================================================

  _adapters: {

    // -----------------------------------------------------------------------
    // 1. GMAIL (mail.google.com)
    // -----------------------------------------------------------------------
    gmail: {
      detect(doc, loc) {
        return loc && loc.hostname === 'mail.google.com';
      },

      extract(core, doc, win, options, i18nLabels) {
        const main = doc.querySelector('[role="main"]');
        if (!main) return null;

        // Repérer les messages dépliés via [data-message-id] ou [role="listitem"] contenant un corps .a3s visible
        const rawContainers = Array.from(main.querySelectorAll('[data-message-id]'));
        const candidates = rawContainers.length > 0
          ? rawContainers
          : Array.from(main.querySelectorAll('[role="listitem"]'));

        const expandedEntries = [];
        const seenBodies = new Set();

        for (const container of candidates) {
          const bodies = Array.from(container.querySelectorAll('.a3s')).filter(b => {
            if (seenBodies.has(b)) return false;
            if (!core._isElementVisible(b, win)) return false;
            if (b.isContentEditable || b.closest('[contenteditable="true"], [role="textbox"]')) return false;
            // Exclure les snippets d'aperçu replié (.kv / .kQ)
            if (b.closest('.kv, .kQ')) return false;
            return true;
          });

          if (bodies.length === 0) continue;
          const bodyEl = bodies[0];
          seenBodies.add(bodyEl);
          expandedEntries.push({ container, bodyEl });
        }

        if (expandedEntries.length === 0) {
          return null;
        }

        // Compter les messages repliés visibles sans sur-compter
        let collapsedCount = 0;
        const expandedContainers = new Set(expandedEntries.map(e => e.container));
        const listItems = Array.from(main.querySelectorAll('[role="listitem"]'));
        for (const li of listItems) {
          if (expandedContainers.has(li)) continue;
          const hasExpandedChild = expandedEntries.some(e => li.contains(e.container) || li.contains(e.bodyEl));
          if (hasExpandedChild) continue;
          if (core._isElementVisible(li, win)) {
            collapsedCount++;
          }
        }

        // Ajouter le compteur de messages super-repliés (.adx) s'il est visible et hors listitem déjà compté
        main.querySelectorAll('.adx').forEach(adx => {
          if (!core._isElementVisible(adx, win)) return;
          const numMatch = core._cleanText(adx.textContent || '').match(/^\d+$/);
          if (numMatch) {
            collapsedCount += parseInt(numMatch[0], 10);
          }
        });

        // Extraction du véritable Objet
        let subject = '';
        const subjectNode = main.querySelector('h2.hP') || main.querySelector('h2');
        if (subjectNode) {
          const subjClone = subjectNode.cloneNode(true);
          subjClone.querySelectorAll('.hN, .hO, button, [role="button"], [aria-hidden="true"]').forEach(n => n.remove());
          subject = core._cleanText(subjClone.textContent || '');
        }
        if (!subject) {
          subject = core._cleanText((doc.title || '').replace(/\s*-\s*[^@\s]+@[^-\s]+\s*-\s*Gmail\s*$/i, '')) ||
                    i18nLabels.untitledDocument || 'Document sans titre';
        }

        // Extraction de chaque message déplié et de ses métadonnées
        const messages = [];
        const allAttachments = [];

        for (const { container, bodyEl } of expandedEntries) {
          // Expéditeur
          let author = '';
          let email = '';
          const senderEl = container.querySelector('span.gD[email], .gD, [email]');
          if (senderEl) {
            const rawName = core._cleanText(senderEl.getAttribute('name') || senderEl.textContent || '');
            const rawEmail = core._cleanText(senderEl.getAttribute('email') || '');
            email = rawEmail;
            author = (rawName && rawEmail && rawName !== rawEmail)
              ? `${rawName} <${rawEmail}>`
              : (rawName || rawEmail);
          }

          // Destinataires
          const recipientList = [];
          container.querySelectorAll('[email]').forEach(el => {
            if (el.closest('.a3s')) return;
            const addr = core._cleanText(el.getAttribute('email') || '');
            const name = core._cleanText(el.getAttribute('name') || el.textContent || '');
            if (!addr || (email && addr.toLowerCase() === email.toLowerCase())) return;
            recipientList.push(name && name !== addr ? `${name} <${addr}>` : addr);
          });
          let to = core._uniqueStrings(recipientList).join(', ');
          if (!to) {
            const hb = container.querySelector('.hb');
            if (hb) {
              const hbClone = hb.cloneNode(true);
              hbClone.querySelectorAll('button, [role="button"], svg').forEach(n => n.remove());
              to = core._cleanText(hbClone.textContent || '').replace(/^(?:à|to)\s+/i, '');
            }
          }

          // Date
          let msgDate = '';
          const dateEl = container.querySelector('span.g3, .g3');
          if (dateEl) {
            msgDate = core._cleanText(dateEl.getAttribute('title') || dateEl.textContent || '');
          }

          // Pièces jointes du message : cascade stricte pour éviter le texte verbeux des cartes
          const msgAttachments = [];
          container.querySelectorAll('[download_url]').forEach(el => {
            const dl = el.getAttribute('download_url') || '';
            const idxFirst = dl.indexOf(':');
            const idxHttp = dl.indexOf(':http');
            if (idxFirst > 0 && idxHttp > idxFirst) {
              let rawName = dl.slice(idxFirst + 1, idxHttp);
              try { rawName = decodeURIComponent(rawName); } catch { /* garder brut */ }
              if (rawName) msgAttachments.push(rawName);
            }
          });
          if (msgAttachments.length === 0) {
            container.querySelectorAll('.aV3').forEach(el => {
              if (el.closest('.a3s')) return;
              const txt = core._cleanText(el.textContent || '');
              if (txt && !/safer with google|sécurité renforcée/i.test(txt)) {
                msgAttachments.push(txt);
              }
            });
          }
          if (msgAttachments.length === 0) {
            container.querySelectorAll('a[href*="view=att"]').forEach(el => {
              if (el.closest('.a3s')) return;
              const txt = core._cleanText(el.getAttribute('aria-label') || el.getAttribute('data-tooltip') || '')
                .replace(/^(?:Prévisualiser la pièce jointe|Preview attachment)\s+/i, '');
              if (txt && !/safer with google|sécurité renforcée/i.test(txt)) {
                msgAttachments.push(txt);
              }
            });
          }
          core._uniqueStrings(msgAttachments).forEach(name => allAttachments.push(name));

          // Clonage et nettoyage du corps
          const bodyClone = bodyEl.cloneNode(true);
          core._cleanMessageBody(bodyEl, bodyClone, doc, options);

          messages.push({
            author,
            email,
            to,
            date: msgDate,
            bodyClone
          });
        }

        const firstMsg = messages[0];
        const lastMsg = messages[messages.length - 1];
        const globalFrom = messages.length === 1
          ? (firstMsg.author || firstMsg.email || null)
          : (core._uniqueStrings(messages.map(m => m.author || m.email)).join(', ') || null);
        const globalDate = (messages.length > 1 && firstMsg.date && lastMsg.date && firstMsg.date !== lastMsg.date)
          ? `${firstMsg.date} -> ${lastMsg.date}`
          : (lastMsg.date || firstMsg.date || null);

        return {
          provider: 'Gmail',
          subject,
          from: globalFrom,
          to: firstMsg.to || null,
          cc: null,
          date: globalDate,
          attachments: core._uniqueStrings(allAttachments),
          collapsedCount,
          messages
        };
      }
    },

    // -----------------------------------------------------------------------
    // 2. OUTLOOK WEB (outlook.cloud.microsoft / office / office365 / live)
    //    100 % indépendant de la langue (aucun sélecteur aria-label localisé)
    // -----------------------------------------------------------------------
    outlook: {
      detect(doc, loc) {
        return Boolean(loc && /^outlook\.(cloud\.microsoft|office\.com|office365\.com|live\.com)$/i.test(loc.hostname));
      },

      extract(core, doc, win, options, i18nLabels) {
        const readingPane = doc.querySelector(
          '#ConversationReadingPaneContainer, [data-app-section="ReadingPane"], .ReadingPaneContents, [role="main"]'
        ) || doc.body;
        if (!readingPane) return null;

        const rawBodies = Array.from(
          readingPane.querySelectorAll('[role="document"], div[id^="UniqueMessageBody"]')
        );

        const bodyElements = rawBodies.filter(el => {
          if (!core._isElementVisible(el, win)) return false;
          if (el.isContentEditable || el.closest('[contenteditable="true"]')) return false;
          // Éviter le double-comptage lorsqu'un [role="document"] englobe un UniqueMessageBody
          if (el.getAttribute('role') === 'document' && el.querySelector('div[id^="UniqueMessageBody"]')) {
            return false;
          }
          const hasParentBody = rawBodies.some(other => other !== el && other.contains(el) &&
            !(other.getAttribute('role') === 'document' && el.id && el.id.startsWith('UniqueMessageBody')));
          if (hasParentBody) return false;
          return core._cleanText(el.textContent || '').length > 0 || Boolean(el.querySelector('img'));
        });

        if (bodyElements.length === 0) {
          return null;
        }

        // Objet du message (IDs sémantiques outlook.cloud.microsoft, 100 % indépendant de la langue)
        let subject = '';
        const subjectIdCandidates = readingPane.querySelectorAll('[id^="CONV_"][id$="_SUBJECT"], [id$="_SUBJECT"]');
        for (const cand of subjectIdCandidates) {
          if (!core._isElementVisible(cand, win)) continue;
          if (bodyElements.some(b => b.contains(cand))) continue;
          const txt = core._cleanText(cand.getAttribute('title') || cand.textContent || '');
          if (txt.length >= 1) {
            subject = txt;
            break;
          }
        }
        if (!subject) {
          const fallbackCandidates = readingPane.querySelectorAll(
            '[data-testid="message-subject"], [data-app-section="ConversationContainer"] [role="heading"], [role="heading"][aria-level="2"], h1'
          );
          for (const cand of fallbackCandidates) {
            if (!core._isElementVisible(cand, win)) continue;
            if (bodyElements.some(b => b.contains(cand))) continue;
            if (/^MSG_/i.test(cand.id || '')) continue;
            if (cand.closest('[data-message-id], [aria-expanded="true"]')) continue;
            const txt = core._cleanText(cand.textContent || '');
            if (txt.length >= 2 && !txt.includes('@')) {
              subject = txt;
              break;
            }
          }
        }
        if (!subject) {
          const docTitle = core._cleanText(doc.title || '');
          if (docTitle && !/^(Mail|Courrier|E-Mail|Correo|Posta|E-mail)\s*-\s*.+\s*-\s*Outlook$/i.test(docTitle)) {
            subject = docTitle;
          } else {
            subject = i18nLabels.untitledDocument || 'Document sans titre';
          }
        }

        // Compter les éventuels messages repliés dans la conversation
        let collapsedCount = 0;
        const convContainer = readingPane.querySelector('[data-app-section="ConversationContainer"]') || readingPane;
        convContainer.querySelectorAll('[aria-expanded="false"]').forEach(el => {
          if (el.closest('[role="toolbar"], [role="menu"]')) return;
          if (el.matches('button[aria-haspopup], [role="menuitem"], [role="tab"]')) return;
          if (el.querySelector('[title*="@"]') || /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+/.test(el.textContent || '')) {
            if (core._isElementVisible(el, win)) collapsedCount++;
          }
        });

        const messages = [];
        const allAttachments = [];

        for (const bodyEl of bodyElements) {
          let card = bodyEl.closest('[data-message-id], [role="listitem"], [aria-expanded="true"]') ||
                     bodyEl.parentElement || readingPane;
          // Remonter jusqu'au conteneur portant MSG_*_FROM s'il est juste au-dessus du parent immédiat
          if (!card.querySelector('[id^="MSG_"][id$="_FROM"]')) {
            let probe = card.parentElement;
            let depth = 0;
            while (probe && probe !== readingPane && depth < 4) {
              if (probe.querySelector('[id^="MSG_"][id$="_FROM"]') &&
                  bodyElements.filter(b => probe.contains(b)).length === 1) {
                card = probe;
                break;
              }
              probe = probe.parentElement;
              depth++;
            }
          }

          let author = '';
          let email = '';
          let to = '';
          let cc = '';
          let msgDate = '';

          // 1. Expéditeur structuré (MSG_*_FROM)
          const fromEl = card.querySelector('[id^="MSG_"][id$="_FROM"]');
          if (fromEl) {
            const rawFrom = core._cleanText(fromEl.textContent || '').replace(/([^\s])</g, '$1 <');
            const m = rawFrom.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
            author = rawFrom;
            email = m ? m[0] : '';
          }

          // 2. Destinataires (MSG_*_TO / MSG_*_CC)
          const extractRecipientWell = (idSuffix) => {
            const well = card.querySelector(`[id^="MSG_"][id$="${idSuffix}"]`);
            if (!well) return '';
            const entities = well.querySelectorAll('._EType_RECIPIENT_ENTITY');
            if (entities.length > 0) {
              const names = [];
              entities.forEach(ent => {
                // Conserver <span aria-hidden="true"> qui englobe aussi le nom, retirer uniquement les icônes
                const entClone = ent.cloneNode(true);
                entClone.querySelectorAll('i, [role="img"], .fui-PresenceBadge').forEach(n => n.remove());
                let val = core._cleanText(entClone.textContent || '').replace(/[;,]\s*$/, '').trim();
                if (!val) {
                  const lblEl = ent.querySelector('[aria-label]');
                  val = lblEl
                    ? core._cleanText(lblEl.getAttribute('aria-label') || '').replace(/[;,]\s*$/, '').trim()
                    : '';
                }
                if (val) names.push(val);
              });
              return core._uniqueStrings(names).join(', ');
            }
            const wellClone = well.cloneNode(true);
            wellClone.querySelectorAll('label, ._EType_LABEL_ENTITY, i, [role="img"], .fui-PresenceBadge').forEach(n => n.remove());
            return core._cleanText(wellClone.textContent || '').replace(/[;,]\s*$/, '').trim();
          };

          to = extractRecipientWell('_TO');
          cc = extractRecipientWell('_CC');

          // 3. Date (SentReceivedSavedTime / MSG_*_DATETIME)
          const dateEl = card.querySelector(
            '[data-testid="SentReceivedSavedTime"], [id^="MSG_"][id$="_DATETIME"], time, [datetime], [data-testid*="date" i]'
          );
          if (dateEl && !bodyEl.contains(dateEl)) {
            const dt = core._cleanText(dateEl.getAttribute('title') || dateEl.textContent || '');
            if (dt && dt.length <= 60) msgDate = dt;
          }

          // 4. Scan complémentaire (pièces jointes + fallback si DOM Outlook différent)
          const cardHeaderScope = Array.from(card.querySelectorAll('span, div, time, a, button')).filter(el => {
            if (bodyEl.contains(el) || el.contains(bodyEl)) return false;
            if (el.closest('[role="toolbar"], [role="menu"], button[aria-haspopup], [id^="MSG_"][id$="_FROM"], [id^="MSG_"][id$="_TO"], [id^="MSG_"][id$="_CC"], [id^="MSG_"][id$="_DATETIME"]')) {
              return false;
            }
            return true;
          });

          const fallbackRecipients = [];
          for (const el of cardHeaderScope) {
            const titleVal = el.getAttribute('title') || '';
            const txtVal = core._cleanText(el.textContent || '');

            if (!fromEl) {
              const emailMatch = (titleVal + ' ' + txtVal).match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
              if (emailMatch) {
                const foundEmail = emailMatch[0];
                const display = (txtVal && txtVal.length < 80 && !txtVal.includes(foundEmail))
                  ? `${txtVal} <${foundEmail}>`
                  : foundEmail;
                if (!author) {
                  author = display;
                  email = foundEmail;
                } else if (!to && foundEmail.toLowerCase() !== email.toLowerCase()) {
                  fallbackRecipients.push(display);
                }
              }
            }

            // Détection PJ par nom de fichier avec extension connue hors corps
            const attCand = core._cleanText(titleVal || txtVal);
            if (attCand && attCand.length <= 120 && core.ATTACHMENT_EXT_REGEX.test(attCand) && !attCand.includes('@')) {
              allAttachments.push(attCand);
            }
          }

          if (!to && fallbackRecipients.length > 0) {
            to = core._uniqueStrings(fallbackRecipients).join(', ');
          }

          if (!author) {
            for (const el of cardHeaderScope) {
              const t = core._cleanText(el.textContent || '');
              if (t && t.length >= 2 && t.length <= 60 && !core.ATTACHMENT_EXT_REGEX.test(t)) {
                author = t;
                break;
              }
            }
          }

          const bodyClone = bodyEl.cloneNode(true);
          core._cleanMessageBody(bodyEl, bodyClone, doc, options);

          messages.push({
            author,
            email,
            to,
            cc,
            date: msgDate,
            bodyClone
          });
        }

        const firstMsg = messages[0];
        const lastMsg = messages[messages.length - 1];
        const globalFrom = messages.length === 1
          ? (firstMsg.author || firstMsg.email || null)
          : (core._uniqueStrings(messages.map(m => m.author || m.email)).join(', ') || null);
        const globalTo = firstMsg.to || core._uniqueStrings(messages.map(m => m.to)).join(' ; ') || null;
        const globalCc = core._uniqueStrings(messages.map(m => m.cc)).join(', ') || null;
        const globalDate = (messages.length > 1 && firstMsg.date && lastMsg.date && firstMsg.date !== lastMsg.date)
          ? `${firstMsg.date} -> ${lastMsg.date}`
          : (lastMsg.date || firstMsg.date || null);

        return {
          provider: 'Outlook Web',
          subject,
          from: globalFrom,
          to: globalTo,
          cc: globalCc,
          date: globalDate,
          attachments: core._uniqueStrings(allAttachments),
          collapsedCount,
          messages
        };
      }
    },

    // -----------------------------------------------------------------------
    // 3. ROUNDCUBE (Elastic & Larry — multi-domaines dont o2switch)
    // -----------------------------------------------------------------------
    roundcube: {
      detect(doc) {
        if (doc.querySelector('iframe#messagecontframe')) return true;
        if (doc.querySelector('#messagebody')) {
          return Boolean(doc.querySelector(
            '#message-header, table.headers-table, .headers-table, meta[name="generator"][content*="Roundcube" i], [id^="rcmbtn"]'
          ));
        }
        return false;
      },

      extract(core, doc, win, options, i18nLabels) {
        let targetDoc = doc;
        const frame = doc.querySelector('iframe#messagecontframe');
        if (frame) {
          try {
            if (!frame.contentDocument) return null;
            targetDoc = frame.contentDocument;
          } catch {
            // Iframe isolée sans allow-same-origin : repli sur Readability
            return null;
          }
        }

        const bodyEl = targetDoc.querySelector('#messagebody');
        if (!bodyEl) return null;
        if (bodyEl.isContentEditable || bodyEl.closest('[contenteditable="true"], [role="textbox"]')) return null;

        const hasBodyContent = core._cleanText(bodyEl.textContent || '').length > 0 || Boolean(bodyEl.querySelector('img'));
        if (!hasBodyContent) return null;

        // Objet (skins Elastic & Larry)
        let subject = '';
        const subjEl = targetDoc.querySelector('#message-header h2.subject, h2.subject, .subject');
        if (subjEl) {
          const subjClone = subjEl.cloneNode(true);
          subjClone.querySelectorAll('.voice, button, a').forEach(n => n.remove());
          subject = core._cleanText(subjClone.textContent || '');
        }
        if (!subject) {
          subject = core._cleanText(targetDoc.title || doc.title || '') ||
                    i18nLabels.untitledDocument || 'Document sans titre';
        }

        // Helper d'extraction de contacts Roundcube (.rcmContactAddress porte souvent l'email en title)
        const extractContacts = (selector) => {
          const container = targetDoc.querySelector(selector);
          if (!container) return '';
          let contacts = container.querySelectorAll('.rcmContactAddress');
          if (contacts.length === 0) {
            contacts = container.querySelectorAll('.adr, a');
          }
          if (contacts.length > 0) {
            const formatted = [];
            contacts.forEach(c => {
              const name = core._cleanText(c.textContent || '');
              const titleEmail = core._cleanText(c.getAttribute('title') || '');
              if (titleEmail && titleEmail.includes('@') && !name.includes(titleEmail)) {
                formatted.push(name ? `${name} <${titleEmail}>` : titleEmail);
              } else if (name) {
                formatted.push(name);
              }
            });
            const joined = core._uniqueStrings(formatted).join(', ');
            if (joined) return joined;
          }
          return core._cleanText(container.textContent || '');
        };

        const from = extractContacts('#message-header .header.from, .headers-table td.header.from, .header.from, .header-summary .from');
        const to = extractContacts('#message-header .header.to, .headers-table td.header.to, .header.to');
        const cc = extractContacts('#message-header .header.cc, .headers-table td.header.cc, .header.cc');

        let date = '';
        const dateEl = targetDoc.querySelector(
          '#message-header .header.date .header-value, .headers-table td.header.date, #message-header .header.date, .header-summary .date'
        );
        if (dateEl) {
          date = core._cleanText(dateEl.textContent || '');
        }

        // Pièces jointes
        const attachments = [];
        targetDoc.querySelectorAll('#attachment-list li .attachment-name, ul.attachmentslist li a, #attachment-list li a')
          .forEach(el => {
            const clone = el.cloneNode(true);
            clone.querySelectorAll('.attachment-size, .size').forEach(n => n.remove());
            const name = core._cleanText(clone.textContent || '');
            if (name) attachments.push(name);
          });

        // Nettoyer le clone dans son document d'origine AVANT importNode() dans le document parent
        const rawClone = bodyEl.cloneNode(true);
        core._cleanMessageBody(bodyEl, rawClone, targetDoc, options);
        const bodyClone = targetDoc === doc
          ? rawClone
          : doc.importNode(rawClone, true);

        return {
          provider: 'Roundcube',
          subject,
          from: from || null,
          to: to || null,
          cc: cc || null,
          date: date || null,
          attachments: core._uniqueStrings(attachments),
          collapsedCount: 0,
          messages: [{
            author: from || '',
            email: '',
            to: to || '',
            date: date || '',
            bodyClone
          }]
        };
      }
    },

    // -----------------------------------------------------------------------
    // 4. ZIMBRA CLASSIC (d'après Zimbra/zm-web-client — Vague 2 bêta)
    // -----------------------------------------------------------------------
    zimbra: {
      detect(doc) {
        if (doc.querySelector('#z_shell, .ZmMailMsgView, .ZmConvView2, .MsgView')) {
          return true;
        }
        return Boolean(
          doc.querySelector('iframe.ZmHtmlView, iframe[id^="zoviewer"], iframe[id$="_body"]') &&
          doc.querySelector('.MsgHeaderTable, meta[name="application-name"][content*="Zimbra" i]')
        );
      },

      extract(core, doc, win, options, i18nLabels) {
        const rawViews = Array.from(doc.querySelectorAll('.ZmMailMsgView, .MsgView'))
          .filter(v => core._isElementVisible(v, win));

        const views = rawViews.filter(v => !rawViews.some(other => other !== v && other.contains(v)));
        if (views.length === 0 && doc.querySelector('.MsgHeaderTable')) {
          views.push(doc.body);
        }

        if (views.length === 0) {
          return null;
        }

        let globalSubject = '';
        let globalCc = '';
        const messages = [];
        const allAttachments = [];

        for (const view of views) {
          let bodyClone = null;
          const frame = view.querySelector(
            '.MsgBody iframe, iframe.ZmHtmlView, iframe[id$="_body"], iframe[id^="zoviewer"]'
          );

          if (frame) {
            try {
              const frameDoc = frame.contentDocument;
              if (frameDoc && frameDoc.body) {
                const hasContent = core._cleanText(frameDoc.body.textContent || '').length > 0 ||
                                   Boolean(frameDoc.body.querySelector('img'));
                if (hasContent) {
                  // Nettoyer dans frameDoc avant importNode vers le document parent
                  const rawFrameClone = frameDoc.body.cloneNode(true);
                  core._cleanMessageBody(frameDoc.body, rawFrameClone, frameDoc, options);
                  bodyClone = doc.importNode(rawFrameClone, true);
                }
              }
            } catch {
              // Iframe isolée sans allow-same-origin : repli silencieux
            }
          }

          if (!bodyClone) {
            const inlineBody = view.querySelector('.MsgBody-text, .MsgBody-html, .MsgBody');
            if (inlineBody && !inlineBody.isContentEditable &&
                !inlineBody.closest('[contenteditable="true"], [role="textbox"]')) {
              const hasContent = core._cleanText(inlineBody.textContent || '').length > 0 ||
                                 Boolean(inlineBody.querySelector('img'));
              if (hasContent) {
                bodyClone = inlineBody.cloneNode(true);
                core._cleanMessageBody(inlineBody, bodyClone, doc, options);
                bodyClone.querySelectorAll('.MsgHeaderTable').forEach(n => n.remove());
              }
            }
          }

          if (!bodyClone) continue;
          if (core._cleanText(bodyClone.textContent || '').length === 0 && !bodyClone.querySelector('img')) {
            continue;
          }

          const convAncestor = view.closest ? view.closest('.ZmConvView2') : null;
          const headerTable = view.querySelector('.MsgHeaderTable') ||
                              (convAncestor && convAncestor.querySelector('.MsgHeaderTable')) ||
                              doc.querySelector('.MsgHeaderTable');

          let author = '';
          let to = '';
          let cc = '';
          let msgDate = '';

          if (headerTable) {
            if (!globalSubject) {
              const subjEl = headerTable.querySelector('.SubjectCol, .Subject');
              if (subjEl) {
                globalSubject = core._cleanText(subjEl.textContent || '');
              }
            }

            const fromEl = headerTable.querySelector('[id$="_from"], .AddrBubble, .Object');
            if (fromEl) author = core._cleanText(fromEl.textContent || '');

            const toEl = headerTable.querySelector('[id$="_to"]');
            if (toEl) to = core._cleanText(toEl.textContent || '');

            const ccEl = headerTable.querySelector('[id$="_cc"]');
            if (ccEl) cc = core._cleanText(ccEl.textContent || '');
            if (cc && !globalCc) globalCc = cc;

            const dateEl = headerTable.querySelector('[id$="_date"], .DateCol');
            if (dateEl) msgDate = core._cleanText(dateEl.textContent || '');
          }

          view.querySelectorAll('.AttName, .ZmAttachment a, [id$="_attLinks"] a').forEach(el => {
            const name = core._cleanText(el.textContent || '');
            if (name) allAttachments.push(name);
          });

          messages.push({
            author,
            email: '',
            to,
            cc,
            date: msgDate,
            bodyClone
          });
        }

        if (messages.length === 0) {
          return null;
        }

        if (!globalSubject) {
          globalSubject = core._cleanText((doc.title || '').replace(/^Zimbra\s*:\s*/i, '')) ||
                          i18nLabels.untitledDocument || 'Document sans titre';
        }

        const firstMsg = messages[0];
        const lastMsg = messages[messages.length - 1];

        return {
          provider: 'Zimbra',
          subject: globalSubject,
          from: firstMsg.author || null,
          to: firstMsg.to || null,
          cc: globalCc || null,
          date: lastMsg.date || firstMsg.date || null,
          attachments: core._uniqueStrings(allAttachments),
          collapsedCount: 0,
          messages
        };
      }
    }
  }
};
