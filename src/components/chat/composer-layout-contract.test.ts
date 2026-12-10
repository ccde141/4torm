import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = (file: string) => fs.readFileSync(file, 'utf8');

test('taskboard drawer stays above the shared composer layer', () => {
  const drawer = read('src/components/chat/TaskBoardDrawer.tsx');
  assert.match(drawer, /const drawerStyle:[\s\S]*zIndex: 12/);
});

test('taskboard keeps its collapse control reachable at narrow drawer widths', () => {
  const drawer = read('src/components/chat/TaskBoardDrawer.tsx');
  const styles = read('src/styles/components/chat.css');
  const chat = read('src/components/chat/MonsoonConversation.tsx');
  const cycloneSeat = read('src/cyclone/ui/pages/SeatChat.tsx');

  assert.match(drawer, /taskboard-header__primary/);
  assert.match(drawer, /taskboard-header__collapse/);
  assert.match(drawer, /taskboard-header__toolbar/);
  assert.match(styles, /\.taskboard-header\s*\{[\s\S]*grid-template-columns:\s*minmax\(0, 1fr\) auto/);
  assert.match(styles, /\.taskboard-header__toolbar\s*\{[\s\S]*grid-column:\s*1 \/ -1[\s\S]*flex-wrap:\s*wrap/);
  assert.match(chat, /<TaskBoardDrawer/);
  assert.match(cycloneSeat, /<TaskBoardDrawer/);
});

test('execution observations use a centered Monsoon panel and retain the Cyclone drawer reservation', () => {
  const drawer = read('src/components/chat/TaskBoardDrawer.tsx');
  const overlay = read('src/components/chat/ExecutionSurfaceOverlay.tsx');

  assert.match(drawer, /ExecutionSurfaceOverlay/);
  assert.match(drawer, /executionSurfaceReducer/);
  assert.match(drawer, /type: 'reconcile'/);
  assert.match(drawer, /type: 'reset-owner'/);
  assert.match(drawer, /terminateObservation/);
  assert.match(drawer, /closingObservation/);
  assert.match(drawer, /getExecutionSurfaceCapability/);
  assert.doesNotMatch(drawer, /useState[^\n]*browser/i);
  assert.match(drawer, /reservedRight={expanded \? width : RAIL_W}/);
  assert.match(overlay, /ExecutionSurfaceViewport/);
  assert.match(overlay, /getExecutionSurfaceCapability/);
  assert.doesNotMatch(overlay, /fetch\([^\n]*browser/i);
  assert.match(overlay, /onTerminate/);
  assert.match(overlay, /onCloseTab/);
  assert.match(overlay, /dismiss\(\(\) => onCloseTab\(item\.id\)\) : onCloseTab\(item\.id\)/);
  assert.match(overlay, /onClick=\{\(\) => onTerminate\(selected\.id\)\}/);
  assert.match(overlay, /closingId/);
  assert.match(overlay, /suspendNativeSurface=\{leaving \|\| closingId === selected\.id\}/);
  assert.match(drawer, /setClosingObservation\(id\)[\s\S]*await confirm/);
  assert.match(read('src/components/chat/NativeObservationView.tsx'), /!suspended && desktopSurface/);
  assert.match(overlay, /background: 'rgba\(220, 38, 38, 0\.16\)'/);
  assert.match(overlay, /role="dialog"/);
  assert.match(overlay, /isMonsoon \? undefined : \{ \.\.\.backdropStyle, right: reservedRight \}/);
  assert.match(overlay, /<SecondaryPanelHeader/);
  assert.match(read('src/components/chat/monsoon-taskboard.css'), /\.execution-surface-backdrop\.monsoon-execution-backdrop\s*\{[^}]*inset: 0;[^}]*place-items: center/);
  assert.match(overlay, /width: 'min\(70vw, 1180px\)'/);
});

test('taskboard exposes a fixed shortcut to the current execution surface', () => {
  const drawer = read('src/components/chat/TaskBoardDrawer.tsx');

  assert.match(drawer, /selectCurrentExecutionSurface/);
  assert.match(drawer, /currentExecution/);
});

test('execution surfaces reuse the centralized motion vocabulary', () => {
  const overlay = read('src/components/chat/ExecutionSurfaceOverlay.tsx');
  const native = read('src/components/chat/NativeObservationView.tsx');
  const drawer = read('src/components/chat/TaskBoardDrawer.tsx');
  const dock = read('src/components/chat/TaskboardExecutionDock.tsx');
  const styles = read('src/styles/components/chat.css');

  assert.match(overlay, /execution-surface-backdrop/);
  assert.match(overlay, /execution-surface-panel/);
  assert.match(native, /execution-surface-loading/);
  assert.match(drawer, /TaskboardExecutionDock/);
  assert.match(dock, /taskboard-execution-row/);
  assert.match(styles, /\.execution-surface-panel[\s\S]*var\(--motion-modal-duration\)[\s\S]*var\(--motion-modal-ease\)/);
  assert.match(styles, /\.execution-surface-loading[\s\S]*var\(--motion-loop-duration\)[\s\S]*var\(--motion-loop-ease\)/);
  assert.match(read('src/styles/index.css'), /prefers-reduced-motion: reduce/);
});

test('execution surface controls use locale labels and shared button styling', () => {
  const overlay = read('src/components/chat/ExecutionSurfaceOverlay.tsx');
  const native = read('src/components/chat/NativeObservationView.tsx');
  const visual = read('src/components/chat/VisualObservationView.tsx');
  const terminal = read('src/components/chat/TerminalObservationView.tsx');
  const drawer = read('src/components/chat/TaskBoardDrawer.tsx');
  const capability = read('src/components/chat/execution-surface-capability.ts');

  for (const source of [overlay, native, visual, terminal, drawer]) assert.match(source, /useLocale/);
  assert.match(overlay, /chat\.execution\.window/);
  assert.match(overlay, /execution-surface-action execution-surface-action--danger/);
  assert.match(native, /chat\.execution\.agentControl/);
  assert.match(native, /chat\.execution\.giveHumanControl/);
  assert.match(visual, /execution-surface-action work-control/);
  assert.match(drawer, /chat\.taskboard\.executionView/);
  assert.match(drawer, /execution-surface-shortcut__icon/);
  assert.match(drawer, /execution-surface-shortcut__status/);
  assert.match(capability, /endpoint: 'terminate'/);
  assert.match(capability, /endpoint: 'close'/);
});

test('visual execution views share owner-safe polling and control semantics', () => {
  const native = read('src/components/chat/NativeObservationView.tsx');
  const visual = read('src/components/chat/VisualObservationView.tsx');
  const hook = read('src/components/chat/useVisualObservation.ts');

  assert.match(native, /useVisualObservation/);
  assert.match(visual, /useVisualObservation/);
  assert.doesNotMatch(native, /fetch\(/);
  assert.doesNotMatch(visual, /fetch\(/);
  assert.match(hook, /requestKeyRef/);
  assert.match(hook, /loaded\?\.requestKey === requestKey/);
  assert.match(hook, /failure\?\.requestKey === requestKey/);
  assert.match(hook, /refreshActiveObservation/);
});

test('conversation and cyclone composers resize from the displayed value, including a staged command', () => {
  const monsoon = read('src/components/chat/MonsoonConversation.tsx');
  assert.match(monsoon, /const value = compactSelected \? '\/compact' : props\.input/);
  assert.match(monsoon, /useLayoutEffect\(\(\) => \{[\s\S]*?field\.scrollHeight[\s\S]*?\}, \[value, inputRef\]\)/);
  assert.match(monsoon, /className="chat__attach-btn[^"]*"[^\n]*\n\s*disabled=\{compactSelected \|\|/);
  for (const file of [
    'src/components/chat/MonsoonConversation.tsx',
    'src/cyclone/ui/pages/SeatChat.tsx',
    'src/cyclone/ui/pages/CycloneComposerFields.tsx',
  ]) {
    assert.match(read(file), /style\.removeProperty\('height'\)/, file);
  }
  assert.match(read('src/cyclone/ui/pages/RoomComposer.tsx'), /<CycloneComposerFields\s+inputRef=\{inputRef\}\s+input=\{input\}/);
});

test('both convection composers resize to the current room draft and reset when it clears', () => {
  const turns = read('src/convection/ui/pages/useConvectionTurns.ts');
  assert.match(turns, /resizeComposer\(inputRef\.current, input\)/);
  assert.match(turns, /resizeComposer\(cInputRef\.current, cInput\)/);
  assert.match(turns, /input\.style\.removeProperty\('height'\);\s+if \(text\) input\.style\.height/);
});
