type BackHandler = () => boolean;

const handlers: BackHandler[] = [];

declare global {
  interface Window {
    __dimeHandleBack?: () => "handled" | "exit";
  }
}

export function pushBackHandler(fn: BackHandler): () => void {
  handlers.push(fn);
  return () => {
    const idx = handlers.lastIndexOf(fn);
    if (idx >= 0) handlers.splice(idx, 1);
  };
}

export function installAndroidBackBridge(rootHandler: () => "handled" | "exit"): () => void {
  if (typeof window === "undefined") return () => {};

  const dispatch = (): "handled" | "exit" => {
    for (let i = handlers.length - 1; i >= 0; i--) {
      try {
        if (handlers[i]()) return "handled";
      } catch {
        // ignore handler error
      }
    }
    return rootHandler();
  };

  window.__dimeHandleBack = dispatch;

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      dispatch();
    }
  };
  window.addEventListener("keydown", onKeyDown);

  return () => {
    window.removeEventListener("keydown", onKeyDown);
    if (window.__dimeHandleBack === dispatch) {
      delete window.__dimeHandleBack;
    }
  };
}
