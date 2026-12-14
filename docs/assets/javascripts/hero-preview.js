(() => {
  const preview = document.querySelector("[data-hero-preview]");
  if (!preview) return;

  const title = document.querySelector("[data-hero-title]");
  const promises = [...title.querySelectorAll("[data-preview-promise]")];
  const scenes = [...preview.querySelectorAll("[data-preview-scene]")];
  const choices = [...preview.querySelectorAll("[data-preview-choice]")];
  const controls = preview.querySelector("[data-preview-controls]");
  const playback = preview.querySelector("[data-preview-playback]");
  const decisions = [...preview.querySelectorAll("[data-preview-decision]")];
  const result = preview.querySelector("[data-preview-result]");
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  scenes.forEach((scene) => {
    const message = scene.querySelector(".ea-teams__message");
    let delay = 240;
    const tokens = message.textContent.split(/(\s+)/).map((token) => {
      if (!token.trim()) return document.createTextNode(token);
      const word = document.createElement("span");
      word.className = "ea-teams__word";
      word.textContent = token;
      word.style.setProperty("--ea-word-delay", `${delay}ms`);
      delay += 34 + Math.min(token.length * 3, 26) + (/[.!?]$/.test(token) ? 140 : 0);
      return word;
    });
    message.replaceChildren(...tokens);
    scene.style.setProperty("--ea-card-delay", `${delay + 140}ms`);
  });

  let active = 0;
  let playing = !reducedMotion.matches;
  let hovered = false;
  let titleVisible = !("IntersectionObserver" in window);
  let previewVisible = titleVisible;
  let timeout;

  function schedule() {
    window.clearTimeout(timeout);
    if (!playing || !(titleVisible || previewVisible) || document.hidden || hovered) return;
    if (preview.contains(document.activeElement) && document.activeElement !== playback) return;
    timeout = window.setTimeout(() => {
      select((active + 1) % scenes.length);
      schedule();
    }, 8500);
  }

  function select(index) {
    const previous = active;
    active = index;
    scenes.forEach((scene, i) => {
      const selected = i === active;
      scene.toggleAttribute("data-active", selected);
      scene.toggleAttribute("data-stream", selected && !reducedMotion.matches);
      scene.inert = !selected;
      scene.setAttribute("aria-hidden", String(!selected));
    });
    choices.forEach((choice) => {
      choice.setAttribute("aria-pressed", String(choice.dataset.previewChoice === scenes[active].id));
    });
    promises.forEach((promise) => {
      promise.toggleAttribute("data-active", promise.dataset.previewPromise === scenes[active].id);
      if (previous !== active) {
        promise.toggleAttribute("data-leaving", promise.dataset.previewPromise === scenes[previous].id);
      }
    });
  }

  function setPlaying(next) {
    playing = next;
    playback.textContent = playing ? "Pause" : "Play";
    playback.setAttribute("aria-label", playing ? "Pause automatic previews" : "Play automatic previews");
    schedule();
  }

  function updateVisibility() {
    preview.toggleAttribute("data-in-view", previewVisible && !document.hidden);
    schedule();
  }

  select(0);
  preview.setAttribute("data-ready", "");
  title.setAttribute("data-ready", "");
  promises.forEach((promise) => { promise.hidden = false; });
  scenes.forEach((scene) => { scene.hidden = false; });
  controls.hidden = false;
  setPlaying(playing);
  updateVisibility();

  choices.forEach((choice) => {
    choice.addEventListener("click", () => {
      const index = scenes.findIndex((scene) => scene.id === choice.dataset.previewChoice);
      if (index === -1) return;
      select(index);
      setPlaying(false);
    });
  });
  playback.addEventListener("click", () => setPlaying(!playing));

  decisions.forEach((button) => {
    button.addEventListener("click", () => {
      setPlaying(false);
      decisions.forEach((decision) => decision.setAttribute("aria-pressed", String(decision === button)));
      result.textContent = button.dataset.previewDecision === "accept"
        ? "Time accepted in the preview. No invitation sent."
        : "Proposal discarded in the preview. No invitation sent.";
    });
  });

  preview.addEventListener("pointerenter", (event) => {
    if (event.pointerType !== "mouse") return;
    hovered = true;
    schedule();
  });
  preview.addEventListener("pointerleave", (event) => {
    if (event.pointerType !== "mouse") return;
    hovered = false;
    schedule();
  });
  preview.addEventListener("focusin", schedule);
  preview.addEventListener("focusout", () => queueMicrotask(schedule));
  document.addEventListener("visibilitychange", updateVisibility);
  reducedMotion.addEventListener("change", (event) => {
    if (event.matches) {
      scenes[active].removeAttribute("data-stream");
      setPlaying(false);
    }
  });

  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        const visible = entry.intersectionRatio >= 0.2;
        if (entry.target === title) titleVisible = visible;
        else previewVisible = visible;
      });
      updateVisibility();
    }, { threshold: 0.2 });
    observer.observe(title);
    observer.observe(preview);
  }
})();
