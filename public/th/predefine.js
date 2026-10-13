/*
 * myTavern — Tavern Helper iframe prelude.
 * Same contract as JS-Slash-Runner's predefine.js: every Tavern Helper function and the shared
 * libraries come from the parent page; `_bind` functions are bound to this iframe's window so the
 * host can tell which script / message is calling.
 */
(function () {
  var parent = window.parent;
  window._ = parent._;
  var iframeId = (window.frameElement && window.frameElement.id) || window.name;
  if (iframeId) {
    window.__TH_IFRAME_ID = iframeId;
    if (!window.name) window.name = iframeId;
  }

  // console → the log viewer (扩展 → 酒馆助手 → 工具 → 日志查看器)
  if (iframeId && typeof parent.__TH_log === 'function') {
    ['log', 'info', 'warn', 'error', 'debug'].forEach(function (level) {
      var original = console[level];
      console[level] = function () {
        try {
          parent.__TH_log(iframeId, level, Array.prototype.slice.call(arguments));
        } catch (e) {}
        return original.apply(console, arguments);
      };
    });
    window.addEventListener('error', function (e) {
      try {
        parent.__TH_log(iframeId, 'error', [e.error || e.message]);
      } catch (_) {}
    });
    window.addEventListener('unhandledrejection', function (e) {
      try {
        parent.__TH_log(iframeId, 'error', ['Unhandled rejection:', e.reason]);
      } catch (_) {}
    });
  }

  // while an AI tool call runs, reading or changing cards, world books and presets asks the user first
  // (myTavern's st/permissions.ts); a denied request rejects
  var frameFetch = window.fetch;
  // in a play-test's sandboxed app (src/web/st/sandbox-guard.ts) the frame reads and writes through the sandbox
  var sandbox = parent.__mtSandbox;
  if (sandbox) {
    frameFetch = sandbox.fetch;
    ['localStorage', 'sessionStorage'].forEach(function (key) {
      try {
        Object.defineProperty(window, key, { configurable: true, value: sandbox[key] });
      } catch (_) {}
    });
  }
  window.fetch = function (input, init) {
    var guard = parent.__mtGuardRequest;
    if (typeof guard !== 'function') return frameFetch.call(window, input, init);
    var isRequest = typeof Request === 'function' && input instanceof Request;
    var url = isRequest ? input.url : String(input);
    var method = (init && init.method) || (isRequest ? input.method : 'GET');
    return guard(method, url, init && init.body, iframeId).then(function () {
      return frameFetch.call(window, input, init);
    });
  };

  ['EjsTemplate', 'TavernHelper', 'YAML', 'showdown', 'toastr', 'z'].forEach(function (key) {
    if (key in parent) window[key] = parent[key];
  });

  var TH = parent.TavernHelper || {};
  Object.keys(TH).forEach(function (key) {
    if (key === '_bind') return;
    window[key] = TH[key];
  });
  Object.keys(TH._bind || {}).forEach(function (key) {
    window[key.replace('_', '')] = TH._bind[key].bind(window);
  });

  // pinia >= 4 needs these; harmless otherwise
  window.__VUE_PROD_DEVTOOLS__ = true;
  window.__VUE_OPTIONS_API__ = true;
  window.__VUE_PROD_HYDRATION_MISMATCH_DETAILS__ = false;

  Object.defineProperty(window, 'SillyTavern', {
    configurable: true,
    get: function () {
      var ST = parent.SillyTavern;
      var getContext = function () {
        var context = Object.assign({}, ST.getContext(), { writeExtensionField: TH._th_impl && TH._th_impl.writeExtensionField });
        if (iframeId && context.ToolManager && context.ToolManager.forOwner) {
          var owned = context.ToolManager.forOwner(iframeId);
          context.ToolManager = Object.assign(Object.create(context.ToolManager), owned);
          Object.assign(context, owned);
        }
        return context;
      };
      return Object.assign({}, getContext(), { getContext: getContext });
    },
  });

  // Mvu should be awaited with waitGlobalInitialized('Mvu'); this getter is only for compatibility
  if ('Mvu' in parent) {
    Object.defineProperty(window, 'Mvu', {
      get: function () {
        return parent.Mvu;
      },
      set: function () {},
      configurable: true,
    });
  }

  window.addEventListener('pagehide', function () {
    try {
      parent.SillyTavern.getContext().ToolManager.releaseOwner(iframeId);
      window.eventClearAll && window.eventClearAll();
    } catch (e) {
      /* frame already detached */
    }
  });
})();
