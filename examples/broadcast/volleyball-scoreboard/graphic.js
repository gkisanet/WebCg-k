export default (graphic) => {
  const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const apply = ({ data }) => {
    const server = String(data.server || 'HOME').toLowerCase();
    const homeTo = Math.max(0, Math.min(2, Number(data.homeTimeouts || 0)));
    const awayTo = Math.max(0, Math.min(2, Number(data.awayTimeouts || 0)));
    for (const { root } of graphic.targets) {
      const host = root.host;
      if (host && typeof data.homeColor === 'string') host.style.setProperty('--home-color', data.homeColor);
      if (host && typeof data.awayColor === 'string') host.style.setProperty('--away-color', data.awayColor);
      for (const side of ['home', 'away']) {
        const active = server === side;
        const row = root.querySelector('[data-team="' + side + '"]');
        if (row) row.dataset.serving = active ? 'true' : 'false';
        const ind = root.querySelector('[data-serve="' + side + '"]');
        if (ind) ind.dataset.active = active ? 'true' : 'false';
      }
      for (const idx of [1, 2]) {
        const hp = root.querySelector('[data-to="home-' + idx + '"]');
        if (hp) hp.dataset.used = homeTo >= idx ? 'true' : 'false';
        const ap = root.querySelector('[data-to="away-' + idx + '"]');
        if (ap) ap.dataset.used = awayTo >= idx ? 'true' : 'false';
      }
      const tag = root.querySelector('[data-alert-tag]');
      if (tag) {
        const sit = String(data.situation || 'NONE');
        tag.hidden = !data.showSituation || sit === 'NONE';
        tag.textContent = sit;
      }
    }
  };
  const wipe = async ({ data, step, signal }, leaving = false) => {
    apply({ data });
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
