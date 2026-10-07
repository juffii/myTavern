/* myTavern — keep a message front-end iframe as tall as its content (Tavern Helper behaviour). */
(function () {
  var scheduled = false;
  function measure() {
    scheduled = false;
    try {
      var body = document.body;
      if (!body || !document.documentElement) return;
      var height = body.scrollHeight;
      if (!isFinite(height) || height <= 0) return;
      if (window.frameElement) window.frameElement.style.height = height + 'px';
    } catch (e) {
      /* detached */
    }
  }
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(measure);
    else setTimeout(measure, 16);
  }
  function observe() {
    schedule();
    if (!document.body) return;
    new ResizeObserver(schedule).observe(document.body);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', observe);
  else observe();
  window.addEventListener('load', schedule);
})();
