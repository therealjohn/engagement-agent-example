(() => {
  const content = document.querySelector("[data-slot='docs'] article");
  if (!content || typeof window.HTMLDialogElement?.prototype.showModal !== "function") return;
  const images = [...content.querySelectorAll("img[src]")].filter((image) => image.alt.trim() && !image.closest("a"));
  const diagrams = content.querySelectorAll("pre.mermaid");
  if (!images.length && !diagrams.length) return;

  const dialog = document.createElement("dialog");
  dialog.className = "docs-media-dialog";
  dialog.setAttribute("aria-labelledby", "docs-media-title");
  dialog.innerHTML = `
    <div class="docs-media-toolbar">
      <h2 id="docs-media-title"></h2>
      <div class="docs-media-actions" role="group" aria-label="Preview controls">
        <button type="button" data-zoom="out" aria-label="Zoom out">−</button>
        <button type="button" data-zoom="fit" aria-label="Fit to window">Fit</button>
        <button type="button" data-zoom="in" aria-label="Zoom in">+</button>
        <button type="button" data-close-preview autofocus>Close</button>
      </div>
    </div>
    <div class="docs-media-viewport" role="region" aria-label="Zoomable preview" tabindex="0">
      <div class="docs-media-canvas"></div>
    </div>`;
  document.body.append(dialog);

  const viewport = dialog.querySelector(".docs-media-viewport");
  const canvas = dialog.querySelector(".docs-media-canvas");
  const title = dialog.querySelector("h2");
  const zoomOut = dialog.querySelector("[data-zoom='out']");
  const zoomIn = dialog.querySelector("[data-zoom='in']");
  const zoomLevels = [1, 1.5, 2, 3];
  let view;
  let zoom = 0;

  function resize() {
    if (!dialog.open || !view) return;
    const style = window.getComputedStyle(canvas);
    const width = viewport.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const height = viewport.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    const fit = Math.max(1, Math.min(width, height * view.ratio));
    canvas.style.setProperty("--docs-media-width", `${fit * zoomLevels[zoom]}px`);
    zoomOut.disabled = zoom === 0;
    zoomIn.disabled = zoom === zoomLevels.length - 1;
  }

  function open(media, trigger, kind) {
    if (dialog.open) return;
    const { width, height } = media.getBoundingClientRect();
    const box = media.viewBox?.baseVal;
    const ratio = box?.width && box.height
      ? box.width / box.height
      : (media.naturalWidth || width) / (media.naturalHeight || height);
    if (!Number.isFinite(ratio) || ratio <= 0) return;

    // Keep the original SVG and its internal IDs; cloning can break Mermaid markers.
    const placeholder = document.createElement("span");
    placeholder.className = "docs-media-placeholder";
    placeholder.setAttribute("aria-hidden", "true");
    placeholder.style.setProperty("block-size", `${height}px`);
    media.replaceWith(placeholder);
    canvas.append(media);
    view = { media, trigger, placeholder, ratio };
    title.textContent = kind === "diagram" ? "Diagram preview" : "Image preview";
    zoom = 0;
    dialog.showModal();
    resize();
    viewport.scrollTo(0, 0);
  }

  function attach(media, block, kind) {
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "docs-media-expand";
    trigger.textContent = `Expand ${kind}`;
    trigger.setAttribute("aria-haspopup", "dialog");

    block.before(trigger);
    media.classList.add("docs-media-zoomable");
    trigger.addEventListener("click", () => open(media, trigger, kind));
    media.addEventListener("click", () => open(media, trigger, kind));
  }

  images.forEach((image) => {
    attach(image, image.closest("p, figure") || image, "image");
  });

  diagrams.forEach((block) => {
    const rendered = block.querySelector("svg");
    if (rendered) {
      attach(rendered, block, "diagram");
      return;
    }

    const observer = new MutationObserver(() => {
      const svg = block.querySelector("svg");
      if (!svg) return;
      observer.disconnect();
      attach(svg, block, "diagram");
    });
    observer.observe(block, { childList: true });
  });

  dialog.querySelectorAll("[data-zoom]").forEach((button) => {
    button.addEventListener("click", () => {
      switch (button.dataset.zoom) {
        case "out": zoom = Math.max(0, zoom - 1); break;
        case "in": zoom = Math.min(zoomLevels.length - 1, zoom + 1); break;
        default: zoom = 0;
      }
      resize();
      if (zoom === 0) viewport.scrollTo(0, 0);
      if (button.disabled) dialog.querySelector("[data-zoom='fit']").focus();
    });
  });
  dialog.querySelector("[data-close-preview]").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => {
    if (!view) return;
    const { placeholder, media, trigger } = view;
    view = undefined;
    placeholder.replaceWith(media);
    trigger.focus({ preventScroll: true });
  });
  window.addEventListener("resize", resize);
})();
