import { defineConfig, type DefaultTheme } from 'vitepress';

const REPO = 'https://github.com/juffii/myTavern';

type Lang = 'zh' | 'en';
interface Section {
  dir: string;
  title: Record<Lang, string>;
  pages: [slug: string, zh: string, en: string][];
}

// the whole manual: one entry per page, in reading order. Both languages share the structure;
// docs/<dir>/<slug>.md is the Chinese page and docs/en/<dir>/<slug>.md the English one
const SECTIONS: Section[] = [
  {
    dir: 'guide',
    title: { zh: '指南', en: 'Guide' },
    pages: [
      ['what-is-mytavern', 'myTavern 是什么', 'What is myTavern'],
      ['installation', '安装与更新', 'Installation and updating'],
      ['docker', '用 Docker 运行', 'Running with Docker'],
      ['first-chat', '第一次对话', 'Your first chat'],
      ['sillytavern-data', '使用 SillyTavern 的数据', 'Using SillyTavern data'],
      ['faq', '常见问题', 'FAQ'],
      ['changelog', '更新日志', 'Changelog'],
    ],
  },
  {
    dir: 'usage',
    title: { zh: '使用', en: 'Usage' },
    pages: [
      ['connections', 'API 连接', 'API connections'],
      ['characters', '角色卡与用户角色', 'Character cards and personas'],
      ['chats', '聊天', 'Chats'],
      ['presets', '预设与提示词', 'Presets and prompts'],
      ['world-info', '世界书', 'World Info'],
      ['regex-quick-replies', '正则与快速回复', 'Regex and Quick Replies'],
      ['settings', '外观与设置', 'Appearance and settings'],
    ],
  },
  {
    dir: 'agent',
    title: { zh: '智能体', en: 'Agent' },
    pages: [
      ['overview', '对话即智能体会话', 'The chat as an agent session'],
      ['example-card', '示例卡《骇夜》', 'The example card Haiye'],
      ['permissions', '权限', 'Permissions'],
      ['undo', '撤销工具改动', 'Undoing tool changes'],
      ['files-and-commands', '本机文件与命令', 'Files and commands on this computer'],
      ['previews', '预览与工作台', 'Previews and the workbench'],
      ['background-generation', '后台生成', 'Background generation'],
    ],
  },
  {
    dir: 'lyra',
    title: { zh: 'Lyra', en: 'Lyra' },
    pages: [
      ['overview', '认识 Lyra', 'Meet Lyra'],
      ['writing-cards', '用 Lyra 写卡与改卡', 'Writing and editing cards with Lyra'],
      ['playtesting', '试玩与检查', 'Play-testing and checking'],
    ],
  },
  {
    dir: 'extensions',
    title: { zh: '扩展', en: 'Extensions' },
    pages: [
      ['installing', '安装与管理扩展', 'Installing and managing extensions'],
      ['tavern-helper', '酒馆助手与提示词模板', 'Tavern Helper and Prompt Template'],
      ['expressions', '角色表情', 'Character expressions'],
      ['vectors-data-bank', '向量存储与 Data Bank', 'Vector storage and Data Bank'],
      ['image-generation', '图像生成', 'Image generation'],
      ['context-manager', '上下文管理', 'Context Manager'],
      ['prompt-caching', '提示词缓存', 'Prompt caching'],
      ['server-plugins', '服务器插件', 'Server plugins'],
    ],
  },
  {
    dir: 'admin',
    title: { zh: '部署与管理', en: 'Administration' },
    pages: [
      ['configuration', '配置 config.json', 'Configuration (config.json)'],
      ['data-and-backups', '数据与备份', 'Data and backups'],
      ['remote-access', '远程访问', 'Remote access'],
      ['accounts', '用户账户', 'User accounts'],
      ['sync', '备份与同步', 'Backup and sync'],
    ],
  },
  {
    dir: 'dev',
    title: { zh: '开发', en: 'Development' },
    pages: [
      ['compatibility', '兼容范围', 'Compatibility'],
      ['tools-api', '注册 AI 工具', 'Registering AI tools'],
      ['contributing', '参与开发', 'Contributing'],
    ],
  },
];

