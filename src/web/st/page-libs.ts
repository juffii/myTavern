/**
 * The libraries SillyTavern's index.html loads as page globals, in its order: jQuery 3.5.1, jQuery UI,
 * jquery.transit, Touch Punch, toastr, select2 with ST's search placeholder option, and the color
 * picker element. They are the npm packages of the versions ST ships.
 */
import './jquery-global';
import 'jquery-ui/dist/jquery-ui.js';
import 'jquery.transit';
import '@rwap/jquery-ui-touch-punch';
import toastr from 'toastr';
import './select2-global';
import './select2-search-placeholder.js';
import 'toolcool-color-picker';

Object.assign(window, { toastr });
