/**
 * ST's power_user appearance settings applied the way power-user.js does: SmartTheme CSS
 * variables, body classes (chat style, avatar style, timestamps …), custom CSS and the background.
 */
import { st, chatMetadata, powerUser } from './state';
import { eventSource, event_types } from './bus';

const root = () => document.documentElement.style;

const COLOR_VARS: Record<string, string> = {
  main_text_color: '--SmartThemeBodyColor',
  italics_text_color: '--SmartThemeEmColor',
  underline_text_color: '--SmartThemeUnderlineColor',
  quote_text_color: '--SmartThemeQuoteColor',
  blur_tint_color: '--SmartThemeBlurTintColor',
  chat_tint_color: '--SmartThemeChatTintColor',
  user_mes_blur_tint_color: '--SmartThemeUserMesBlurTintColor',
  bot_mes_blur_tint_color: '--SmartThemeBotMesBlurTintColor',
  shadow_color: '--SmartThemeShadowColor',
  border_color: '--SmartThemeBorderColor',
};

export function applyThemeColors(): void {
  const pu = powerUser();
  for (const [key, cssVar] of Object.entries(COLOR_VARS)) {
    if (pu[key]) root().setProperty(cssVar, pu[key]);
  }
  const main = String(pu.main_text_color ?? '');
  const m = main.match(/\(([^)]+)\)/);
  if (m) {
    const [r, g, b, a] = m[1].split(',').map(s => s.trim());
    root().setProperty('--SmartThemeCheckboxBgColorR', r);
    root().setProperty('--SmartThemeCheckboxBgColorG', g);
    root().setProperty('--SmartThemeCheckboxBgColorB', b);
    root().setProperty('--SmartThemeCheckboxBgColorA', a ?? '1');
  }
}

export function applyBodyClasses(): void {
  const pu = powerUser();
  const body = document.body.classList;
  body.toggle('no-hotswap', !pu.hotswap_enabled);
  body.toggle('no-timer', !pu.timer_enabled);
  body.toggle('no-timestamps', !pu.timestamps_enabled);
  body.toggle('no-modelIcons', !pu.timestamp_model_icon);
  body.toggle('no-tokenCount', !pu.message_token_count_enabled);
  body.toggle('no-mesIDDisplay', !pu.mesIDDisplay_enabled);
  body.toggle('hideChatAvatars', !!pu.hideChatAvatars_enabled);
  body.toggle('expandMessageActions', !!pu.expand_message_actions);
  body.toggle('reduced-motion', !!pu.reduced_motion);
  body.toggle('swipeAllMessages', !!pu.show_swipe_num_all_messages);
  body.toggle('enableZenSliders', !!pu.enableZenSliders);
  body.toggle('no-blur', !!pu.fast_ui_mode);
  body.toggle('waifuMode', !!pu.waifuMode);
  body.toggle('movingUI', !!pu.movingUI);
  if (pu.movingUI && window.innerWidth >= 1000) for (const [id, styles] of Object.entries(pu.movingUIState ?? {})) {
    const el = document.getElementById(id); if (el) for (const [key, value] of Object.entries(styles as Record<string, unknown>)) {
      const property = key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
      el.style.setProperty(property, typeof value === 'number' && !['z-index', 'opacity'].includes(property) ? `${value}px` : String(value));
    }
  }
  body.toggle('noShadows', !!pu.noShadows);
  body.toggle('big-avatars', pu.avatar_style === 1);
  body.toggle('square-avatars', pu.avatar_style === 2);
  body.toggle('rounded-avatars', pu.avatar_style === 3);
  body.toggle('bubblechat', pu.chat_display === 1);
  body.toggle('documentstyle', pu.chat_display === 2);
  document.querySelector('#send_form')?.classList.toggle('compact', !!pu.compact_input_area);
}

export function applyMetrics(): void {
  const pu = powerUser();
  if (pu.font_scale != null) root().setProperty('--fontScale', String(pu.font_scale));
  if (pu.blur_strength != null) root().setProperty('--blurStrength', String(pu.blur_strength));
  if (pu.shadow_width != null) root().setProperty('--shadowWidth', String(pu.shadow_width));
  if (pu.chat_width) root().setProperty('--sheldWidth', `${pu.chat_width}vw`);
}

export function applyCustomCSS(): void {
  let style = document.getElementById('custom-style');
  if (!style) {
    style = document.createElement('style');
    style.id = 'custom-style';
    document.head.appendChild(style);
  }
  style.innerHTML = String(powerUser().custom_css ?? '');
}

const bgUrl = (name: string) => (name.startsWith('url(') ? name : `url("/backgrounds/${encodeURIComponent(name).replace(/%2F/g, '/')}")`);

/** #bg1: the chat's locked background, else the global one. */
export function applyBackground(): void {
  const bg = document.getElementById('bg1');
  if (!bg) return;
  const s = st.settings;
  const locked = chatMetadata().custom_background as string | undefined;
  const name = s?.background?.name ?? '';
  bg.style.backgroundImage = locked || (name ? bgUrl(name) : '');
  const fitting = s?.background?.fitting ?? 'classic';
  for (const option of ['cover', 'contain', 'stretch', 'center']) bg.classList.toggle(option, option === fitting);
}

export function applyTheme(): void {
  applyThemeColors();
  applyBodyClasses();
  applyMetrics();
  applyCustomCSS();
  applyBackground();
}

let installed = false;
export function installTheme(): void {
  if (installed) return;
  installed = true;
  eventSource.on(event_types.CHAT_CHANGED, () => applyBackground());
}

export { bgUrl };
