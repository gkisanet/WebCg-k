export default (graphic) => {
  const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const apply = ({ data, step }) => {
    for (const { root } of graphic.targets) {
      const host = root.host;
      if (host && typeof data.colorA === 'string') host.style.setProperty('--color-a', data.colorA);
      if (host && typeof data.colorB === 'string') host.style.setProperty('--color-b', data.colorB);
      const bug = root.querySelector('[data-bug]');
      if (bug) bug.hidden = step === 'summary';
      const serve = String(data.server || 'A');
      for (const side of ['a', 'b']) {
        const active = serve.toLowerCase() === side;
        const row = root.querySelector('[data-player="' + side + '"]');
        if (row) row.dataset.serving = active ? 'true' : 'false';
        const ind = root.querySelector('[data-serve="' + side + '"]');
        if (ind) ind.dataset.active = active ? 'true' : 'false';
      }
      const tag = root.querySelector('[data-status-tag]');
      if (tag) {
        const situation = String(data.situation || 'NONE');
        tag.hidden = !data.showStatus || situation === 'NONE';
        tag.textContent = situation;
      }
    }
  };
  const wipe = async ({ data, step, signal }, leaving = false) => {
    apply({ data, step });
    if (reduced()) return;
    const jobs = [];
    for (const { root } of graphic.targets) {
      const target = root.querySelector(step === 'summary' ? '.summary-strap' : '.bug');
      if (!target) continue;
      const anim = target.animate(
        leaving
          ? [{ opacity: 1, clipPath: 'inset(0 0% 0 0)' }, { opacity: 0, clipPath: 'inset(0 100% 0 0)' }]
          : [{ opacity: 0, clipPath: 'inset(0 100% 0 0)' }, { opacity: 1, clipPath: 'inset(0 0% 0 0)' }],
        { duration: leaving ? 210 : 320, easing: leaving ? 'cubic-bezier(0.4, 0, 1, 1)' : 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both' }
      );
      const abort = () => anim.cancel();
      signal?.addEventListener('abort', abort, { once: true });
      jobs.push(anim.finished.catch(() => {}).finally(() => signal?.removeEventListener('abort', abort)));
    }
    await Promise.all(jobs);
  };
  const cancelAll = () => {
    for (const { root } of graphic.targets) {
      for (const el of root.querySelectorAll('.bug, .summary-strap')) {
        for (const a of el.getAnimations()) a.cancel();
      }
    }
  };
  return {
    prepare: apply,
    settle(ctx) { cancelAll(); apply(ctx); },
    show: (ctx) => wipe(ctx, false),
    goto: (ctx) => wipe(ctx, false),
    update: apply,
    out: (ctx) => wipe(ctx, true),
    dispose: cancelAll,
  };
};
