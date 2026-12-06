export default (graphic) => {
  const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const apply = ({ data, step }) => {
    const isTop = String(data.half || 'TOP') === 'TOP';
    const balls = Math.max(0, Math.min(3, Number(data.balls || 0)));
    const strikes = Math.max(0, Math.min(2, Number(data.strikes || 0)));
    const outs = Math.max(0, Math.min(2, Number(data.outs || 0)));
    for (const { root } of graphic.targets) {
      const host = root.host;
      if (host && typeof data.awayColor === 'string') host.style.setProperty('--away-color', data.awayColor);
      if (host && typeof data.homeColor === 'string') host.style.setProperty('--home-color', data.homeColor);
      const halfEl = root.querySelector('[data-half-arrow]');
      if (halfEl) halfEl.textContent = isTop ? '▲' : '▼';
      const lsInning = root.querySelector('[data-ls-inning]');
      if (lsInning) lsInning.textContent = (isTop ? 'TOP ' : 'BOT ') + String(data.inning || 1);
      const bs = root.querySelector('[data-bs-text]');
      if (bs) bs.textContent = balls + '-' + strikes;
      for (const idx of [1, 2]) {
        const dot = root.querySelector('[data-out="' + idx + '"]');
        if (dot) dot.dataset.on = outs >= idx ? 'true' : 'false';
      }
      const b1 = root.querySelector('[data-base="first"]');
      if (b1) b1.dataset.on = data.onFirst ? 'true' : 'false';
      const b2 = root.querySelector('[data-base="second"]');
      if (b2) b2.dataset.on = data.onSecond ? 'true' : 'false';
      const b3 = root.querySelector('[data-base="third"]');
      if (b3) b3.dataset.on = data.onThird ? 'true' : 'false';
      const pitchBar = root.querySelector('[data-pitch-bar]');
      if (pitchBar) pitchBar.hidden = !data.showPitchBar;
      const bug = root.querySelector('[data-bug]');
      if (bug) bug.hidden = false;
    }
  };
  const wipe = async ({ data, step, signal }, leaving = false) => {
    apply({ data, step });
    if (reduced()) return;
    const jobs = [];
    for (const { root } of graphic.targets) {
      const target = root.querySelector(step === 'linescore' ? '.linescore' : '.bug');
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
      for (const el of root.querySelectorAll('.bug, .linescore')) {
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
