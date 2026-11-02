---
strategy:
  type: selective
---
Purpose: Writing complex UIs (several pages, forms, lists, linked fields) in Vue 3: bringing it into a message UI or a floating panel, organizing components, binding MVU variables, what to watch for.

[When to use it]
- Simple displays (a status bar, a few buttons): jQuery or the plain DOM is enough, and shorter.
- Several pages, many linked form fields, lists with adding and removing (a character form, a phone, a console): Vue keeps the state far clearer.

[Bringing it in]
Message UIs have only Vue's runtime build (window.Vue), which cannot compile template strings. For templates, import the full build in a module script:
```html
<body>
<div id="app"></div>
<script type="module">
import { createApp, ref, computed, reactive, onMounted } from 'https://testingcf.jsdelivr.net/npm/vue@3/dist/vue.esm-browser.prod.js';

const App = {
  template: `
    <div class="xx">
      <nav><button v-for="t in tabs" :key="t" :class="{ on: tab === t }" @click="tab = t" v-text="t"></button></nav>
      <section v-if="tab === '状态'">
        <div v-for="(v, k) in stat.主角?.属性 ?? {}" :key="k" class="row"><span v-text="k"></span><b v-text="v"></b></div>
      </section>
      <section v-else-if="tab === '物品'">
        <div v-for="(item, name) in stat.主角?.物品 ?? {}" :key="name" v-text="name + ' ×' + item.数量"></div>
      </section>
    </div>`,
  setup() {
    const tabs = ['状态', '物品'];
    const tab = ref('状态');
    const stat = ref({});
    const message_id = getCurrentMessageId();
    const load = () => { stat.value = _.get(Mvu.getMvuData({ type: 'message', message_id }), 'stat_data', {}); };
    onMounted(async () => {
      await waitGlobalInitialized('Mvu');
      load();
      setInterval(load, 2000);
    });
    return { tabs, tab, stat };
  },
};
$(() => createApp(App).mount('#app'));
</script>
</body>
```
Note: templates use v-text, not double-brace interpolation. The UI code lives in a regex's body, and the replacement goes through ST's macro replacement: double braces that happen to hold a macro name (user, char, random…) get replaced. Bindings such as v-text and :title avoid this.

[Components]
- Define several component objects in one UI (const StatusTab = { template, props, setup }) and register them in App with components: { StatusTab }.
- Share state with a reactive store object; pass props between components or refer to the store directly.
- One part per component, written in parts as in UI/Organizing large UIs.md.

[Writing variables back]
```js
async function use(name) {
  const data = Mvu.getMvuData({ type: 'message', message_id });
  _.update(data, `stat_data.主角.物品.${name}.数量`, n => Math.max(0, (n ?? 0) - 1));
  _.update(data, 'stat_data.系统.日志', l => [...(l ?? []), `主角使用了${name}`]);
  await Mvu.replaceMvuData(data, { type: 'message', message_id });
  load();
}
```
Allow actions only in the latest message (message_id === getLastMessageId()); UIs in older messages are read-only.

[Watch for]
- CDN imports need the network; from mainland China use testingcf.jsdelivr.net.
- No backticks inside Vue's template string (they end the string early).
- Bindings such as v-text instead of double-brace interpolation in templates (see above).
- With Vue in a floating panel (a script), the mount point is in a Shadow DOM or an iframe of your own; styles go in the component's own <style> or inline.