const prefix = (lang: Lang) => (lang === 'zh' ? '' : '/en');
const section = (dir: string) => SECTIONS.find(s => s.dir === dir)!;
const first = (lang: Lang, dir: string) => `${prefix(lang)}/${dir}/${section(dir).pages[0][0]}`;

function sidebar(lang: Lang): DefaultTheme.SidebarItem[] {
  return SECTIONS.map(s => ({
    text: s.title[lang],
    collapsed: false,
    items: s.pages.map(([slug, zh, en]) => ({ text: lang === 'zh' ? zh : en, link: `${prefix(lang)}/${s.dir}/${slug}` })),
  }));
}

function nav(lang: Lang): DefaultTheme.NavItem[] {
  const top = (dir: string): DefaultTheme.NavItem => ({
    text: section(dir).title[lang],
    link: first(lang, dir),
    activeMatch: `^${prefix(lang)}/${dir}/`,
  });
  const group = (dir: string) => ({
    text: section(dir).title[lang],
    items: section(dir).pages.map(([slug, zh, en]) => ({ text: lang === 'zh' ? zh : en, link: `${prefix(lang)}/${dir}/${slug}` })),
  });
  return [
    top('guide'),
    top('usage'),
    top('agent'),
    top('lyra'),
    top('extensions'),
    { text: lang === 'zh' ? '更多' : 'More', items: [group('admin'), group('dev')] },
  ];
}

const zhSearch = {
  button: { buttonText: '搜索文档', buttonAriaLabel: '搜索文档' },
  modal: {
    displayDetails: '显示详细列表',
    resetButtonTitle: '清除查询条件',
    backButtonTitle: '关闭搜索',
    noResultsText: '没有找到相关结果',
    footer: { selectText: '选择', navigateText: '切换', closeText: '关闭' },
  },
};

export default defineConfig({
  // served from https://juffii.github.io/myTavern/
  base: '/myTavern/',
  title: 'myTavern',
  cleanUrls: true,
  lastUpdated: true,
  // working notes kept beside the site, not part of it
  srcExclude: ['plans/**'],
  head: [['link', { rel: 'icon', type: 'image/svg+xml', href: '/myTavern/logo.svg' }]],
  markdown: {
    config(md) {
      // macros such as {{user}} are written in inline code; without v-pre Vue reads them as interpolations
      const inline = md.renderer.rules.code_inline!;
      md.renderer.rules.code_inline = (...args) => inline(...args).replace(/^<code/, '<code v-pre');
    },
  },

  locales: {
    root: {
      label: '简体中文',
      lang: 'zh-CN',
      description: '兼容 SillyTavern 生态的角色扮演前端，整个对话是一场智能体会话',
      themeConfig: {
        nav: nav('zh'),
        sidebar: sidebar('zh'),
        outline: { level: [2, 3], label: '本页目录' },
        docFooter: { prev: '上一页', next: '下一页' },
        lastUpdated: { text: '最后更新于' },
        editLink: { pattern: `${REPO}/edit/main/docs/:path`, text: '在 GitHub 上编辑此页' },
        darkModeSwitchLabel: '外观',
        lightModeSwitchTitle: '切换到浅色模式',
        darkModeSwitchTitle: '切换到深色模式',
        sidebarMenuLabel: '目录',
        returnToTopLabel: '回到顶部',
        langMenuLabel: '切换语言',
        footer: { message: '以 AGPL-3.0 许可发布', copyright: 'myTavern 贡献者' },
      },
    },
    en: {
      label: 'English',
      lang: 'en-US',
      description: 'A roleplay frontend compatible with the SillyTavern ecosystem, where the whole chat is an agent session',
      themeConfig: {
        nav: nav('en'),
        sidebar: sidebar('en'),
        outline: { level: [2, 3] },
        editLink: { pattern: `${REPO}/edit/main/docs/:path`, text: 'Edit this page on GitHub' },
        footer: { message: 'Released under the AGPL-3.0 licence', copyright: 'myTavern contributors' },
      },
    },
  },

  themeConfig: {
    logo: '/logo.svg',
    socialLinks: [{ icon: 'github', link: REPO }],
    search: {
      provider: 'local',
      options: { locales: { root: { translations: zhSearch } } },
    },
  },
});
