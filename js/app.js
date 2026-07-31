/* PDF 편집기 — 여러 PDF를 합치고 페이지를 재정렬·회전·삭제한 뒤 내려받는 브라우저 전용 도구.
   모든 처리는 사용자의 브라우저 안에서만 이뤄지며, 파일은 서버로 전송되지 않는다.
   pdf.js(썸네일 렌더링) + pdf-lib(내보내기) + React(UI). */
(function () {
  'use strict';

  var ACCENT = 'oklch(0.55 0.14 255)';
  var HISTORY_LIMIT = 50;
  var h = React.createElement;

  class PdfEditor extends React.Component {
    constructor(props) {
      super(props);
      this.state = { pages: [], selection: new Set(), exporting: false, undoStack: [] };
      this._sources = [];
      this._thumbs = new Map();
      this._uid = 0;
      this._anchor = null;

      // stable bound handlers used by render()
      this._addClick = () => { if (this._fileInput) this._fileInput.click(); };
      this._onFileChange = (e) => { this.addFiles(e.target.files); e.target.value = ''; };
      this._exportClick = () => this.exportPdf();
      this._undo = () => this.undo();
      this._rotateL = () => this.rotate(-1);
      this._rotateR = () => this.rotate(1);
      this._deleteSel = () => this.deleteSel();
      this._clearSel = () => this.setSelection(new Set());

      // stable ref callbacks (avoid detach/reattach each render)
      this._setFileInput = (el) => { this._fileInput = el; };
      this._setGrid = (el) => {
        this._grid = el;
        if (el && this._onDown && el.__bound !== true) {
          el.addEventListener('pointerdown', this._onDown);
          el.__bound = true;
        }
      };
    }

    // ---- lifecycle ----
    componentDidMount() {
      // overlay elements (fixed to body)
      const mk = (css) => { const d = document.createElement('div'); d.style.cssText = css; document.body.appendChild(d); return d; };
      this.marqueeEl = mk('position:fixed;display:none;border:1px solid ' + ACCENT + ';background:rgba(60,110,240,.12);pointer-events:none;z-index:9999');
      this.indicatorEl = mk('position:fixed;display:none;width:3px;border-radius:2px;background:' + ACCENT + ';pointer-events:none;z-index:9998;box-shadow:0 0 0 1px rgba(255,255,255,.6)');
      this.ghostEl = mk('position:fixed;display:none;pointer-events:none;z-index:10000;opacity:.92');
      this.dropEl = mk('position:fixed;inset:0;display:none;align-items:center;justify-content:center;background:rgba(244,244,242,.86);backdrop-filter:blur(2px);z-index:9997;font-family:Pretendard,system-ui,sans-serif;font-size:20px;font-weight:700;color:#1c1c1a');
      this.dropEl.innerHTML = '<div style="padding:40px 60px;border:2px dashed ' + ACCENT + ';border-radius:20px;background:#fff">여기에 놓으면 추가됩니다</div>';

      this._pm = (e) => this.onMove(e);

      // file drag & drop on window
      let dc = 0;
      this._onDragEnter = (e) => { if (![...e.dataTransfer.types].includes('Files')) return; e.preventDefault(); dc++; this.dropEl.style.display = 'flex'; };
      this._onDragOver = (e) => { if (![...e.dataTransfer.types].includes('Files')) return; e.preventDefault(); };
      this._onDragLeave = (e) => { dc--; if (dc <= 0) { dc = 0; this.dropEl.style.display = 'none'; } };
      this._onDrop = (e) => { e.preventDefault(); dc = 0; this.dropEl.style.display = 'none'; if (e.dataTransfer.files && e.dataTransfer.files.length) this.addFiles(e.dataTransfer.files); };
      window.addEventListener('dragenter', this._onDragEnter);
      window.addEventListener('dragover', this._onDragOver);
      window.addEventListener('dragleave', this._onDragLeave);
      window.addEventListener('drop', this._onDrop);

      // pointer + keyboard
      this._onDown = (e) => this.onDown(e);
      if (this._grid && this._grid.__bound !== true) { this._grid.addEventListener('pointerdown', this._onDown); this._grid.__bound = true; }

      this._onKey = (e) => this.onKey(e);
      window.addEventListener('keydown', this._onKey);
    }

    componentWillUnmount() {
      [this.marqueeEl, this.indicatorEl, this.ghostEl, this.dropEl].forEach(el => el && el.remove());
      window.removeEventListener('dragenter', this._onDragEnter);
      window.removeEventListener('dragover', this._onDragOver);
      window.removeEventListener('dragleave', this._onDragLeave);
      window.removeEventListener('drop', this._onDrop);
      window.removeEventListener('keydown', this._onKey);
      this._grid && this._grid.removeEventListener('pointerdown', this._onDown);
    }

    // ---- libs ----
    async ensureLibs() {
      const start = Date.now();
      while (!(window.pdfjsLib && window.PDFLib)) {
        if (Date.now() - start > 15000) throw new Error('라이브러리 로드 실패');
        await new Promise(r => setTimeout(r, 60));
      }
      if (!this._workerSet) {
        // Resolve relative to the page so it works on GitHub Pages project subpaths.
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('js/vendor/pdf.worker.min.js', document.baseURI).href;
        this._workerSet = true;
      }
    }

    // ---- undo history ----
    snapshot(state) {
      return {
        pages: state.pages.map(p => {
          const { thumb, ...page } = p;
          return page;
        }),
        selection: [...state.selection],
        anchor: this._anchor,
      };
    }

    pagesChanged(before, after) {
      if (before.length !== after.length) return true;
      for (let i = 0; i < before.length; i++) {
        if (before[i].id !== after[i].id || before[i].rotation !== after[i].rotation) return true;
      }
      return false;
    }

    commitPageChange(update) {
      this.setState(state => {
        const next = update(state);
        if (!next || !next.pages || !this.pagesChanged(state.pages, next.pages)) return null;
        return {
          ...next,
          undoStack: [...state.undoStack, this.snapshot(state)].slice(-HISTORY_LIMIT),
        };
      });
    }

    undo() {
      this.setState(state => {
        if (!state.undoStack.length) return null;
        const previous = state.undoStack[state.undoStack.length - 1];
        const pageIds = new Set(previous.pages.map(p => p.id));
        this._anchor = previous.anchor && pageIds.has(previous.anchor) ? previous.anchor : null;
        return {
          pages: previous.pages.map(p => ({ ...p, thumb: this._thumbs.get(p.id) || null })),
          selection: new Set(previous.selection.filter(id => pageIds.has(id))),
          undoStack: state.undoStack.slice(0, -1),
        };
      });
    }

    // ---- add files & render thumbnails ----
    async addFiles(fileList) {
      const files = [...fileList].filter(f => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'));
      if (!files.length) return;
      await this.ensureLibs();
      const loaded = [];
      for (const file of files) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let pdf;
        try { pdf = await window.pdfjsLib.getDocument({ data: bytes.slice(0) }).promise; }
        catch (err) { console.warn('열 수 없는 파일:', file.name, err); continue; }
        const docIndex = this._sources.length;
        this._sources.push({ name: file.name, bytes });
        const n = pdf.numPages;
        const newPages = [];
        for (let i = 0; i < n; i++) {
          const page = { id: 'p' + (++this._uid), docIndex, pageIndex: i, thumb: null, rotation: 0, name: file.name };
          newPages.push(page);
          this._thumbs.set(page.id, null);
        }
        loaded.push({ pdf, pages: newPages });
      }
      if (!loaded.length) return;

      const addedPages = loaded.flatMap(item => item.pages);
      this.commitPageChange(state => ({ pages: [...state.pages, ...addedPages] }));

      for (const item of loaded) {
        const pdf = item.pdf;
        const newPages = item.pages;
        const n = newPages.length;
        for (let i = 0; i < n; i++) {
          try {
            const page = await pdf.getPage(i + 1);
            const base = page.getViewport({ scale: 1 });
            const scale = Math.min(2, 320 / base.width);
            const vp = page.getViewport({ scale });
            const canvas = document.createElement('canvas');
            canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
            await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
            const thumb = canvas.toDataURL('image/jpeg', 0.82);
            const pid = newPages[i].id;
            this._thumbs.set(pid, thumb);
            this.setState(s => ({ pages: s.pages.map(p => p.id === pid ? { ...p, thumb } : p) }));
          } catch (err) { console.warn('썸네일 실패', err); }
        }
      }
    }

    // ---- selection helpers ----
    setSelection(set) { this.setState({ selection: set }); }

    clickSelect(e, id) {
      const sel = new Set(this.state.selection);
      if (e.metaKey || e.ctrlKey) {
        if (sel.has(id)) sel.delete(id); else sel.add(id);
        this._anchor = id;
      } else if (e.shiftKey && this._anchor) {
        const order = this.state.pages.map(p => p.id);
        const a = order.indexOf(this._anchor), b = order.indexOf(id);
        if (a > -1 && b > -1) { const [lo, hi] = a < b ? [a, b] : [b, a]; for (let i = lo; i <= hi; i++) sel.add(order[i]); }
      } else {
        sel.clear(); sel.add(id); this._anchor = id;
      }
      this.setSelection(sel);
    }

    // ---- pointer: marquee + reorder ----
    onDown(e) {
      if (e.button !== 0) return;
      const card = e.target.closest('[data-pid]');
      if (card) {
        this._down = { id: card.dataset.pid, x: e.clientX, y: e.clientY, moved: false, card };
        const sel = this.state.selection;
        if (!sel.has(this._down.id) && !e.shiftKey && !e.metaKey && !e.ctrlKey) { this.setSelection(new Set([this._down.id])); this._anchor = this._down.id; }
      } else {
        this._marquee = { x: e.clientX, y: e.clientY, add: (e.shiftKey || e.metaKey || e.ctrlKey), base: new Set(this.state.selection) };
        this.marqueeEl.style.display = 'block';
      }
      window.addEventListener('pointermove', this._pm);
      window.addEventListener('pointerup', (ev) => this.onUp(ev), { once: true });
    }

    onMove(e) {
      if (this._down) {
        if (!this._down.moved && Math.hypot(e.clientX - this._down.x, e.clientY - this._down.y) > 6) { this._down.moved = true; this.startDrag(); }
        if (this._dragging) this.updateDrag(e);
      } else if (this._marquee) {
        this.updateMarquee(e);
      }
    }

    onUp(e) {
      window.removeEventListener('pointermove', this._pm);
      if (this._dragging) this.finishDrag();
      else if (this._down && !this._down.moved) this.clickSelect(e, this._down.id);
      else if (this._marquee && !this._marquee.moved) { if (!this._marquee.add) this.setSelection(new Set()); }
      this.marqueeEl.style.display = 'none';
      this.indicatorEl.style.display = 'none';
      this.ghostEl.style.display = 'none';
      document.body.style.cursor = '';
      this._down = null; this._marquee = null; this._dragging = false;
    }

    updateMarquee(e) {
      this._marquee.moved = true;
      const x0 = this._marquee.x, y0 = this._marquee.y;
      const rx = Math.min(x0, e.clientX), ry = Math.min(y0, e.clientY), rw = Math.abs(e.clientX - x0), rh = Math.abs(e.clientY - y0);
      Object.assign(this.marqueeEl.style, { left: rx + 'px', top: ry + 'px', width: rw + 'px', height: rh + 'px' });
      const sel = new Set(this._marquee.add ? this._marquee.base : []);
      this._grid.querySelectorAll('[data-pid]').forEach(c => {
        const r = c.getBoundingClientRect();
        if (!(r.right < rx || r.left > rx + rw || r.bottom < ry || r.top > ry + rh)) sel.add(c.dataset.pid);
      });
      this.setSelection(sel);
    }

    startDrag() {
      this._dragging = true;
      this._insert = null;
      const sel = this.state.selection;
      this._dragIds = (sel.has(this._down.id) && sel.size > 0) ? new Set(sel) : new Set([this._down.id]);
      document.body.style.cursor = 'grabbing';
      const img = this._down.card.querySelector('img');
      this.ghostEl.innerHTML = '';
      const g = document.createElement('img');
      if (img) g.src = img.src;
      g.style.cssText = 'width:96px;border-radius:6px;box-shadow:0 10px 28px rgba(0,0,0,.3);background:#fff;display:block';
      this.ghostEl.appendChild(g);
      if (this._dragIds.size > 1) {
        const b = document.createElement('div');
        b.textContent = this._dragIds.size;
        b.style.cssText = 'position:absolute;top:-9px;right:-9px;background:' + ACCENT + ';color:#fff;border-radius:999px;min-width:23px;height:23px;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;padding:0 6px;font-family:Pretendard,system-ui,sans-serif';
        this.ghostEl.appendChild(b);
      }
      this.ghostEl.style.display = 'block';
    }

    updateDrag(e) {
      this.ghostEl.style.left = (e.clientX + 14) + 'px';
      this.ghostEl.style.top = (e.clientY + 14) + 'px';
      const cards = [...this._grid.querySelectorAll('[data-pid]')].filter(c => !this._dragIds.has(c.dataset.pid));
      const items = cards.map(c => ({ el: c, rect: c.getBoundingClientRect() }));
      const rows = [];
      for (const item of items) {
        const row = rows[rows.length - 1];
        if (!row || Math.abs(item.rect.top - row.top) > 8) {
          rows.push({ items: [item], top: item.rect.top, bottom: item.rect.bottom });
        } else {
          row.items.push(item);
          row.top = Math.min(row.top, item.rect.top);
          row.bottom = Math.max(row.bottom, item.rect.bottom);
        }
      }

      if (!rows.length) {
        this._insert = { beforeId: null };
        this.indicatorEl.style.display = 'none';
        return;
      }

      let rowIndex = rows.length - 1;
      for (let i = 0; i < rows.length; i++) {
        if (e.clientY < rows[i].bottom) { rowIndex = i; break; }
      }

      const row = rows[rowIndex];
      let before = null;
      let indicatorRect = row.items[row.items.length - 1].rect;
      let indicatorLeft = indicatorRect.right + 6;
      for (const item of row.items) {
        if (e.clientX < item.rect.left + item.rect.width / 2) {
          before = item.el;
          indicatorRect = item.rect;
          indicatorLeft = item.rect.left - 9;
          break;
        }
      }
      const nextRow = rows[rowIndex + 1];
      const beforeId = before ? before.dataset.pid : (nextRow ? nextRow.items[0].el.dataset.pid : null);
      this._insert = { beforeId };
      Object.assign(this.indicatorEl.style, { display: 'block', left: indicatorLeft + 'px', top: indicatorRect.top + 'px', height: indicatorRect.height + 'px' });
    }

    finishDrag() {
      if (!this._insert) return;
      const pages = this.state.pages;
      const moving = pages.filter(p => this._dragIds.has(p.id));
      const rest = pages.filter(p => !this._dragIds.has(p.id));
      const beforeId = this._insert && this._insert.beforeId;
      let idx = beforeId ? rest.findIndex(p => p.id === beforeId) : rest.length;
      if (idx < 0) idx = rest.length;
      rest.splice(idx, 0, ...moving);
      this.commitPageChange(() => ({ pages: rest }));
    }

    // ---- actions ----
    rotate(dir) {
      this.commitPageChange(state => {
        if (!state.selection.size) return null;
        return {
          pages: state.pages.map(p => state.selection.has(p.id)
            ? { ...p, rotation: (p.rotation + dir * 90 + 360) % 360 }
            : p),
        };
      });
    }
    deleteSel() {
      this.commitPageChange(state => {
        if (!state.selection.size) return null;
        return {
          pages: state.pages.filter(p => !state.selection.has(p.id)),
          selection: new Set(),
        };
      });
    }

    onKey(e) {
      if (e.target && /input|textarea/i.test(e.target.tagName)) return;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); this.undo(); return; }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); this.setSelection(new Set(this.state.pages.map(p => p.id))); return; }
      if (!this.state.selection.size) { if (e.key === 'Escape') this.setSelection(new Set()); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); this.deleteSel(); }
      else if (e.key === '[') this.rotate(-1);
      else if (e.key === ']') this.rotate(1);
      else if (e.key === 'Escape') this.setSelection(new Set());
    }

    async exportPdf() {
      if (!this.state.pages.length || this.state.exporting) return;
      this.setState({ exporting: true });
      try {
        await this.ensureLibs();
        const { PDFDocument, degrees } = window.PDFLib;
        const out = await PDFDocument.create();
        const cache = {};
        for (const p of this.state.pages) {
          if (!cache[p.docIndex]) cache[p.docIndex] = await PDFDocument.load(this._sources[p.docIndex].bytes);
          const [copied] = await out.copyPages(cache[p.docIndex], [p.pageIndex]);
          const base = copied.getRotation().angle || 0;
          copied.setRotation(degrees((base + p.rotation) % 360));
          out.addPage(copied);
        }
        const bytes = await out.save();
        const blob = new Blob([bytes], { type: 'application/pdf' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = 'merged.pdf'; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      } catch (err) { console.error(err); alert('내보내기 실패: ' + err.message); }
      this.setState({ exporting: false });
    }

    // ---- render ----
    render() {
      const sel = this.state.selection;
      const exporting = this.state.exporting;
      const pages = this.state.pages;
      const hasPages = pages.length > 0;
      const canUndo = this.state.undoStack.length > 0;

      const header = h('header', { className: 'header' },
        h('div', { className: 'header-brand' },
          h('span', { className: 'header-icon', 'aria-hidden': true }),
          h('span', { className: 'header-title' }, 'PDF 편집기'),
          hasPages && h('span', { className: 'header-count' }, pages.length + '페이지')
        ),
        h('div', { className: 'header-actions' },
          h('button', {
            className: 'btn btn-undo',
            disabled: !canUndo,
            onClick: this._undo,
            title: '실행취소 (Cmd/Ctrl+Z)',
            'aria-label': '마지막 편집 실행취소',
          },
            h('span', { 'aria-hidden': true }, '↶'),
            h('span', { className: 'btn-undo-label' }, '실행취소')
          ),
          h('button', { className: 'btn btn-add', onClick: this._addClick }, 'PDF 추가'),
          h('button', {
            className: 'btn btn-export',
            disabled: !hasPages || exporting,
            onClick: this._exportClick,
            style: {
              background: hasPages ? ACCENT : '#c7c6c1',
              cursor: hasPages && !exporting ? 'pointer' : 'default',
              opacity: exporting ? 0.7 : 1,
            },
          }, exporting ? '내보내는 중…' : '내보내기')
        )
      );

      const fileInput = h('input', {
        type: 'file', accept: 'application/pdf,.pdf', multiple: true,
        ref: this._setFileInput, onChange: this._onFileChange, style: { display: 'none' },
      });

      const empty = h('div', { className: 'empty' },
        h('div', { className: 'empty-icon' }, '＋'),
        h('div', { style: { textAlign: 'center', lineHeight: 1.5 } },
          h('div', { className: 'empty-title' }, 'PDF 파일을 이곳에 끌어다 놓으세요'),
          h('div', { className: 'empty-sub' }, '여러 개를 올리면 순서대로 이어집니다')
        ),
        h('button', { className: 'btn btn-choose', onClick: this._addClick }, '파일 선택')
      );

      const cards = pages.map((p, i) => {
        const selected = sel.has(p.id);
        const rot = ((p.rotation % 360) + 360) % 360;
        const swap = rot % 180 !== 0;
        const imgStyle = swap
          ? { maxWidth: '180px', maxHeight: '134px', transform: 'rotate(' + rot + 'deg)', display: 'block', borderRadius: '2px' }
          : { maxWidth: '134px', maxHeight: '180px', transform: 'rotate(' + rot + 'deg)', display: 'block', borderRadius: '2px' };
        return h('div', {
          key: p.id, 'data-pid': p.id, title: p.name,
          style: {
            position: 'relative', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '7px',
            padding: '8px', width: '150px', borderRadius: '9px', cursor: 'grab', userSelect: 'none',
            background: selected ? '#eef3ff' : '#fff',
            border: '1px solid ' + (selected ? 'transparent' : 'rgba(0,0,0,.09)'),
            boxShadow: selected ? '0 0 0 2px ' + ACCENT : '0 1px 2px rgba(0,0,0,.05)',
          },
        },
          h('div', { className: 'card-thumb' },
            p.thumb
              ? h('img', { src: p.thumb, draggable: false, style: imgStyle })
              : h('div', { className: 'thumb-skeleton' })
          ),
          h('div', { className: 'card-index' }, i + 1)
        );
      });

      const main = h('main', { className: 'main', ref: this._setGrid },
        !hasPages ? empty : h('div', { className: 'grid' }, cards)
      );

      const toolbar = sel.size > 0 && h('div', { className: 'toolbar' },
        h('span', { className: 'toolbar-count' }, sel.size + '개 선택'),
        h('div', { className: 'toolbar-sep' }),
        h('button', { className: 'toolbar-btn', onClick: this._rotateL }, '↺ 왼쪽'),
        h('button', { className: 'toolbar-btn', onClick: this._rotateR }, '↻ 오른쪽'),
        h('button', { className: 'toolbar-btn toolbar-btn-danger', onClick: this._deleteSel }, '삭제'),
        h('button', { className: 'toolbar-btn toolbar-btn-mute', onClick: this._clearSel }, '해제')
      );

      return h('div', { className: 'app' }, header, fileInput, main, toolbar);
    }
  }

  ReactDOM.createRoot(document.getElementById('root')).render(h(PdfEditor));
})();
