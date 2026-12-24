const COMPOSER = "textarea[name=task]";
const COMPOSER_WAIT_MS = 5000;

/** Home renders the composer after the navigation commits, so watch for it instead of focusing right away. */
export function focusComposer() {
  const focus = () => {
    const element = document.querySelector<HTMLElement>(COMPOSER);
    element?.focus();
    return element !== null;
  };
  if (focus()) return;
  const observer = new MutationObserver(() => {
    if (focus()) stop();
  });
  const timer = window.setTimeout(() => stop(), COMPOSER_WAIT_MS);
  const stop = () => {
    observer.disconnect();
    window.clearTimeout(timer);
  };
  observer.observe(document.body, { childList: true, subtree: true });
}
