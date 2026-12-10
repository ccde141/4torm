import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = (file: string) => fs.readFileSync(file, 'utf8');

test('the global sidebar collapses to a persistent accessible rail', () => {
  const app = read('src/App.tsx');
  const sidebar = read('src/components/layout/Sidebar.tsx');
  const styles = read('src/styles/components/sidebar.css');
  const locale = read('src/i18n/locale.ts');

  assert.match(app, /useState\(false\)/);
  assert.match(app, /collapsed={sidebarCollapsed}/);
  assert.match(sidebar, /aria-controls="app-sidebar-navigation"/);
  assert.match(sidebar, /aria-expanded={!collapsed}/);
  assert.match(sidebar, /className="sidebar__body"/);
  assert.doesNotMatch(sidebar, /className="sidebar__body"[^>]*(?:inert|aria-hidden)/);
  assert.match(sidebar, /title=\{t\(item.label\)\}/);
  assert.match(sidebar, /aria-label=\{t\(item.label\)\}/);
  assert.doesNotMatch(sidebar, /!collapsed && <nav/);
  assert.match(sidebar, /t\(collapsed \? 'nav\.expand' : 'nav\.collapse'\)/);
  assert.match(locale, /'nav\.expand': '展开功能区'/);
  assert.match(locale, /'nav\.collapse': 'Collapse navigation'/);
  assert.match(styles, /sidebar--collapsed/);
  assert.match(styles, /\.sidebar__body[\s\S]*width: 100%/);
  assert.match(styles, /\.sidebar--collapsed \.sidebar__nav-item[\s\S]*justify-content: center/);
  assert.match(styles, /\.sidebar__toggle[\s\S]*background: transparent/);
  assert.match(styles, /--sidebar-collapsed-width/);
});

