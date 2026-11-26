/**
 * SillyTavern's page stylesheets, in the order its index.html links them. The ST files here are
 * written by scripts/sync-st.ts; the libraries' stylesheets and fonts come from their npm packages.
 * Files style.css also @imports are imported again, as ST's page links them twice.
 */
// Noto Sans and Noto Sans Mono in every weight (ST's webfonts/NotoSans*/stylesheet.css)
import '@fontsource/noto-sans/100.css';
import '@fontsource/noto-sans/100-italic.css';
import '@fontsource/noto-sans/200.css';
import '@fontsource/noto-sans/200-italic.css';
import '@fontsource/noto-sans/300.css';
import '@fontsource/noto-sans/300-italic.css';
import '@fontsource/noto-sans/400.css';
import '@fontsource/noto-sans/400-italic.css';
import '@fontsource/noto-sans/500.css';
import '@fontsource/noto-sans/500-italic.css';
import '@fontsource/noto-sans/600.css';
import '@fontsource/noto-sans/600-italic.css';
import '@fontsource/noto-sans/700.css';
import '@fontsource/noto-sans/700-italic.css';
import '@fontsource/noto-sans/800.css';
import '@fontsource/noto-sans/800-italic.css';
import '@fontsource/noto-sans/900.css';
import '@fontsource/noto-sans/900-italic.css';
import '@fontsource/noto-sans-mono/100.css';
import '@fontsource/noto-sans-mono/200.css';
import '@fontsource/noto-sans-mono/300.css';
import '@fontsource/noto-sans-mono/400.css';
import '@fontsource/noto-sans-mono/500.css';
import '@fontsource/noto-sans-mono/600.css';
import '@fontsource/noto-sans-mono/700.css';
import '@fontsource/noto-sans-mono/800.css';
import '@fontsource/noto-sans-mono/900.css';
import '@fortawesome/fontawesome-free/css/fontawesome.min.css';
import '@fortawesome/fontawesome-free/css/solid.min.css';
import '@fortawesome/fontawesome-free/css/brands.min.css';
import './css/jquery-ui.min.css';
import 'toastr/build/toastr.min.css';
import './style.css';
import './css/st-tailwind.css';
import './css/toggle-dependent.css';
import './css/world-info.css';
import './css/extensions-panel.css';
import './css/mobile-styles.css';
import './css/macros.css';
import './css/file-form.css';
import './css/popup.css';
import './css/promptmanager.css';
import './css/tags.css';
import './css/animations.css';
import './css/scrollable-button.css';
import './css/streaming-display.css';
import './css/backgrounds.css';
import 'select2/dist/css/select2.min.css';
import './css/select2-overrides.css';
import './extensions/quick-reply/style.css';
import './extensions/regex/style.css';
import './extensions/attachments/style.css';
