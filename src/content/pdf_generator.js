window.nwcpdfgen     = true;
// pdf_generator.js — Rôle : dom-to-pdf-converter (jsPDF)

/**
 * Aplatit un tableau HTML contenant des colspan et rowspan pour produire une grille 2D.
 * Duplication volontaire pour environnement Firefox MV3 sans bundler.
 *
 * @param {HTMLElement} tableNode - Nœud DOM de la table.
 * @returns {Object} Un objet { head: string[][], body: string[][] } contenant les lignes aplaties.
 */
function flattenTable(tableNode) {
  if (!tableNode) return { head: [], body: [] };
  
  // Filtrer uniquement les lignes directes pour éviter la duplication sur tables imbriquées
  const rows = Array.from(tableNode.querySelectorAll('tr'))
    .filter(tr => tr.closest('table') === tableNode);
  if (rows.length === 0) return { head: [], body: [] };

  const grid = [];
  const isHeaderRow = [];

  for (let r = 0; r < rows.length; r++) {
    const rowEl = rows[r];
    grid[r] = grid[r] || [];
    
    const cells = Array.from(rowEl.querySelectorAll('th, td'))
      .filter(cell => cell.closest('tr') === rowEl);

    const inThead = Boolean(rowEl.parentElement && rowEl.parentElement.tagName.toLowerCase() === 'thead');
    const allThCells = cells.some(c => c.tagName.toLowerCase() === 'th') && !cells.some(c => c.tagName.toLowerCase() === 'td');
    const prevAllHeaders = (r === 0) || isHeaderRow[r - 1];
    isHeaderRow[r] = inThead || (allThCells && prevAllHeaders);

    let col = 0;

    for (let c = 0; c < cells.length; c++) {
      const cell = cells[c];

      while (grid[r][col] !== undefined) {
        col++;
      }

      const rawColspan = parseInt(cell.getAttribute('colspan'), 10);
      const rawRowspan = parseInt(cell.getAttribute('rowspan'), 10);
      const colspan = Number.isFinite(rawColspan) ? Math.min(Math.max(rawColspan, 1), 50) : 1;
      const rowspan = Number.isFinite(rawRowspan) ? Math.min(Math.max(rawRowspan, 1), 50) : 1;

      const content = cell.textContent.trim().replace(/\s+/g, ' ');

      grid[r][col] = content;

      for (let i = 1; i < colspan; i++) {
        if (grid[r][col + i] === undefined) {
          grid[r][col + i] = "";
        }
      }

      const limitRow = Math.min(r + rowspan, rows.length);
      for (let nextR = r + 1; nextR < limitRow; nextR++) {
        grid[nextR] = grid[nextR] || [];
        if (grid[nextR][col] === undefined) {
          grid[nextR][col] = "↓";
        }
        for (let i = 1; i < colspan; i++) {
          if (grid[nextR][col + i] === undefined) {
            grid[nextR][col + i] = "";
          }
        }
      }

      col += colspan;
    }
  }

  let maxCols = 0;
  for (let r = 0; r < grid.length; r++) {
    if (grid[r].length > maxCols) {
      maxCols = grid[r].length;
    }
  }

  for (let r = 0; r < grid.length; r++) {
    for (let c = 0; c < maxCols; c++) {
      if (grid[r][c] === undefined) {
        grid[r][c] = "";
      }
    }
  }

  const head = [];
  const body = [];

  for (let r = 0; r < grid.length; r++) {
    if (isHeaderRow[r]) {
      head.push(grid[r]);
    } else {
      body.push(grid[r]);
    }
  }

  if (head.length === 0 && grid.length > 0) {
    head.push(grid[0]);
    body.shift();
  }

  return { head, body };
}

// VERSION 7 : jsPDF amélioré — images data URI, tables visuelles, contenu Readability
//
// Ce module reçoit un container HTML préparé par le Serializer V9
// (Readability + CSS Reader Mode + images en data URIs).
// Il parcourt le DOM du container et génère un PDF structuré via jsPDF.

// Caractères WinAnsi (Windows-1252) hors plages ASCII / Latin-1 [0xA0..0xFF]
const WINANSI_EXTRA_CODEPOINTS = new Set([
  0x20AC, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030,
  0x0160, 0x2039, 0x0152, 0x017D, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022,
  0x2013, 0x2014, 0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0x017E, 0x0178
]);

