export default (graphic) => {
  const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let state = {}, timer = null;
  const paint = () => {
    const elapsedMs = Number(state.elapsedMs || 0) + (state.running ? Math.max(0, graphic.now() - Number(state.startedAtMs || 0)) : 0);
    const totalSec = Math.floor(elapsedMs / 1000) + Number(state.startMinute || 0) * 60;
    const mins = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const secs = String(totalSec % 60).padStart(2, '0');
    const clockStr = mins + ':' + secs;
    const possNum = Math.max(0, Math.min(100, parseInt(String(state.homePossession || '50'), 10) || 50));
    for (const { root } of graphic.targets) {
      const host = root.host;
      if (host && typeof state.homeColor === 'string') host.style.setProperty('--home-kit', state.homeColor);
      if (host && typeof state.awayColor === 'string') host.style.setProperty('--away-kit', state.awayColor);
      const clock = root.querySelector('[data-clock]');
      if (clock) clock.textContent = clockStr;
      const stop = root.querySelector('[data-stoppage]');
      if (stop) {
        const minsAdded = Number(state.stoppageMin || 0);
        stop.hidden = !state.showStoppage || minsAdded <= 0;
        stop.textContent = '+' + minsAdded + "'";
      }
      const hr = root.querySelector('[data-red="home"]');
      if (hr) hr.hidden = !state.homeRedCard;
      const ar = root.querySelector('[data-red="away"]');
      if (ar) ar.hidden = !state.awayRedCard;
      const pbar = root.querySelector('[data-poss-bar]');
      if (pbar) pbar.style.width = possNum + '%';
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
      const target = root.querySelector(step === 'stats' ? '.stats-strap' : '.scorebug');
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
    stopTimer();
    for (const { root } of graphic.targets) {
      for (const el of root.querySelectorAll('.scorebug, .stats-strap')) {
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
