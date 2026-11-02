/** jQuery as the page global `$` / `jQuery`, before the plugins that attach to it (./page-libs.ts). */
import jQuery from 'jquery';

Object.assign(window, { $: jQuery, jQuery });
