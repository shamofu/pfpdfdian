/**
 * Runs inside the opaque-origin preview iframe. The paper backgrounds are separate
 * from the single, live document so reflow never clones a user's script or canvas.
 */
export const livePaginationScript = String.raw`
  function createPageLayout(initialZoom, missingContentBounds) {
    const viewport = document.querySelector(".pfpdf-preview-viewport");
    const spread = document.getElementById("pfpdf-spread");
    const layer = document.getElementById("pfpdf-page-layer");
    const papers = document.getElementById("pfpdf-papers");
    const flow = document.getElementById("pfpdf-document-root");
    const end = document.getElementById("pfpdf-flow-end");
    const measure = document.getElementById("pfpdf-paper-measure");
    const blocks = document.getElementById("pfpdf-blocks");
    const wrappedColumns = window.CSS && CSS.supports("column-wrap", "wrap") && CSS.supports("column-height", "100px");
    let zoom = initialZoom;
    let scale = 1;
    let current = 1;
    let frame = 0;
    let previousWidth = 0;
    let previousColumns = 0;
    let previousState = "";
    let jumpPosition = null;
    let geometry;
    let measured = false;
    let fittedPage = 0;
    let fitFailure;
    const cover = flow.querySelector('[data-pfpdf-slot="cover"]');
    const coverReserve = document.getElementById("pfpdf-cover-reserve");

    function publish() {
      const state = [current, papers.children.length, scale, fitFailure].join("/");
      if (previousState === state) return;
      previousState = state;
      postToHost({ type: "pfpdf:page-state", instanceId: INSTANCE_ID,
        currentPage: current, pageCount: papers.children.length, effectiveScale: scale,
        contentFitFallback: fitFailure });
    }

    function pageRect(number) {
      return papers.children[number - 1]?.getBoundingClientRect();
    }

    function jump(number, localY = 0, localX = 0) {
      if (!papers.children.length || !Number.isFinite(number)) return;
      current = Math.min(papers.children.length, Math.max(1, Math.trunc(number)));
      if (zoom === "fit-content" && fittedPage !== current) layout();
      const rect = pageRect(current);
      const top = window.scrollY + rect.top + localY * scale - 8;
      const left = zoom !== "fit-content" && (rect.width > viewport.clientWidth || rect.right < 0 || rect.left >= viewport.clientWidth)
        ? window.scrollX + rect.left + localX * scale - 8 : window.scrollX;
      window.scrollTo(left, top);
      jumpPosition = { x: window.scrollX, y: window.scrollY };
      publish();
    }

    function onScroll() {
      if (!papers.children.length) return;
      if (jumpPosition && jumpPosition.x === window.scrollX && jumpPosition.y === window.scrollY) return;
      jumpPosition = null;
      const readingLine = Math.min(window.innerHeight * 0.25, pageRect(1).height * 0.35);
      const selected = pageRect(current);
      if (selected && selected.top <= readingLine && selected.bottom >= readingLine) return;
      let next = 1;
      for (let i = 0; i < papers.children.length; i += previousColumns || 1) {
        if (pageRect(i + 1).top > readingLine) break;
        next = i + 1;
      }
      current = next;
      if (zoom === "fit-content" && fittedPage !== current) layout();
      publish();
    }

    // Older Electron releases and pages with different column widths use whole
    // blocks. An indivisible tall block expands its sheet without losing content.
    function placeBlocks(width, height, pageArea, gap, columns, rtl, body) {
      const toc = flow.querySelector("[data-pfpdf-template-html]") && (flow.querySelector('[data-pfpdf-slot="toc"]') || flow.querySelector(".pfpdf-toc"));
      const units = [document.getElementById("pfpdf-header"), cover, toc, ...blocks.children, document.getElementById("pfpdf-footer")].filter(Boolean);
      const placements = [];
      const heights = [height];
      let page = 0;
      let used = 0;
      let force = false;
      for (const el of units) {
        let area = pageArea(page + 1);
        el.setAttribute("data-pfpdf-layout-unit", "");
        const measureHeight = () => {
          el.style.boxSizing = "border-box";
          el.style.width = (el === cover || el === toc ? width - area.left - area.right : area.textRight - area.textLeft) + "px";
          const style = getComputedStyle(el);
          return el.offsetHeight + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0);
        };
        let itemHeight = measureHeight();
        if (used && (force || el.hasAttribute("data-pfpdf-break-before") || (itemHeight && used + itemHeight > height - area.top - area.bottom))) {
          page++; used = 0; heights.push(height);
          area = pageArea(page + 1);
          itemHeight = measureHeight();
        }
        placements.push({ el, page, x: (el === cover || el === toc ? area.left : area.textLeft) - body.left, y: area.top - body.top + used });
        used += itemHeight;
        force = el === cover && geometry?.separateCover || el.hasAttribute("data-pfpdf-break-after") || /^(page|always)$/.test(getComputedStyle(el).breakAfter);
        heights[page] = Math.max(height, area.top + used + area.bottom);
      }
      const rowTops = [0];
      for (let i = 0; i < heights.length; i += columns) {
        const tallest = Math.max(...heights.slice(i, i + columns));
        rowTops.push(rowTops[rowTops.length - 1] + tallest + gap);
      }
      for (const { el, page: p, x, y } of placements) {
        const col = rtl ? columns - 1 - p % columns : p % columns;
        el.style.left = col * (width + gap) + x + "px";
        el.style.top = rowTops[Math.floor(p / columns)] + y + "px";
      }
      return { count: heights.length, heights, rowTops };
    }

    function layout() {
      frame = 0;
      const paperStyle = getComputedStyle(measure);
      const width = parseFloat(paperStyle.width);
      const height = parseFloat(paperStyle.height);
      const available = viewport.clientWidth - 16;
      if (!width || !height || available <= 0) return;
      const old = pageRect(current);
      const oldX = old ? Math.max(0, 8 - old.left) / scale : 0;
      const oldY = old ? Math.max(0, 8 - old.top) / scale : 0;
      const oldScale = scale;
      if (!measured) {
        measured = true;
        if (flow.querySelector("[data-pfpdf-template-html]")) {
          geometry = readTemplatePageAreas(document, { width, height }, Boolean(cover), flow.hasAttribute("data-pfpdf-slides"));
        }
      }
      const inset = Math.min(Math.min(width, height) / 4, 18);
      const standard = { left: inset, right: inset, top: inset, bottom: inset, textLeft: inset, textRight: width - inset };
      const body = geometry ? (geometry.startsOnLeft ? geometry.left : geometry.right) : standard;
      const alternate = geometry ? (geometry.startsOnLeft ? geometry.right : geometry.left) : standard;
      const firstArea = geometry?.first || body;
      const pageArea = number => number === 1 ? firstArea : number % 2 ? body : alternate;
      const camera = pageArea(current);
      const fitContent = zoom === "fit-content" && Boolean(geometry);
      fitFailure = zoom === "fit-content" && !geometry ? missingContentBounds : undefined;
      fittedPage = current;
      scale = typeof zoom === "number" ? zoom : available / (fitContent ? camera.textRight - camera.textLeft : width);
      const gap = 8 / scale;
      const columns = typeof zoom !== "number" ? 1 : Math.max(1, Math.floor((available + 8) / (width * scale + 8)));
      const totalWidth = columns * width + (columns - 1) * gap;
      const rtl = getComputedStyle(flow).direction === "rtl";
      spread.style.width = (fitContent ? available : totalWidth * scale) + "px";
      layer.style.width = totalWidth + "px";
      layer.style.transform = "scale(" + scale + ")";
      flow.style.setProperty("--pfpdf-body-bottom", body.bottom + "px");
      flow.style.setProperty("--pfpdf-body-height", height - body.top - body.bottom + "px");
      function setPrintViewport(el, area) {
        el.style.setProperty("--pfpdf-print-vw", (width - area.left - area.right) / 100 + "px");
        el.style.setProperty("--pfpdf-print-vh", (height - area.top - area.bottom) / 100 + "px");
      }
      setPrintViewport(flow, body);
      if (cover) setPrintViewport(cover, firstArea);
      flow.style.left = body.left + "px";
      flow.style.top = body.top + "px";
      flow.style.width = totalWidth - body.left - body.right + "px";
      const differs = a => ["left","right","top","bottom"].some(key => Math.abs(a[key] - body[key]) > 0.25);
      const inlineFirst = !geometry?.separateCover && ["left", "right", "bottom"].every(key => Math.abs(firstArea[key] - body[key]) < 0.25);
      const native = wrappedColumns && !differs(alternate) && (geometry?.separateCover || inlineFirst);
      const shell = flow.querySelector("[data-pfpdf-template-html]");
      if (native && inlineFirst && shell && firstArea.top !== body.top) {
        shell.style.marginTop = firstArea.top - body.top + "px";
      }
      coverReserve.hidden = !(native && geometry?.separateCover);
      if (cover) cover.toggleAttribute("data-pfpdf-standalone-cover", !coverReserve.hidden);
      if (!coverReserve.hidden) {
        const coverColumn = rtl ? columns - 1 : 0;
        flow.style.setProperty("--pfpdf-cover-x", coverColumn * (width + gap) + firstArea.left - body.left + "px");
        flow.style.setProperty("--pfpdf-cover-y", firstArea.top - body.top + "px");
        flow.style.setProperty("--pfpdf-cover-width", width - firstArea.left - firstArea.right + "px");
      }
      let count, rowTops, heights;
      if (native) {
        flow.style.columnCount = String(columns);
        flow.style.columnGap = gap + body.left + body.right + "px";
        flow.style.rowGap = gap + body.top + body.bottom + "px";
        flow.style.setProperty("column-height", height - body.top - body.bottom + "px");
        const last = end.getBoundingClientRect();
        const first = flow.getBoundingClientRect();
        const row = Math.max(0, Math.floor((last.top - first.top + 0.1) / ((height + gap) * scale)));
        const inline = rtl ? first.right - last.right : last.left - first.left;
        const col = Math.max(0, Math.min(columns - 1, Math.round(inline / ((width + gap) * scale))));
        count = row * columns + col + 1;
      } else {
        flow.classList.add("pfpdf-block-pagination");
        ({ count, rowTops, heights } = placeBlocks(width, height, pageArea, gap, columns, rtl, body));
      }
      const rows = Math.ceil(count / columns);
      const totalHeight = rowTops ? rowTops[rows] - gap : rows * (height + gap) - gap;
      if (count < columns) {
        spread.style.width = (count * width + (count - 1) * gap) * scale + "px";
      }
      layer.style.left = (fitContent ? -camera.textLeft * scale : rtl && count < columns ? -(columns - count) * (width + gap) * scale : 0) + "px";
      spread.style.height = totalHeight * scale + "px";
      while (papers.children.length > count) papers.lastElementChild.remove();
      for (let i = 0; i < count; i++) {
        let paper = papers.children[i];
        if (!paper) {
          paper = document.createElement("div");
          paper.className = "pfpdf-page-canvas";
          paper.dataset.pageNumber = String(i + 1);
          papers.appendChild(paper);
        }
        const row = Math.floor(i / columns);
        const col = rtl ? columns - 1 - i % columns : i % columns;
        paper.style.top = (rowTops ? rowTops[row] : row * (height + gap)) + "px";
        paper.style.left = col * (width + gap) + "px";
        paper.style.width = width + "px";
        paper.style.height = (heights ? heights[i] : height) + "px";
      }
      if (cover && geometry?.separateCover) {
        const paper = pageRect(1);
        const bounds = cover.getBoundingClientRect();
        // Cover artwork can extend into the print margins on all four sides.
        const insets = [paper.top - bounds.top, bounds.right - paper.right,
          bounds.bottom - paper.bottom, paper.left - bounds.left];
        cover.style.setProperty("--pfpdf-cover-paper-clip", "inset(" + insets.map(n => n / scale + "px").join(" ") + ")");
      }
      const moved = old && (scale !== oldScale || available !== previousWidth || columns !== previousColumns);
      previousWidth = available;
      previousColumns = columns;
      current = Math.min(current, count);
      if (moved) jump(current, oldY, oldX);
      publish();
    }

    function schedule() {
      if (!frame && window.requestAnimationFrame) frame = requestAnimationFrame(layout);
    }

    function scanBreaks() {
      let pending = false;
      let seenContent = false;
      const list = Array.from(blocks.children);
      for (const block of list) {
        block.removeAttribute("data-pfpdf-break-before");
        block.removeAttribute("data-pfpdf-break-after");
      }
      const breaks = /^(?:page|always|left|right|recto|verso)$/;
      const toc = flow.querySelector('[data-pfpdf-slot="toc"]');
      if (toc) {
        toc.removeAttribute("data-pfpdf-toc-break");
        if (breaks.test(getComputedStyle(toc).breakAfter)) toc.setAttribute("data-pfpdf-toc-break", "");
      }
      const slides = flow.hasAttribute("data-pfpdf-slides");
      const values = list.map(block => {
        const child = block.firstElementChild;
        const style = child && getComputedStyle(child);
        return { before: breaks.test(style?.breakBefore), after: breaks.test(style?.breakAfter),
          heading: slides && child?.matches("h1, h2"), marker: child?.hasAttribute("data-pfpdf-page-break") };
      });
      let next = 0;
      for (const block of list) {
        const { before, after, heading, marker } = values[next++];
        if (heading) block.firstElementChild.classList.add("pfpdf-slide-title");
        block.toggleAttribute("data-pfpdf-break-before", !marker && (pending || before || (seenContent && heading)));
        block.toggleAttribute("data-pfpdf-break-after", after);
        pending = marker ? seenContent : after;
        if (!marker) seenContent = true;
      }
    }

    scanBreaks();
    layout();
    window.addEventListener("resize", schedule);
    document.addEventListener("load", schedule, true);
    document.fonts?.addEventListener("loadingdone", schedule);
    const sizeObserver = window.ResizeObserver && new ResizeObserver(schedule);
    sizeObserver?.observe(viewport);
    sizeObserver?.observe(flow);
    for (const el of blocks.children) sizeObserver?.observe(el);
    for (const id of ["pfpdf-header", "pfpdf-footer"]) {
      const el = document.getElementById(id);
      if (el) sizeObserver?.observe(el);
    }
    new MutationObserver(changes => {
      if (changes.some(change => change.target === blocks)) {
        scanBreaks();
        for (const change of changes) {
          if (change.target !== blocks) continue;
          for (const el of change.removedNodes) if (el.nodeType === 1) sizeObserver?.unobserve(el);
          for (const el of change.addedNodes) if (el.nodeType === 1) sizeObserver?.observe(el);
        }
      }
      schedule();
    }).observe(flow, { childList: true, characterData: true, subtree: true });
    return {
      setZoom(mode) {
        if (mode !== "fit-width" && mode !== "fit-content" && !(Number.isFinite(mode) && mode > 0)) return;
        zoom = mode;
        layout();
      },
      jump, onScroll, currentRect() { return pageRect(current); },
      selectAt(x, y) {
        for (const paper of papers.children) {
          const rect = paper.getBoundingClientRect();
          if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
            current = Number(paper.dataset.pageNumber);
            if (zoom === "fit-content" && fittedPage !== current) layout();
            publish();
            break;
          }
        }
      },
      refresh() { scanBreaks(); schedule(); }
    };
  }
`;
