export default (graphic) => {
  const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let state = {}, timer = null;
  const paint = () => {
    const startSec = Math.max(0, Number(state.quarterStartSec || 0));
    const elapsedMs = Number(state.elapsedMs || 0) + (state.running ? Math.max(0, graphic.now() - Number(state.startedAtMs || 0)) : 0);
    const remSec = Math.max(0, startSec - Math.floor(elapsedMs / 1000));
    const mins = String(Math.floor(remSec / 60)).padStart(2, '0');
    const secs = String(remSec % 60).padStart(2, '0');
    const clockStr = mins + ':' + secs;
    const shotVal = Math.max(0, Math.min(24, Number(state.shotClock || 0)));
    for (const { root } of graphic.targets) {
      const host = root.host;
      if (host && typeof state.awayColor === 'string') host.style.setProperty('--away-color', state.awayColor);
      if (host && typeof state.homeColor === 'string') host.style.setProperty('--home-color', state.homeColor);
      const gc = root.querySelector('[data-game-clock]');
      if (gc) gc.textContent = clockStr;
      const sc = root.querySelector('[data-shot-clock]');
      if (sc) {
        sc.textContent = String(shotVal).padStart(2, '0');
        sc.dataset.warn = shotVal <= 5 ? 'true' : 'false';
      }
      const ba = root.querySelector('[data-bonus="away"]');
      if (ba) ba.hidden = !state.awayBonus;
      const bh = root.querySelector('[data-bonus="home"]');
      if (bh) bh.hidden = !state.homeBonus;
    }
  };
  const stopTimer = () => { clearInterval(timer); timer = null; };
  const syncTimer = () => {
    if (state.running && !timer) timer = setInterval(paint, 200);
    if (!state.running && timer) stopTimer();
  };
  const wipe = async ({ data, step, signal }, leaving = false) => {
    state = data;
    paint();
    syncTimer();
    if (reduced()) return;
    const jobs = [];
    for (const { root } of graphic.targets) {
      const target = root.querySelector(step === 'stats' ? '.stats-strap' : '.scorebar');
      if (!target) continue;
      const anim = target.animate(
        leaving
          ? [{ opacity: 1, clipPath: 'inset(0 0% 0 0)' }, { opacity: 0, clipPath: 'inset(0 0 0 100%)' }]
          : [{ opacity: 0, clipPath: 'inset(0 0 0 100%)' }, { opacity: 1, clipPath: 'inset(0 0% 0 0)' }],
        { duration: leaving ? 210 : 320, easing: leaving ? 'cubic-bezier(0.4, 0, 1, 1)' : 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both' }
      );
      const abort = () => anim.cancel();
      signal?.addEventListener('abort', abort, { once: true });
      jobs.push(anim.finished.catch(() => {}).finally(() => signal?.removeEventListener('abort', abort)));
    }
    await Promise.all(jobs);
  };
  const cancelAll = () => {
    stopTimer();
    for (const { root } of graphic.targets) {
      for (const el of root.querySelectorAll('.scorebar, .stats-strap')) {
        for (const a of el.getAnimations()) a.cancel();
      }
    }
  };
  return {
    prepare({ data }) { state = data; paint(); },
    settle({ data }) { cancelAll(); state = data; paint(); syncTimer(); },
    show: (ctx) => wipe(ctx, false),
    goto: (ctx) => wipe(ctx, false),
    update({ data }) { state = data; paint(); syncTimer(); },
    out: (ctx) => { stopTimer(); return wipe(ctx, true); },
    dispose: cancelAll,
  };
};
