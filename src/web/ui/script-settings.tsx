import { powerUser } from '../st/state';
import { saveSettings } from '../store';
import { useVersion } from './kit';
import { PARSER_FLAG } from '@core/stscript-model';

export function ScriptSettings() {
  useVersion(); const pu = powerUser(), settings = pu.stscript ?? {}, autocomplete = settings.autocomplete ?? {}, flags = settings.parser?.flags ?? {};
  const save = (patch: Record<string, any>) => { pu.stscript = { ...settings, ...patch }; void saveSettings({ powerUser: pu }); };
  const auto = (patch: Record<string, any>) => save({ autocomplete: { ...autocomplete, ...patch } });
  return <div id="STscriptToggles" className="flex-container flexFlowColumn">
    <h4>STscript</h4>
    <label>补全显示<select id="stscript_autocomplete_state" className="text_pole" value={autocomplete.state ?? 2} onChange={e => auto({ state: Number(e.target.value) })}><option value={0}>不显示</option><option value={1}>输入长度大于 1</option><option value={2}>始终显示</option></select></label>
    <label>匹配方式<select id="stscript_matching" className="text_pole" value={settings.matching ?? 'fuzzy'} onChange={e => save({ matching: e.target.value })}><option value="strict">开头匹配</option><option value="includes">包含</option><option value="fuzzy">模糊匹配</option></select></label>
    <label>选择补全<select id="stscript_autocomplete_select" className="text_pole" value={autocomplete.select ?? 3} onChange={e => auto({ select: Number(e.target.value) })}><option value={3}>Tab 或 Enter</option><option value={1}>Tab</option><option value={2}>Enter</option></select></label>
    <label>补全样式<select id="stscript_autocomplete_style" className="text_pole" value={autocomplete.style ?? 'theme'} onChange={e => auto({ style: e.target.value })}><option value="theme">跟随主题</option><option value="dark">深色</option><option value="light">浅色</option></select></label>
    <label>字号比例<input id="stscript_autocomplete_font_scale" className="text_pole" type="number" min={0.5} max={2} step={0.01} value={autocomplete.font?.scale ?? 0.8} onChange={e => { const value = Number(e.target.value); if (value >= 0.5 && value <= 2) auto({ font: { ...autocomplete.font, scale: value } }); }} /></label>
    {(['left', 'right'] as const).map(side => <label key={side}>{side === 'left' ? '左侧边界' : '右侧边界'}<select id={`stscript_autocomplete_width_${side}`} className="text_pole" value={autocomplete.width?.[side] ?? 1} onChange={e => auto({ width: { left: 1, right: 1, ...autocomplete.width, [side]: Number(e.target.value) } })}><option value={0}>输入框</option><option value={1}>聊天宽度</option><option value={2}>窗口宽度</option></select></label>)}
    <label className="checkbox_label"><input id="stscript_autocomplete_autoHide" type="checkbox" checked={!!autocomplete.autoHide} onChange={e => auto({ autoHide: e.target.checked })} />自动隐藏已匹配的补全</label>
    <label className="checkbox_label"><input id="stscript_autocomplete_showInAllMacroFields" type="checkbox" checked={!!autocomplete.showInAllMacroFields} onChange={e => auto({ showInAllMacroFields: e.target.checked })} />在所有宏输入框显示</label>
    <small>解析器默认标志</small>
    {([['strict_escaping', 'STRICT_ESCAPING', PARSER_FLAG.STRICT_ESCAPING, '允许转义所有分隔符与反斜杠'], ['replace_getvar', 'REPLACE_GETVAR', PARSER_FLAG.REPLACE_GETVAR, '保留变量值中的宏文本，避免自动再次求值']] as const).map(([id, label, flag, description]) => <label key={id} className="checkbox_label" title={description}><input id={`stscript_parser_flag_${id}`} type="checkbox" checked={!!flags[flag]} onChange={e => save({ parser: { ...settings.parser, flags: { ...flags, [flag]: e.target.checked } } })} />{label}</label>)}
  </div>;
}