test('approved shared controls animate explicit properties only', () => {
  const sidebar = read('src/styles/components/sidebar.css');
  const header = read('src/styles/components/header.css');
  const sessions = read('src/styles/components/session-list.css');
  const chat = read('src/styles/components/chat.css');
  const global = read('src/styles/index.css');

  for (const source of [sidebar, header, sessions]) assert.doesNotMatch(source, /transition:\s*all/);
  assert.doesNotMatch(chat, /\.chat__send-btn\s*\{[\s\S]*?transition:\s*all/);
  assert.doesNotMatch(chat, /\.chat__stop-btn\s*\{[\s\S]*?transition:\s*all/);
  assert.doesNotMatch(global, /\.icon-add-btn\s*\{[\s\S]*?transition:\s*all/);
});

test('meeting assistant side panels use a role title without an Agent identity', () => {
  const convection = read('src/convection/ui/pages/ConvectionPage.tsx');
  const cyclone = read('src/cyclone/ui/pages/ChairDrawer.tsx');
  const tradewind = read('src/tradewind/ui/meeting/MeetingPanelView.tsx');

  assert.match(convection, /conv__chair-name">\{translate\('convection\.page\.chairPrivate'\)\}/);
  assert.doesNotMatch(convection, /getName\(activeSession\.chairAgentId\)/);
  assert.match(cyclone, /t\('cyclone\.chair\.chat'\)/);
  assert.doesNotMatch(cyclone, /const chairName/);
  assert.match(tradewind, /tw-meeting-panel__section-title">\{t\('tradewind\.meeting\.chairTitle'\)\}/);
});

test('shared icon controls expose localized accessible names', () => {
  const header = read('src/components/layout/Header.tsx');
  const chat = read('src/components/chat/MonsoonSidebar.tsx');
  const cyclone = read('src/cyclone/ui/pages/CycloneSidebar.tsx');
  const tide = read('src/tide/ui/TidePageSidebar.tsx');

  assert.match(header, /aria-label=\{t\('header\.skin'\)\}/);
  assert.match(chat, /aria-label=\{t\('chat\.page\.newSession'\)\}/);
  assert.match(cyclone, /addLabel=\{t\('cyclone\.shell\.createWorkshop'\)\}/);
  assert.match(tide, /aria-label=\{t\('tide\.page\.addTask'\)\}/);
});

test('feature navigation names the feature before its managed object', () => {
  const app = read('src/App.tsx');
  const sidebar = read('src/components/layout/Sidebar.tsx');
  const locale = read('src/i18n/locale.ts');

  for (const feature of ['monsoon', 'convection', 'cyclone', 'tradewind', 'tide']) {
    assert.ok(sidebar.includes(`'nav.${feature}'`), `missing navigation key: ${feature}`);
  }
  for (const page of ['chat', 'convection', 'cyclone', 'tradewind', 'tide']) {
    assert.ok(app.includes(`'page.${page}.title'`), `missing page title key: ${page}`);
  }
  for (const label of ['季风 · 智能体对话', '对流 · 多方会议室', '气旋 · 团队协作室', '信风 · 工作流编排', '潮汐 · 自动化任务']) {
    assert.ok(locale.includes(label), `missing localized feature title: ${label}`);
  }
});

test('convection and cyclone list cards expose a real primary button', () => {
  const convection = read('src/convection/ui/pages/ConvectionPage.tsx');
  const cyclone = read('src/cyclone/ui/pages/CycloneSidebar.tsx');
  const styles = read('src/styles/components/convection.css');

  assert.match(convection, /className="conv__session-card-main"/);
  assert.doesNotMatch(convection, /<div key={s\.id} onClick/);
  assert.match(cyclone, /style={itemMainStyle}/);
  assert.doesNotMatch(cyclone, /<div key={w\.id} onClick|<div key={s\.id} onClick|<div key={rm\.id} onClick/);
  assert.match(styles, /\.conv__session-card[\s\S]*background: var\(--glass-bg\)/);
  assert.match(styles, /border-radius: var\(--border-radius-md\)/);
  assert.match(styles, /\.conv__sidebar[\s\S]*width: 240px/);
  assert.match(styles, /\.conv__sessions[\s\S]*padding: 0 var\(--space-3\) var\(--space-3\)/);
  assert.match(convection, /conv__sidebar-title">\{translate\('convection\.page\.rooms'\)\}</);
});

test('convection connects both public reading edges to the shared backdrop', () => {
  const app = read('src/App.tsx');
  const viewport = read('src/convection/ui/pages/ConvectionReadingViewport.tsx');
  const styles = read('src/styles/components/convection.css');

  assert.match(app, /<BackdropSourceContext\.Provider value=\{[^}]*activePage === 'convection'[^}]*\? backgroundLayers : null\}/);
  assert.match(viewport, /<BackdropFadeEdges\s*\/>/);
  assert.match(styles, /\.conv__reading-viewport > \.conv__messages \{[^}]*z-index: 0/);
});

test('approved modal controls avoid broad transitions and name icon actions', () => {
  for (const file of [
    'src/styles/components/config-modal.css',
    'src/styles/components/bg-config-modal.css',
    'src/styles/components/memory-panel.css',
    'src/styles/components/skin-panel.css',
    'src/styles/components/skin-custom.css',
  ]) assert.doesNotMatch(read(file), /transition:\s*all/, file);

  assert.match(read('src/components/agents/AgentConfigModal.tsx'), /aria-label=\{t\('config\.close'\)\}/);
  assert.match(read('src/components/agents/AgentDetailDialog.tsx'), /closeLabel=\{t\('dashboard\.detail\.close'\)\}/);
  assert.match(read('src/components/common/SecondaryPanelHeader.tsx'), /aria-label=\{closeLabel\}/);
  assert.match(read('src/components/chat/MessageItem.tsx'), /aria-label=\{t\('chat\.editMessage'\)\}/);
  assert.match(read('src/cyclone/ui/pages/ChairDrawer.tsx'), /aria-label=\{t\('cyclone\.chair\.collapse'\)\}/);
});
