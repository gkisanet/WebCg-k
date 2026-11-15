// Handwritten WebCG lifecycle adapter; visual animation stays in CSS.
export default async (graphic) => {
  // Register the included font in this isolated document as well: font-face
  // declarations inside a ShadowRoot are not shared with document.fonts.
  const font = new FontFace('News7 Reference', 'url(data:font/woff2;base64,d09GMgABAAAAAAMMAA0AAAAABaQAAAK6AAFPGgAAAAAAAAAAAAAAAAAAAAAAAAAAGhYbgRocKgZgAFQKgjiCHAE2AiQDGAsOAAQgBYI4ByAbkwQAHoVxm9Pp5Bb7QnEe20LwwOdl7ycZdJrSKYWlpgviSvIEXWmK2q38vGgCESYgEV2hs0/cjKNlWZ1Pw4AT2Qs3YOfZ1pCjaPzWpf/8/MAP9GCvOocrgcusloXh4uFLEIAKAEgIJHQIBGAiQBypoKiiAevBPUaasUYB+GdUBvUZbsYIjqNgYYnry0mAEYkYCpCmiIICjf9/rgEglpEhK0+55erYQUJAV432QNHvlE6iA12cchus0EykG05KC2OM8nt5sED8qfzXWM9aNM276p89DKvEOyAAlCzdVkCjAhIgA45kBOBIIQeoGJFQ0BSqUq+5iHy236kOta/dBIToiVUwohEs8ZR9kYAnVDXSdoId1pLN5NcXqONNenWC1ThLg9Xvx6b5Dx8y9VFj46NHTO28F68eN1lZyXLBkydimhVNr+RpnXc+ajWmyU9srDre9MaGTVtv/ljb3fzD3H39j9vUH5TgC0vVpRHothqDZyy1XhpGyu0+o9uQ8oFhyeWxRZPqB7hM87ka4fbOWbPO/x6we680aPF9eWmAfuDyoROrRkVm1yYVja2d7LMqcF730OkLL/8cvGr1xyGzLorJGpJua4lN/hfVdsMX9+Z/U9eP/lbi9nZrkF3+SdWu18kgABCAqHY/OGKldzebjK9G2QjAyyFdF+ufOawNrftsTiIwIAEgwLD6nz2MoNH2GfHNZ4ywVDyFcpjxsxPPM1G2/9AIQE8kAYBAwpse6A0AwEAbGaFYABkAIQiRQUgY6U3IJBg8VPYROtytvb6eAMfJ12mocYYboJ/+RtJsQxMnRpx4mnIDDKYpmego5gsiDTSAWZU+xhghmaZOH30BGL5k1ksfmjydBuut940VJV6MVOnyNWhUL11NnjUyt+ithwivvEhYTecyRxigk1k7x1NBzdBGJENc/8OcBAAA)', { weight: '700' });
  await font.load();
  document.fonts.add(font);
  // Fit the visible 130×136 artwork, excluding the SVG export's empty margins.
  // The host owns global x/y. All coordinates below are local to the region.
  const observers = [];
  for (const target of graphic.targets) {
    const frame = target.root.querySelector('.news7-frame');
    const fit = () => {
      const width = frame.clientWidth || target.width;
      const height = frame.clientHeight || target.height;
      const scale = Math.min(width / 192.4, height / 201.28);
      frame.style.setProperty('--news7-scale', String(scale));
      frame.style.setProperty('--news7-left', ((width - 240 * scale) / 2) + 'px');
      frame.style.setProperty('--news7-top', ((height - 248 * scale) / 2) + 'px');
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(frame);
    observers.push(observer);
  }
  const animations = () => graphic.targets.flatMap(({ root }) =>
    root.querySelector('.news7-frame').getAnimations({ subtree: true }));
  const pauseAt = (time) => {
    for (const animation of animations()) {
      animation.pause();
      animation.currentTime = time;
    }
  };
  return {
    prepare() { pauseAt(0); },
    show() {
      for (const animation of animations()) {
        animation.currentTime = 0;
        animation.play();
      }
    },
    update() {},
    goto() {},
    settle() { pauseAt(3000); },
    out() { for (const animation of animations()) animation.pause(); },
    dispose() {
      for (const animation of animations()) animation.cancel();
      for (const observer of observers) observer.disconnect();
      document.fonts.delete(font);
    }
  };
};
