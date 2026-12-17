class VaultWindowControls extends HTMLElement {
  connectedCallback() {
    if (this.childElementCount) return;
    const decorative = this.hasAttribute("decorative");
    const sizeIcons = this.hasAttribute("close-only") ? "" : `
      <span class="win-title-btn win-title-btn--min" aria-hidden="true"></span>
      <span class="win-title-btn win-title-btn--max" aria-hidden="true"></span>`;
    const label = this.hasAttribute("sign-out") ? "Sign out" : "Close";
    const close = decorative
      ? '<span class="win-title-btn win-title-btn--close" aria-hidden="true"></span>'
      : `<button type="button" class="win-title-btn win-title-btn--close" data-window-action="close" title="${label}" aria-label="${label}"></button>`;
    this.innerHTML = sizeIcons + close;
    this.querySelector("button")?.addEventListener("click", () => this.closeWindow());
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
