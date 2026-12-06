export default (graphic) => {
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const applyState = ({ data }) => {
    for (const { root } of graphic.targets) {
      const stage = root.querySelector('.stage');
      if (stage) stage.dataset.palette = String(data.palette || 'crimson');
      const liveBug = root.querySelector('[data-bug="live"]');
      if (liveBug) liveBug.hidden = data.showLiveBug === false;
      const netBug = root.querySelector('[data-bug="network"]');
      if (netBug) netBug.hidden = data.showNetworkBug === false;
      const pctA = Math.max(5, Math.min(100, Number(data.metricAPercent) || 44));
      const pctB = Math.max(5, Math.min(100, Number(data.metricBPercent) || 100));
      const fillA = root.querySelector('.ots-fill-a');
      const fillB = root.querySelector('.ots-fill-b');
      if (fillA) fillA.style.width = pctA + '%';
      if (fillB) fillB.style.width = pctB + '%';
    }
  };
  const wipe = async ({ data, step, signal }, leaving = false) => {
    applyState({ data });
    if (reduced()) return;
    const jobs = [];
    for (const { root } of graphic.targets) {
      const active = root.querySelector('[data-step="' + step + '"]') || root.querySelector('.stage');
      if (!active) continue;
      const targets = active.querySelectorAll('.aston, .topic-bar, .ots-card, .quote-plate, .qa-plate');
      for (const el of targets) {
        const anim = el.animate(
          leaving
            ? [{ opacity: 1, clipPath: 'inset(0 0% 0 0)' }, { opacity: 0, clipPath: 'inset(0 0 0 100%)' }]
            : [{ opacity: 0, clipPath: 'inset(0 100% 0 0)' }, { opacity: 1, clipPath: 'inset(0 0% 0 0)' }],
          { duration: leaving ? 220 : 340, easing: leaving ? 'cubic-bezier(0.4, 0, 1, 1)' : 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both' }
        );
        const onAbort = () => anim.cancel();
        signal?.addEventListener('abort', onAbort, { once: true });
        jobs.push(anim.finished.catch(() => {}).finally(() => signal?.removeEventListener('abort', onAbort)));
      }
    }
    await Promise.all(jobs);
  };
  const cancelAll = () => {
    for (const { root } of graphic.targets) {
      for (const el of root.querySelectorAll('.aston, .topic-bar, .ots-card, .quote-plate, .qa-plate')) {
        for (const a of el.getAnimations()) a.cancel();
      }
    }
  };
  return {
    prepare: applyState,
    settle(ctx) { cancelAll(); applyState(ctx); },
    show: (ctx) => wipe(ctx, false),
    goto: (ctx) => wipe(ctx, false),
    update: applyState,
    out: (ctx) => wipe(ctx, true),
    dispose: cancelAll,
  };
};
