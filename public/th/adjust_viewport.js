/* myTavern — `--TH-viewport-height` follows the main window (front-ends size themselves by it). */
(function () {
  function update() {
    try {
      document.documentElement.style.setProperty('--TH-viewport-height', window.parent.innerHeight + 'px');
    } catch (e) {
      /* detached */
    }
  }
  update();
  window.addEventListener('message', function (event) {
    if (event.data && event.data.type === 'TH_UPDATE_VIEWPORT_HEIGHT') update();
  });
})();
