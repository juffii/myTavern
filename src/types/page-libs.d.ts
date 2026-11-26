// jQuery plugins the page loads as globals (src/web/st/page-libs.ts)
declare module 'toastr' {
  const toastr: Record<string, any>;
  export default toastr;
}
declare module 'select2' {
  /** CommonJS build: attaches $.fn.select2 to `jQuery` */
  const select2: (root: Window, jQuery: unknown) => unknown;
  export default select2;
}
/** ST lib.js exposes these as window globals for old extensions; myTavern only passes them through */
declare module '@iconfu/svg-inject' {
  const SVGInject: unknown;
  export default SVGInject;
}
declare module 'droll' {
  const droll: unknown;
  export default droll;
}
