import { Popup, POPUP_TYPE } from './popup';
import { t } from '../i18n';

let iconNames: Promise<string[]> | undefined;
function names(): Promise<string[]> {
  return iconNames ??= fetch('/css/fontawesome.min.css').then(async response => {
    if (!response.ok) throw new Error('Font Awesome stylesheet unavailable');
    const css = await response.text();
    return [...new Set([...css.matchAll(/\.(fa-[a-z0-9-]+)(?=\s*(?:,|:before|::before|\{))/g)].map(m => m[1]))]
      .filter(name => !/^(fa-(solid|regular|brands|spin|pulse|fw|border|[0-9]+x))$/.test(name)).sort();
  }).catch(error => { iconNames = undefined; throw error; });
}

export async function showFontAwesomePicker(customList?: string[][] | null): Promise<string | null> {
  const icons = customList?.map(list => list[0]) ?? await names();
  const root = document.createElement('div'); root.className = 'faPicker-container';
  const search = document.createElement('div'); search.className = 'faQuery-container';
  const filter = document.createElement('input'); filter.className = 'text_pole faQuery'; filter.type = 'search'; filter.placeholder = t('Filter icons'); filter.setAttribute('aria-label', t('Search icons')); search.append(filter);
  const grid = document.createElement('div'); grid.className = 'faPicker';
  root.append(search, grid); let chosen = '';
  const popup = new Popup(root, POPUP_TYPE.TEXT, '', { allowVerticalScrolling: true, okButton: 'No Icon', cancelButton: 'Cancel', onOpen: () => filter.focus() });
  const render = () => {
    grid.replaceChildren();
    for (const name of icons.filter(name => name.includes(filter.value.toLowerCase().trim()))) {
      const button = document.createElement('button'); button.type = 'button'; button.className = `menu_button fa-solid ${name}`; button.title = name; button.setAttribute('aria-label', name);
      button.style.minHeight = '40px'; button.addEventListener('click', () => { chosen = name; void popup.completeAffirmative(); }); grid.append(button);
    }
  };
  filter.addEventListener('input', render); render(); await popup.show(); return popup.result === 1 ? chosen : null;
}