window.ClipperPDFGenerator = {

  /**
   * Sanitise une chaîne pour les polices standard WinAnsi de jsPDF (Helvetica / Courier).
   * Empêche le basculement interne en encodage UTF-16 qui corrompt toute une ligne
   * lorsqu'un emoji, un glyphe PUA ou un symbole hors WinAnsi est présent.
   *
   * @param {string}  str                    - Chaîne brute.
   * @param {boolean} [preserveNewlines=false] - Conserver les sauts de ligne (\n).
   * @returns {string} Chaîne sûre pour jsPDF WinAnsi.
   */
  _sanitizeForPdf(str, preserveNewlines = false) {
    if (str === null || str === undefined) return '';
    let s = String(str)
      .normalize('NFC')
      .replace(/[\u00AD\u034F\u200B-\u200D\u2060\uFEFF\uE000-\uF8FF]/g, '')
      .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
      .replace(/[→➔➜]/g, '->')
      .replace(/←/g, '<-')
      .replace(/↔/g, '<->')
      .replace(/↓/g, 'v')
      .replace(/↑/g, '^')
      .replace(/≤/g, '<=')
      .replace(/≥/g, '>=')
      .replace(/≠/g, '!=')
      .replace(/≈/g, '~=')
      .replace(/[▪▫▸‣◦]/g, '•')
      .replace(/[―‒]/g, '—');

    let out = '';
    for (const ch of s) {
      if (ch === '\r') continue;
      if (ch === '\n') {
        out += preserveNewlines ? '\n' : ' ';
        continue;
      }
      if (ch === '\t') {
        out += '  ';
        continue;
      }

      const cp = ch.codePointAt(0);
      if ((cp >= 0x20 && cp <= 0x7E) || (cp >= 0xA0 && cp <= 0xFF) || WINANSI_EXTRA_CODEPOINTS.has(cp)) {
        out += ch;
        continue;
      }

      // Replier les lettres latines étendues (ex. vietnamien) vers leur base WinAnsi
      if ((cp >= 0x0100 && cp <= 0x024F) || (cp >= 0x1E00 && cp <= 0x1EFF)) {
        if (ch === 'Đ') { out += 'D'; continue; }
        if (ch === 'đ') { out += 'd'; continue; }
        if (ch === 'Ł') { out += 'L'; continue; }
        if (ch === 'ł') { out += 'l'; continue; }
        const folded = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        for (const fch of folded) {
          const fcp = fch.codePointAt(0);
          if ((fcp >= 0x20 && fcp <= 0x7E) || (fcp >= 0xA0 && fcp <= 0xFF)) {
            out += fch;
          }
        }
      }
      // Tout autre caractère (emojis, pictographes, sélecteurs de variation) est écarté
    }

    return preserveNewlines ? out : out.replace(/ {2,}/g, ' ').trim();
  },

  /**
   * Vérification des quotas NotebookLM (~500 000 mots, 200 MB).
   */
  checkWordCountQuota() {
    const text = (document.body && document.body.innerText) || "";
    const wordCount = text.split(/\s+/).filter(w => w.length > 0).length;
    if (wordCount > 490000) {
      throw new Error(`Quota dépassé : ~${wordCount} mots (limite NotebookLM : 500 000).`);
    }

  },

  /**
   * Génère un PDF à partir du container HTML du Serializer V9.
   *
   * @param {HTMLElement} container - Container avec CSS Reader Mode + data URI images.
   * @param {string|null} [intentNote=null] - Note d'intention optionnelle.
   * @param {Object}      [i18nLabels={}] - Libellés localisés.
   * @param {Object}      [options={}] - Options de génération ({ rich: false }).
   * @returns {Promise<string>} PDF en Base64 Data URI.
   */
  async generate(container, intentNote = null, i18nLabels = {}, options = {}) {
    // Extraire les blocs du container HTML
    const blocks = this._extractBlocks(container, options);

    // Initialiser jsPDF
    const jsPDFCtor = (typeof jspdf !== 'undefined' && jspdf.jsPDF) ? jspdf.jsPDF :
                      (typeof window.jspdf !== 'undefined' && window.jspdf.jsPDF) ? window.jspdf.jsPDF : null;

    if (!jsPDFCtor) {
      throw new Error("jsPDF non chargé. Vérifiez lib/jspdf.umd.min.js dans le manifest.");
    }

    const doc = new jsPDFCtor({ unit: 'mm', format: 'a4', orientation: 'portrait' });
    const pw = doc.internal.pageSize.getWidth();
    const ph = doc.internal.pageSize.getHeight();

    /** Constantes de mise en page — toutes les valeurs magiques centralisées ici. */
    const PDF_LAYOUT = {
      margin:    15,       // marge en mm (haut, bas, gauche, droite)
      font: {
        meta:    9,        // taille pour les métadonnées (auteur, date, URL)
        body:    10,       // taille corps de texte standard
        caption: 11,       // taille pour titres de section meta
        h3:      12,       // h3-h6
        h2:      14,       // h2
        h1:      16,       // h1
        table:   8,        // taille pour les cellules de tableau
      },
      image: {
        maxWidth:  null,   // calculé dynamiquement : uw
        maxHeight: null,   // calculé dynamiquement : ph - margin*2 - 10
        gap:       5,      // espace après image (mm)
      },
      line: {
        gap:       4,      // espace après séparateur <hr>
        urlGap:    6,      // espace après lien URL
        intentGap: 5,      // interligne du bloc d'intention
      },
      table: {
        cellPadX:  2,      // padding horizontal cellule
        cellPadY:  1.5,    // padding vertical cellule
        minColW:   10,     // largeur min colonne (mm)
      },
    };

    const m   = PDF_LAYOUT.margin;
    const uw  = pw - m * 2; // largeur utilisable
    let y = m; // curseur vertical

    // --- Helpers ---
    const newPage = () => { doc.addPage(); y = m; };
    const space = (needed) => { if (y + needed > ph - m) newPage(); };

    const addText = (text, size, bold, spacing, color) => {
      const safeText = this._sanitizeForPdf(text);
      if (!safeText) return;
      color = color || [50, 50, 50];
      doc.setFontSize(size);
      doc.setFont('helvetica', bold ? 'bold' : 'normal');
      doc.setTextColor(color[0], color[1], color[2]);
      const lines = doc.splitTextToSize(safeText, uw);
      const lh = size * 0.4;
      for (const line of lines) {
        space(lh);
        doc.text(line, m, y);
        y += lh;
      }
      y += (spacing || 2);
    };

    const addRule = () => {
      space(5);
      doc.setDrawColor(180, 180, 180);
      doc.line(m, y, pw - m, y);
      y += 4;
    };

    // Injecte le bloc d'intention AVANT le grounding et retourne le curseur y mis à jour.
    // Utilise y comme paramètre explicite — jamais doc.y (propriété dynamique non-standard).
    const injectIntentHeader = (doc, intentNote, y, layout) => {
      const safeNote = this._sanitizeForPdf(intentNote, true);
      if (!safeNote) return y; // champ vide → aucune injection, y inchangé

      const { margin, pageWidth, lineHeight } = layout;
      const usableWidth = pageWidth - margin * 2;

      // Titre de section
      doc.setFontSize(9);
      doc.setFont("helvetica", "bold");
      doc.text(`[${this._sanitizeForPdf(i18nLabels.intentHeader || 'INTENTION DE RECHERCHE')}]`, margin, y);
      y += lineHeight;

      // Contenu de la note
      doc.setFont("helvetica", "italic");
      const lines = doc.splitTextToSize(safeNote, usableWidth);
      lines.forEach(line => {
        doc.text(line, margin, y);
        y += lineHeight;
      });

      // Séparateur visuel
      doc.setFont("helvetica", "normal");
      doc.setDrawColor(200, 200, 200);
      doc.line(margin, y, pageWidth - margin, y);
      y += lineHeight * 1.5;

      return y;
    };

    // Ordre d'injection : on insère AVANT le rendu des meta-blocs (grounding)
    if (intentNote) {
      y = injectIntentHeader(doc, intentNote, y, { margin: m, pageWidth: pw, lineHeight: 5 });
    }

    // --- Rendu des blocs ---
    for (const block of blocks) {
      switch (block.type) {

        case 'meta-title':
          addText(`— ${i18nLabels.captureHeader || 'Métadonnées de Capture (NotebookLM)'} —`, 11, true, 3, [80, 80, 80]);
          addText(block.text, 10, true, 2, [50, 50, 50]);
          break;

        case 'meta-info':
          addText(block.text, 9, false, 1, [100, 100, 100]);
          break;

        case 'meta-url': {
          doc.setFontSize(9);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(26, 115, 232);
          const rawUrl = String(block.text || '');
          const safeUrlLabel = this._sanitizeForPdf(rawUrl) || 'URL';
          const urlLines = doc.splitTextToSize(safeUrlLabel, uw);
          for (const uLine of urlLines) {
            space(5);
            if (/^https?:\/\//i.test(rawUrl)) {
              doc.textWithLink(uLine, m, y, { url: rawUrl });
            } else {
              doc.text(uLine, m, y);
            }
            y += 4.5;
          }
          y += 1.5;
          addRule();
          break;
        }

        case 'h1':
          y += 3;
          addText(block.text, 16, true, 4, [20, 20, 20]);
          break;
        case 'h2':
          y += 2;
          addText(block.text, 14, true, 3, [30, 30, 30]);
          break;
        case 'h3': case 'h4': case 'h5': case 'h6':
          y += 1;
          addText(block.text, 12, true, 2, [40, 40, 40]);
          break;

        case 'li':
          addText('  •  ' + block.text, 10, false, 1.5, [50, 50, 50]);
          break;

        case 'image': {
          if (!block.data) break;
          try {
            let imgW = block.width || 0;
            let imgH = block.height || 0;
            let imgFormat = 'JPEG';
            if (block.data.startsWith('data:image/png')) imgFormat = 'PNG';
            else if (block.data.startsWith('data:image/webp')) imgFormat = 'WEBP';

            try {
              const props = doc.getImageProperties(block.data);
              if (props) {
                if (props.fileType) imgFormat = props.fileType;
                if ((!imgW || !imgH) && props.width > 0 && props.height > 0) {
                  imgW = props.width;
                  imgH = props.height;
                }
              }
            } catch {
              // Fallback silencieux si getImageProperties ne reconnaît pas l'en-tête binaire
            }

            if (!imgW || imgW <= 0) imgW = 400;
            if (!imgH || imgH <= 0) imgH = 300;

            const maxW = uw;
            const maxH = ph - m * 2 - 10;
            // Conversion px -> mm approximative (1 px ≈ 0.264583 mm) plafonnée à la zone utile
            const targetW = Math.min(imgW * 0.264583, maxW);
            const targetH = targetW * (imgH / imgW);
            const ratio = targetH > maxH ? (maxH / targetH) : 1;
            const fw = targetW * ratio;
            const fh = targetH * ratio;
            space(fh + 5);
            const xOff = m + (uw - fw) / 2;
            doc.addImage(block.data, imgFormat, xOff, y, fw, fh);
            y += fh + 5;
          } catch (e) {
            console.warn('[MC] Image ignorée:', e.message);
          }
          break;
        }

        case 'table':
          this._renderTable(doc, block, m, uw, ph, () => y, (v) => { y = v; }, space, newPage);
          break;

        case 'hr':
          addRule();
          break;

        case 'code': {
          const safeCode = this._sanitizeForPdf(block.text, true);
          if (!safeCode) break;
          const codeSize = 8.5;
          const codeLh = 4;
          const pad = 2.5;
          doc.setFontSize(codeSize);
          doc.setFont('courier', 'normal');
          const rawLines = safeCode.split('\n');
          const wrapped = [];
          for (const rl of rawLines) {
            const split = doc.splitTextToSize(rl || ' ', uw - pad * 2);
            wrapped.push(...split);
          }
          for (const line of wrapped) {
            space(codeLh + 1);
            doc.setFillColor(245, 245, 245);
            doc.rect(m, y - codeLh * 0.75, uw, codeLh + 0.8, 'F');
            doc.setTextColor(35, 35, 35);
            doc.text(line, m + pad, y);
            y += codeLh;
          }
          doc.setFont('helvetica', 'normal');
          y += 2;
          break;
        }

        case 'blockquote': {
          const safeBq = this._sanitizeForPdf(block.text);
          if (!safeBq) break;
          const bqSize = 10;
          const bqLh = bqSize * 0.4;
          const bqIndent = 5;
          doc.setFontSize(bqSize);
          doc.setFont('helvetica', 'italic');
          doc.setTextColor(85, 85, 85);
          const bqLines = doc.splitTextToSize(safeBq, uw - bqIndent);
          for (const line of bqLines) {
            space(bqLh);
            doc.setDrawColor(180, 180, 180);
            doc.setLineWidth(0.6);
            doc.line(m + 1, y - bqLh * 0.75, m + 1, y + 1);
            doc.text(line, m + bqIndent, y);
            y += bqLh;
          }
          doc.setLineWidth(0.2);
          doc.setFont('helvetica', 'normal');
          y += 2;
          break;
        }

        case 'p': default:
          if (block.text) addText(block.text, 10, false, 2, [50, 50, 50]);
          break;
      }
    }

    const result = doc.output('datauristring');
    return result;
  },

  /**
   * Génère un PDF visuel multi-pages A4 à partir de tranches d'images PNG pleine page.
   * Injecte l'en-tête d'intention et le bloc de grounding IA en haut de la première page.
   *
   * @param {Array<{dataUrl: string, width: number, height: number}>} slices - Tranches PNG ordonnées.
   * @param {Object} metadata - Métadonnées de la page ({ title, url, siteName }).
   * @param {string|null} [intentNote=null] - Note d'intention optionnelle.
   * @param {Object} [i18nLabels={}] - Libellés localisés.
   * @returns {string} PDF en Base64 Data URI.
   */
  generateFromImageSlices(slices, metadata = {}, intentNote = null, i18nLabels = {}) {
    const jsPDFCtor = (typeof jspdf !== 'undefined' && jspdf.jsPDF) ? jspdf.jsPDF :
                      (typeof window.jspdf !== 'undefined' && window.jspdf.jsPDF) ? window.jspdf.jsPDF : null;
    if (!jsPDFCtor) {
      throw new Error("jsPDF non chargé.");
    }

    const doc = new jsPDFCtor({ unit: 'mm', format: 'a4', orientation: 'portrait' });
    const pw = doc.internal.pageSize.getWidth();
    const ph = doc.internal.pageSize.getHeight();
    const m = 12;
    const uw = pw - m * 2;
    let y = m;

    // 1. Injection de la note d'intention si présente
    const safeIntentNote = this._sanitizeForPdf(intentNote, true);
    if (safeIntentNote) {
      doc.setFontSize(9);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(50, 50, 50);
      doc.text(`[${this._sanitizeForPdf(i18nLabels.intentHeader || 'INTENTION DE RECHERCHE')}]`, m, y);
      y += 5;
      doc.setFont('helvetica', 'italic');
      const intentLines = doc.splitTextToSize(safeIntentNote, uw);
      intentLines.forEach(line => {
        doc.text(line, m, y);
        y += 4.5;
      });
      doc.setDrawColor(200, 200, 200);
      doc.line(m, y, pw - m, y);
      y += 6;
    }

    // 2. En-tête de Grounding IA compact
    doc.setFontSize(10);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(40, 40, 40);
    const safeTitle = this._sanitizeForPdf(metadata.title || i18nLabels.untitledDocument || 'Document');
    const titleLines = doc.splitTextToSize(safeTitle, uw);
    titleLines.forEach(line => {
      doc.text(line, m, y);
      y += 4.5;
    });

    if (metadata.url) {
      doc.setFontSize(8.5);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(26, 115, 232);
      const rawUrl = String(metadata.url);
      const safeUrlLabel = this._sanitizeForPdf(rawUrl) || 'URL';
      const urlLines = doc.splitTextToSize(safeUrlLabel, uw);
      for (const uLine of urlLines) {
        if (/^https?:\/\//i.test(rawUrl)) {
          doc.textWithLink(uLine, m, y, { url: rawUrl });
        } else {
          doc.text(uLine, m, y);
        }
        y += 4.2;
      }
      y += 1;
    }

    doc.setDrawColor(180, 180, 180);
    doc.line(m, y, pw - m, y);
    y += 4;

    // 3. Placement des tranches PNG valides sur les pages A4 (zéro page blanche finale)
    const validSlices = (slices || []).filter(s => s && s.dataUrl);
    for (let i = 0; i < validSlices.length; i++) {
      const slice = validSlices[i];

      const availH = ph - y - m;
      const ratio = slice.height / Math.max(slice.width, 1);
      let drawW = uw;
      let drawH = drawW * ratio;

      if (drawH > availH) {
        const scaleFactor = availH / drawH;
        drawH = availH;
        drawW = drawW * scaleFactor;
      }

      const xOff = m + (uw - drawW) / 2;
      doc.addImage(slice.dataUrl, 'PNG', xOff, y, drawW, drawH);
      y += drawH + 2;

      if (i < validSlices.length - 1) {
        doc.addPage();
        y = m;
      }
    }

    return doc.output('datauristring');
  },

  // =================================================================
  // _renderTable : Table visuelle avec bordures ET texte structuré
  // =================================================================
  _renderTable(doc, block, m, uw, ph, getY, setY, space, newPage) {
    const headRows = (block.head || []).map(r => r.map(c => this._sanitizeForPdf(c)));
    const bodyRows = (block.body || []).map(r => r.map(c => this._sanitizeForPdf(c)));
    const allRows = [...headRows, ...bodyRows];
    if (allRows.length === 0) return;
    const maxCols = Math.max(...allRows.map(r => r.length));
    if (maxCols === 0) return;

    const fontSize = 8;
    const cellPadX = 2;
    const cellPadY = 1.5;
    const lh = fontSize * 0.4;

    doc.setFontSize(fontSize);
    doc.setFont('helvetica', 'normal');

    // Calculer largeurs de colonnes
    const colW = [];
    for (let c = 0; c < maxCols; c++) {
      let maxW = 10;
      for (const row of allRows) {
        const tw = doc.getTextWidth((row[c] || '').toString()) + cellPadX * 2;
        if (tw > maxW) maxW = tw;
      }
      colW.push(maxW);
    }

    // Ajuster à la largeur utilisable
    const totalW = colW.reduce((a, b) => a + b, 0);
    const scale = Math.min(uw / totalW, 1);
    for (let c = 0; c < maxCols; c++) colW[c] *= scale;

    const headCount = headRows.length;

    for (let r = 0; r < allRows.length; r++) {
      const row = allRows[r];
      const isHead = r < headCount;

      // Calculer hauteur (multi-ligne)
      const cellLines = [];
      let maxLines = 1;
      for (let c = 0; c < maxCols; c++) {
        const txt = (row[c] || '').toString();
        const avail = colW[c] - cellPadX * 2;
        const lines = doc.splitTextToSize(txt, Math.max(avail, 5));
        cellLines.push(lines);
        if (lines.length > maxLines) maxLines = lines.length;
      }
      const rowH = maxLines * lh + cellPadY * 2;

      // Saut de page si nécessaire
      let curY = getY();
      if (curY + rowH > ph - m) {
        newPage();
        curY = m;
      }

      // Dessiner chaque cellule
      let cellX = m;
      for (let c = 0; c < maxCols; c++) {
        const cw = colW[c];

        // Fond
        if (isHead) {
          doc.setFillColor(230, 240, 255);
          doc.rect(cellX, curY, cw, rowH, 'F');
        } else if (r % 2 === 0) {
          doc.setFillColor(248, 248, 248);
          doc.rect(cellX, curY, cw, rowH, 'F');
        }

        // Bordure
        doc.setDrawColor(180, 180, 180);
        doc.setLineWidth(0.2);
        doc.rect(cellX, curY, cw, rowH, 'S');

        // Texte
        doc.setFontSize(fontSize);
        doc.setFont('helvetica', isHead ? 'bold' : 'normal');
        doc.setTextColor(isHead ? 30 : 50, isHead ? 30 : 50, isHead ? 30 : 50);
        const lines = cellLines[c];
        let textY = curY + cellPadY + lh * 0.8;
        for (const line of lines) {
          doc.text(line, cellX + cellPadX, textY);
          textY += lh;
        }
        cellX += cw;
      }
      setY(curY + rowH);
    }
    setY(getY() + 4);
  },

  // =================================================================
  // _extractBlocks : Parcourt le container HTML du serializer V9
  // =================================================================
  _extractBlocks(container, options = {}) {
    const isRich = options.rich === true;
    const blocks = [];

    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent.trim();
        if (text.length > 0) blocks.push({ type: 'p', text });
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;

      const tag = node.tagName.toLowerCase();

      // Ignorer les styles et scripts
      if (['script', 'style', 'noscript', 'link', 'meta'].includes(tag)) return;

      // Métadonnées de grounding (le bloc .clipper-meta)
      if (node.classList && node.classList.contains('clipper-meta')) {
        const title = node.querySelector('.meta-title');
        if (title) blocks.push({ type: 'meta-title', text: title.textContent.trim() });

        const infos = node.querySelectorAll('.meta-date, .meta-author, div:not(.meta-title):not(.meta-date):not(.meta-author)');
        infos.forEach(el => {
          const a = el.querySelector('a');
          if (a && a.href) {
            blocks.push({ type: 'meta-url', text: a.href });
          } else {
            const t = el.textContent.trim();
            if (t && !el.classList.contains('meta-label') && !el.classList.contains('meta-title')) {
              blocks.push({ type: 'meta-info', text: t });
            }
          }
        });
        return;
      }

      // Images (data URIs du serializer)
      if (tag === 'img') {
        const src = node.getAttribute('src') || '';
        if (src.startsWith('data:')) {
          const rawW = (node.getAttribute('width') || '').trim();
          const rawH = (node.getAttribute('height') || '').trim();
          const w = (rawW && !rawW.includes('%')) ? (parseInt(rawW, 10) || 0) : (node.naturalWidth || 0);
          const h = (rawH && !rawH.includes('%')) ? (parseInt(rawH, 10) || 0) : (node.naturalHeight || 0);
          blocks.push({ type: 'image', data: src, width: w, height: h });
        }
        return;
      }

      // Éléments à ignorer
      if (['svg', 'video', 'audio', 'canvas', 'iframe', 'input', 'select',
           'textarea', 'button', 'form', 'object', 'embed'].includes(tag)) return;

      // Tables
      if (tag === 'table') {
        const { head, body } = flattenTable(node);
        if (head.length > 0 || body.length > 0) {
          blocks.push({ type: 'table', head, body });
        }
        return;
      }

      // Titres
      if (['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(tag)) {
        const text = node.textContent.trim();
        if (text) blocks.push({ type: tag, text });
        return;
      }

      // Séparateurs
      if (tag === 'hr') { blocks.push({ type: 'hr' }); return; }

      // Listes
      if (tag === 'li') {
        const hasBlock = node.querySelector('table, div, p, ul, ol, h1, h2, h3, h4, h5, h6');
        if (hasBlock) {
          for (const child of node.childNodes) walk(child);
        } else {
          const text = node.textContent.trim();
          if (text) blocks.push({ type: 'li', text });
        }
        return;
      }

      // Blocs de code et citations en mode PDF Riche
      if (isRich && tag === 'pre') {
        const codeNode = node.querySelector('code') || node;
        const text = codeNode.textContent.trim();
        if (text) blocks.push({ type: 'code', text });
        return;
      }
      if (isRich && tag === 'blockquote') {
        const text = node.textContent.trim();
        if (text) blocks.push({ type: 'blockquote', text });
        return;
      }

      // Paragraphes (blocs terminaux)
      if (['p', 'blockquote', 'figcaption', 'pre', 'code'].includes(tag)) {
        // Vérifier s'il contient des images
        const imgs = node.querySelectorAll('img');
        if (imgs.length > 0) {
          // Parcourir pour extraire texte + images séparément
          for (const child of node.childNodes) walk(child);
          return;
        }
        const text = node.textContent.trim();
        if (text) blocks.push({ type: 'p', text });
        return;
      }

      // Figure (peut contenir img + figcaption)
      if (tag === 'figure') {
        for (const child of node.childNodes) walk(child);
        return;
      }

      // Conteneurs : descendre
      for (const child of node.childNodes) walk(child);
    };

    // On parcourt le .clipper-reader s'il existe, sinon le container entier
    const reader = container.querySelector('.clipper-reader');
    walk(reader || container);

    // Dédupliquer les blocs texte consécutifs identiques
    const deduped = [];
    for (const b of blocks) {
      if (b.type === 'table' || b.type === 'image' || b.type === 'hr' ||
          b.type === 'meta-title' || b.type === 'meta-url' || b.type === 'meta-info') {
        deduped.push(b);
        continue;
      }
      if (!b.text || b.text.length === 0) continue;
      const last = deduped[deduped.length - 1];
      if (last && last.type === b.type && last.text === b.text) continue;
      deduped.push(b);
    }

    return deduped;
  }
};
