export type Scheme = "light" | "dark";

export const DARK_QUERY = "(prefers-color-scheme: dark)";

// Vera's page frame sets the root's inline color-scheme (and the shell sets data-color-scheme).
// Outside Vera neither is set, so the computed value is "normal" and the system scheme applies.
export function readScheme(root: HTMLElement, systemDark: boolean): Scheme {
  const declared = root.getAttribute("data-color-scheme") ?? root.style.colorScheme;
  if (declared === "dark" || declared === "light") {
    return declared;
  }
  const computed = getComputedStyle(root).colorScheme;
  if (computed === "dark" || computed === "light") {
    return computed;
  }
  return systemDark ? "dark" : "light";
}

export function watchScheme(root: HTMLElement, onChange: (scheme: Scheme) => void): () => void {
  const query = matchMedia(DARK_QUERY);
  const update = () => {
    const scheme = readScheme(root, query.matches);
    root.setAttribute("data-board-scheme", scheme);
    onChange(scheme);
  };
  const observer = new MutationObserver(update);
  observer.observe(root, { attributes: true, attributeFilter: ["style", "data-color-scheme"] });
  query.addEventListener("change", update);
  update();
  return () => {
    observer.disconnect();
    query.removeEventListener("change", update);
  };
}
