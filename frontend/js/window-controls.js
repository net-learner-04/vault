class VaultWindowControls extends HTMLElement {
  connectedCallback() {
    if (this.childElementCount) return;
    const decorative = this.hasAttribute("decorative");
    const staticSize = decorative || this.hasAttribute("static-size");
    const control = (icon, action, label, passive) => {
      const classes = `win-title-btn win-title-btn--${icon}`;
      if (passive) return `<span class="${classes}" aria-hidden="true"></span>`;
      return `<button type="button" class="${classes}" data-window-action="${action}" title="${label}" aria-label="${label}"></button>`;
    };
    const closeLabel = this.hasAttribute("sign-out") ? "Sign out" : "Close";
    const controls = this.hasAttribute("close-only") ? "" : `
      ${control("min", "minimize", "Minimize", staticSize)}
      ${control("max", "maximize", "Maximize", staticSize)}`;
    this.innerHTML = `${controls}${control("close", "close", closeLabel, decorative)}`;
    if (decorative) return;
    const panel = this.closest(".win-window");

    this.addEventListener("click", event => {
      const action = event.target.closest("button")?.dataset.windowAction;
      if (action === "minimize") {
        panel.classList.toggle("win-window--minimized");
        this.updateButtons(panel);
      } else if (action === "maximize") {
        if (panel.classList.contains("win-window--minimized")) {
          panel.classList.remove("win-window--minimized");
          panel.classList.add("win-window--maximized");
        } else {
          panel.classList.toggle("win-window--maximized");
        }
        this.updateButtons(panel);
      } else if (action === "close") {
        this.closeWindow();
      }
    });
  }

  updateButtons(panel) {
    const minimized = panel.classList.contains("win-window--minimized");
    const maximized = !minimized && panel.classList.contains("win-window--maximized");
    const minimize = this.querySelector('[data-window-action="minimize"]');
    const maximize = this.querySelector('[data-window-action="maximize"]');
    minimize.title = minimized ? "Restore" : "Minimize";
    maximize.title = maximized ? "Restore Down" : "Maximize";
    minimize.setAttribute("aria-label", minimize.title);
    maximize.setAttribute("aria-label", maximize.title);
    minimize.classList.toggle("win-title-btn--restore", minimized);
    maximize.classList.toggle("win-title-btn--restore", maximized);
  }

  closeWindow() {
    const closeTo = this.getAttribute("close-to");
    if (this.hasAttribute("sign-out")) {
      auth.logout();
    } else if (closeTo) {
      window.location.assign(closeTo);
    } else {
      this.dispatchEvent(new Event("vault-window-close", {bubbles: true}));
    }
  }
}

customElements.define("vault-window-controls", VaultWindowControls);
