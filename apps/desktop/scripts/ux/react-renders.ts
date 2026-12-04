// Counting React's renders in the window, for the UX measurement scripts.

// React's DevTools hook, reduced to counting the components that rendered in
// each commit (as DevTools decides it: a fiber that performed work, in a
// subtree that did not bail out), only while `__perf.counting` is on.
export const HOOK = `(() => {
  const counts = new Map();
  let commits = 0;
  const PERFORMED_WORK = 1;
  const nameOf = (fiber) => {
    const type = fiber.type;
    if (typeof type === "function") return type.displayName || type.name || null;
    if (type !== null && typeof type === "object") {
      const inner = type.type ?? type.render;
      return typeof inner === "function" ? inner.displayName || inner.name || null : null;
    }
    return null;
  };
  const walk = (fiber) => {
    for (let child = fiber.child; child !== null; child = child.sibling) {
      if ((child.flags & PERFORMED_WORK) !== 0) {
        const name = nameOf(child);
        if (name !== null) counts.set(name, (counts.get(name) ?? 0) + 1);
      }
      if (child.alternate === null || child.child !== child.alternate.child) walk(child);
    }
  };
  window.__perf = {
    counting: false,
    reset() { counts.clear(); commits = 0; },
    read() { return { commits, renders: Object.fromEntries([...counts].sort((a, b) => b[1] - a[1])) }; },
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject() { return 1; },
    checkDCE() {},
    onScheduleFiberRoot() {},
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id, root) {
      if (!window.__perf.counting) return;
      commits += 1;
      walk(root.current);
    },
  };
})();`;
