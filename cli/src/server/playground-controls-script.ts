export const PLAYGROUND_CONTROLS_SCRIPT = `
    async function buildOfficePreview(url, body, format) {
      const panel = document.createElement('div');
      panel.style.cssText = 'display:flex;flex-direction:column;height:100%;gap:12px;padding:12px;box-sizing:border-box;color:#1f2937';
      const download = document.createElement('a');
      download.href = url;
      download.download = 'document.' + format;
      download.style.color = '#1d4ed8';
      download.textContent = 'Download editable ' + format.toUpperCase();
      panel.appendChild(download);
      const label = document.createElement('p');
      label.textContent = 'HTML source preview — Office layout may differ';
      panel.appendChild(label);
      const response = await fetch('/render', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({}, body, { format: 'html' })),
      });
      if (!response.ok) {
        label.textContent = 'HTML source preview failed (HTTP ' + response.status + '). The Office download is ready.';
        return panel;
      }
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-same-origin allow-scripts');
      frame.style.cssText = 'flex:1;min-height:0;width:100%;border:0';
      frame.srcdoc = await response.text();
      panel.appendChild(frame);
      return panel;
    }

    /* Render format menu */
    function setFormat(fmt) {
      if (document.getElementById('runtime').value === 'browser' && !['html', 'pdf'].includes(fmt)) throw new Error('Browser runtime supports HTML and PDF');
      currentFormat = fmt;
      document.getElementById('renderBtn').textContent = 'Render ' + fmt.toUpperCase();
      document.getElementById('checkHtml').innerHTML = fmt === 'html' ? '&#10003;' : '&nbsp;';
      document.getElementById('checkPdf').innerHTML = fmt === 'pdf' ? '&#10003;' : '&nbsp;';
      document.getElementById('checkPng').innerHTML = fmt === 'png' ? '&#10003;' : '&nbsp;';
      document.getElementById('checkDocx').innerHTML = fmt === 'docx' ? '&#10003;' : '&nbsp;';
      document.getElementById('checkPptx').innerHTML = fmt === 'pptx' ? '&#10003;' : '&nbsp;';
      document.getElementById('checkGfm').innerHTML = fmt === 'gfm' ? '&#10003;' : '&nbsp;';
      document.getElementById('checkAzure').innerHTML = fmt === 'gfm-azure-devops' ? '&#10003;' : '&nbsp;';
      updateOutputOptions();
      if (['pdf', 'png', 'gfm', 'gfm-azure-devops'].includes(fmt)) document.getElementById('outputOptions').open = true;
      closeRenderMenu();
      markPreviewStale();
      writeUrlState();
    }

    function toggleRenderMenu(e) {
      e.stopPropagation();
      document.getElementById('renderMenu').classList.toggle('open');
    }

    function closeRenderMenu() {
      document.getElementById('renderMenu').classList.remove('open');
    }

    document.addEventListener('click', closeRenderMenu);

    function toggleTimestamp() {
      document.getElementById('timestampUrlField').hidden = !document.getElementById('timestampEnabled').checked;
      if (routingReady) markPreviewStale();
      writeUrlState();
    }

    function updateOutputOptions() {
      document.getElementById('markdownOptions').hidden = currentFormat !== 'gfm' && currentFormat !== 'gfm-azure-devops';
      document.getElementById('pdfOptions').hidden = currentFormat !== 'pdf';
      document.getElementById('runtimeOriginControl').hidden = !usesBrowserPreview();
      document.getElementById('pngOptions').hidden = currentFormat !== 'png';
    }

    /* URL routing — toolbar state is serialized to the query string so a
       configured playground is shareable and survives a reload. Only
       non-default values are written, keeping shared links short. */
    const DEFAULT_TSA = 'http://timestamp.digicert.com';
    const MARGIN_PARAMS = { mt: 'marginTop', mb: 'marginBottom', ml: 'marginLeft', mr: 'marginRight' };

    function customPageSize(value) {
      if (!/^[0-9]+(?:[.][0-9]+)?x[0-9]+(?:[.][0-9]+)?$/.test(value || '')) return;
      const [width, height] = value.split('x').map(Number);
      if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) return { width, height, unit: 'mm' };
    }

    function setPageSizeSelection(select, value) {
      if (![...select.options].some(option => option.value === value)) {
        const size = customPageSize(value);
        if (!size) return;
        select.add(new Option(size.width + ' × ' + size.height + ' mm', value));
      }
      select.value = value;
    }

    function writeUrlState() {
      if (!routingReady) return;
      const p = new URLSearchParams();
      if (document.getElementById('documentTheme').value !== 'facet') p.set('theme', document.getElementById('documentTheme').value);
      if (document.body.classList.contains('mode-fill')) p.set('mode', 'fill');
      if (document.body.dataset.editorTab === 'theme') {
        p.set('tab', 'theme');
        const workspaceTheme = document.getElementById('workspaceTheme').value;
        if (workspaceTheme) p.set('workspaceTheme', workspaceTheme);
      }
      const example = document.getElementById('example').value;
      if (example && example !== 'datasheet') p.set('example', example);
      if (currentFormat !== 'html') p.set('format', currentFormat);
      if (!document.getElementById('markdownOptions').hidden && document.getElementById('markdownStyle').value === 'portable') p.set('markdownStyle', 'portable');
      if (document.getElementById('runtime').value !== 'server') p.set('runtime', document.getElementById('runtime').value);
      const runtimeOrigin = document.getElementById('runtimeOrigin').value.trim();
      if (runtimeOrigin) p.set('runtimeOrigin', runtimeOrigin);
      if (currentFormat === 'png') {
        const width = document.getElementById('pngWidth').value;
        const height = document.getElementById('pngHeight').value;
        const selector = document.getElementById('pngSelector').value;
        const viewport = document.getElementById('pngViewport').value.trim();
        if (width) p.set('pngWidth', width);
        if (height) p.set('pngHeight', height);
        if (selector !== 'body') p.set('pngSelector', selector);
        if (viewport) p.set('pngViewport', viewport);
        if (document.getElementById('pngAutocrop').checked) {
          p.set('pngAutocrop', '1');
          const padding = document.getElementById('pngAutocropPadding').value;
          if (padding) p.set('pngAutocropPadding', padding);
        }
      }
      const pageSize = document.getElementById('pageSize').value;
      if (pageSize) p.set('pageSize', pageSize);
      if (document.getElementById('landscape').checked) p.set('landscape', '1');
      if (document.getElementById('debug').checked) p.set('debug', '1');
      if (document.getElementById('debugTypography').checked) p.set('debugTypography', '1');
      for (const key in MARGIN_PARAMS) {
        const v = document.getElementById(MARGIN_PARAMS[key]).value;
        if (v !== '') p.set(key, v);
      }
      if (document.getElementById('timestampEnabled').checked) {
        p.set('timestamp', '1');
        const tsa = document.getElementById('timestampUrl').value.trim();
        if (tsa && tsa !== DEFAULT_TSA) p.set('tsa', tsa);
      }
      const qs = p.toString();
      history.replaceState(null, '', qs ? '?' + qs : location.pathname);
    }

    // Applies all toolbar state from the URL. The example dropdown is set here so
    // the URL stays consistent immediately; its editor content is swapped in later,
    // once the Monaco editors exist.
    function applyUrlToolbar(p) {
      const example = p.get('example');
      if (example && EXAMPLES[example]) document.getElementById('example').value = example;
      const pageSize = p.get('pageSize');
      if (pageSize) setPageSizeSelection(document.getElementById('pageSize'), pageSize.toLowerCase());
      document.getElementById('landscape').checked = p.get('landscape') === '1';
      document.getElementById('debug').checked = p.get('debug') === '1';
      document.getElementById('debugTypography').checked = p.get('debugTypography') === '1';
      for (const key in MARGIN_PARAMS) {
        if (p.has(key)) document.getElementById(MARGIN_PARAMS[key]).value = p.get(key);
      }
      if (p.get('timestamp') === '1') {
        document.getElementById('timestampEnabled').checked = true;
        const tsa = p.get('tsa');
        if (tsa) document.getElementById('timestampUrl').value = tsa;
        toggleTimestamp();
      }
      document.getElementById('markdownStyle').value = p.get('markdownStyle') === 'portable' ? 'portable' : 'auto';
      const format = p.get('format');
      if (['pdf', 'png', 'docx', 'pptx', 'gfm', 'gfm-azure-devops'].includes(format)) setFormat(format);
      if (p.has('runtimeOrigin')) document.getElementById('runtimeOrigin').value = p.get('runtimeOrigin');
      if (p.get('runtime') === 'browser') setRuntime('browser');
      if (p.has('pngWidth')) document.getElementById('pngWidth').value = p.get('pngWidth');
      if (p.has('pngHeight')) document.getElementById('pngHeight').value = p.get('pngHeight');
      if (p.has('pngSelector')) document.getElementById('pngSelector').value = p.get('pngSelector');
      if (p.has('pngViewport')) document.getElementById('pngViewport').value = p.get('pngViewport');
      document.getElementById('pngAutocrop').checked = p.get('pngAutocrop') === '1';
      if (p.has('pngAutocropPadding')) {
        document.getElementById('pngAutocropPadding').value = p.get('pngAutocropPadding');
      }
      const mode = p.get('mode');
      if (mode === 'fill') setMode('fill');
      if (p.get('tab') === 'theme' || mode === 'theme') switchTab('theme');
    }

    // Controls without an existing inline handler need a listener to keep the URL in sync.
    function bindUrlSync() {
      ['pageSize', 'landscape', 'debug', 'debugTypography', 'marginTop', 'marginBottom', 'marginLeft', 'marginRight',
       'timestampUrl', 'pngWidth', 'pngHeight', 'pngSelector', 'pngViewport',
       'pngAutocrop', 'pngAutocropPadding', 'runtimeOrigin']
        .forEach(function(id) {
          const el = document.getElementById(id);
          const ev = (el.type === 'checkbox' || el.tagName === 'SELECT') ? 'change' : 'input';
          el.addEventListener(ev, function() { markPreviewStale(); writeUrlState(); });
        });
    }

    function initUrlRouting() {
      applyUrlToolbar(new URLSearchParams(location.search));
      bindUrlSync();
      routingReady = true;
    }

    /* Log dialog */
    function openLogs() {
      document.getElementById('logOverlay').classList.add('open');
    }

    function closeLogs() {
      document.getElementById('logOverlay').classList.remove('open');
    }

    function onOverlayClick(e) {
      if (e.target === document.getElementById('logOverlay')) closeLogs();
    }

    function clearLogs() {
      document.getElementById('logsBody').innerHTML = '';
      const badge = document.getElementById('logsBadge');
      badge.style.display = 'none';
      badge.className = 'badge';
      badge.textContent = '0';
      document.getElementById('logStatusText').innerHTML = '';
      const dot = document.getElementById('logsDot');
      dot.style.display = 'none';
      dot.className = 'dot';
      document.querySelector('.log-dialog').classList.remove('has-errors');
      renderHadError = false;
    }

    function formatErrorBlock(raw) {
      const text = String(raw || '');
      const lines = text.split('\\n');

      // Try to parse structured build errors (esbuild/vite style)
      // Patterns: "file:line:col: error: message" or "ERROR: message"
      const locMatch = text.match(/^(?:.*?\\n)?\\s*([\\/\\w._-]+\\.\\w+):([\\d]+):([\\d]+):?\\s*(error|warning)?:?\\s*(.*)$/m);
      const codeLines = [];
      const otherLines = [];
      let inCodeBlock = false;

      for (const line of lines) {
        // Lines with line numbers like "  42 |  code" or leading caret "     ^"
        if (/^\\s*\\d+\\s*[|\\u2502]/.test(line) || /^\\s*[~^]+\\s*$/.test(line) || /^\\s*\\|\\s*\\^/.test(line)) {
          codeLines.push(line);
          inCodeBlock = true;
        } else if (inCodeBlock && /^\\s*$/.test(line)) {
          inCodeBlock = false;
        } else {
          otherLines.push(line);
        }
      }

      const el = document.createElement('div');
      el.className = 'log-error-block';

      // Title
      if (locMatch) {
        const title = document.createElement('div');
        title.className = 'error-title';
        title.textContent = locMatch[5] || 'Build error';
        el.appendChild(title);

        const loc = document.createElement('div');
        loc.className = 'error-location';
        loc.textContent = locMatch[1] + ':' + locMatch[2] + ':' + locMatch[3];
        el.appendChild(loc);
      } else {
        // Extract first meaningful line as title
        const firstLine = otherLines.find(l => l.trim()) || 'Error';
        const title = document.createElement('div');
        title.className = 'error-title';
        title.textContent = firstLine.replace(/^(error|Error):?\\s*/, '');
        el.appendChild(title);
      }

      // Code snippet block
      if (codeLines.length > 0) {
        const code = document.createElement('div');
        code.className = 'error-code';
        code.innerHTML = codeLines.map(function(line) {
          const escaped = escapeHtml(line);
          if (/^\\s*[~^]+\\s*$/.test(line) || /^\\s*\\|\\s*\\^/.test(line)) {
            return '<span class="caret-line">' + escaped + '</span>';
          }
          // Highlight the error line (often has no | prefix or is marked)
          const numMatch = line.match(/^\\s*(\\d+)\\s*[|\\u2502]/);
          if (numMatch && locMatch && numMatch[1] === locMatch[2]) {
            return '<span class="line-error">' + escaped + '</span>';
          }
          return '<span class="line-normal">' + escaped + '</span>';
        }).join('\\n');
        el.appendChild(code);
      }

      // Remaining detail lines (skip the first if already used as title, skip empty leading/trailing)
      const detail = otherLines
        .filter(function(l, i) {
          if (locMatch) return !l.match(/^\\s*([\\/\\w._-]+\\.\\w+):[\\d]+:[\\d]+/);
          return i > 0 || !l.trim();
        })
        .join('\\n').trim();

      if (detail) {
        const detailEl = document.createElement('div');
        detailEl.className = 'error-detail';
        detailEl.textContent = detail;
        el.appendChild(detailEl);
      }

      return el;
    }

    function addLog(stage, message, elapsed, duration) {
      const body = document.getElementById('logsBody');
      const badge = document.getElementById('logsBadge');
      const dot = document.getElementById('logsDot');
      const dialog = document.querySelector('.log-dialog');

      if (stage === 'error') {
        body.appendChild(formatErrorBlock(message));
        dialog.classList.add('has-errors');
        badge.className = 'badge error';
        dot.className = 'dot error';
        renderHadError = true;
      } else {
        const time = duration != null ? '+' + (duration / 1000).toFixed(1) + 's' : '';
        const entry = document.createElement('div');
        entry.className = 'log-entry';
        entry.innerHTML =
          '<span class="log-time">' + time + '</span>' +
          '<span class="log-stage ' + stage + '">' + stage + '</span>' +
          '<span class="log-msg">' + escapeHtml(message) + '</span>';
        body.appendChild(entry);

        if (stage === 'done') {
          badge.className = 'badge done';
          dot.className = 'dot';
        } else {
          if (!renderHadError) badge.className = 'badge';
        }
      }

      body.scrollTop = body.scrollHeight;
      const count = body.children.length;
      badge.textContent = count;
      badge.style.display = 'inline-block';
      dot.style.display = 'block';
    }

    function showTimings(timings) {
      if (!Array.isArray(timings)) return;
      timings.forEach(function(timing) {
        addLog('timing', timing.description, undefined, timing.durationMs);
      });
    }

    function setLogStatus(text, spinner) {
      const el = document.getElementById('logStatusText');
      el.innerHTML = spinner ? '<span class="log-spinner"></span>' + escapeHtml(text) : escapeHtml(text);
    }

    function escapeHtml(s) {
      return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    }

    const PREVIEW_TEXT = {
      idle: 'Click "Render" to preview your template',
      stale: 'Preview out of date. Refresh to apply your changes.',
      rendering: 'Rendering\\u2026',
      done: 'Rendered',
      error: 'Render failed',
    };

    function setPreviewState(state, detail, timings) {
      document.getElementById('previewBanner').className = 'preview-banner ' + state;
      document.getElementById('previewText').textContent = detail || PREVIEW_TEXT[state];
      document.getElementById('previewTimings').textContent = formatPreviewTimings(timings);
      document.getElementById('refreshPreview').hidden = state !== 'stale' && state !== 'error';
    }

    function formatPreviewTimings(timings) {
      if (!Array.isArray(timings) || !timings.length) return '';
      return timings
        .map(function(t) { return t.description + ' ' + (t.durationMs / 1000).toFixed(1) + 's'; })
        .join(' \\u00b7 ');
    }

    let previewHasRender = false;
    let previewRevision = 0;

    function markPreviewStale() {
      previewRevision++;
      if (!previewHasRender && !previewRendering) return;
      window.FacetPlayground?.invalidateBrowserPage();
      setPreviewState('stale');
    }

    function publishPreview(content) {
      const preview = document.getElementById('preview');
      for (const child of [...preview.children]) if (child !== content) child.remove();
      if (content.parentElement !== preview) preview.append(content);
      content.classList.remove('preview-pending');
      content.inert = false;
      previewHasRender = true;
    }

    // An <iframe> fires no error event for an HTTP failure — it renders the JSON
    // error envelope as a document instead. /results is same-origin, so read it
    // back. A real PDF is drawn by the browser's viewer and exposes no such text.
    function previewFrameHasError(frame) {
      let text;
      try {
        const body = frame.contentDocument && frame.contentDocument.body;
        text = body ? body.textContent.trim() : '';
      } catch (e) {
        return;
      }
      return text.charAt(0) === '{' && text.indexOf('"error"') !== -1;
    }

    // Surfaces a result that failed to load — an evicted cache entry (404) or,
    // with --api-key, a subresource the browser cannot authenticate (401).
    function onPreviewLoadError(url) {
      setPreviewState('error', 'Could not load the render. Refresh to try again.');
      addLog('error', 'The server did not return the render at ' + url);
    }

`;
